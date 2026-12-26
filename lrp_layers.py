"""Hypotheses (layers) along the ray and variant VB, computed NEXT TO the frozen Light-Return Picker v1.1.

The main LRP result still comes from nuovo_picker/bridge.py -> pick_window (frozen DLL). This module changes nothing
in nuovo_picker/ and does not replace that result: with the same Gaussians and the same camera it computes again the
"light returns" of the window and the candidate planes (mean-shift modes), i.e. all the hypotheses of which
pick_window returns only the first and the second.

How: the frozen DLL nuovo_picker/native/kernels_picker.dll also exports `events` (light returns on a window) and
`plane_mode` (mean-shift on planes), the same kernels used inside pick_window. Here the DLL is opened with a second
ctypes object (same file, no recompilation) and only the preparation of the weights is repeated in numpy:
  events, plane_mode   ctypes interface
  prepare              light returns, size of their Gaussians, alpha without occlusion
  _setup, _modes       weights, footprint, starting planes and modes
  _refine              variant VB "layer center"

Rules (the same as pick_window):
  first hypothesis     mode with the largest L;
  second hypothesis    largest L among the modes with theta0 > 0 and |Z - Z_first| > 2 footprints (view depth);
  distinct hypotheses  (from the third on) same rule, extended: in order of L, a mode is kept if it is more than two
                       footprints away from all those already kept.
The replica is not identical bit by bit to pick_window (order of the sums, stop of the mean-shift): for this reason
the depth given for the first and second hypothesis is that of v1.1 (bridge), and the offset of the replica is
reported in `check`.
"""
import ctypes as ct
import math
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
VERSION = "lrp-layers-2"
SW = 3.0          # Gaussian window of the picker (gs_picker.SIGMA_W)
RADIUS = 9        # ceil(3 * SW), as in pick_window
SH0 = 0.28209479177387814

_d = np.ctypeslib.ndpointer(np.float64, flags="C_CONTIGUOUS")
_i = np.ctypeslib.ndpointer(np.int32, flags="C_CONTIGUOUS")
_DLL = None


def _dll():
    """Second ctypes object on the frozen DLL: the argument types of events/plane_mode stay here."""
    global _DLL
    if _DLL is None:
        dll = ct.CDLL(str(ROOT / "nuovo_picker" / "native" / "kernels_picker.dll"))
        dll.events.argtypes = [_d, ct.c_int64, _d, _d, _d, ct.c_double, _d, ct.c_int, ct.c_int, ct.c_int64] + [_d] * 5 + [_i, _i]
        dll.events.restype = ct.c_int64
        dll.plane_mode.argtypes = [_d, _d, _d, _d, _d, ct.c_int64, ct.c_int, ct.c_int, ct.c_int, _d, _d]
        _DLL = dll
    return _DLL


def c64(a):
    return np.ascontiguousarray(a, np.float64)


# ---------------------------------------------------------------- ctypes interface to the kernels
def gaussian_array(table):
    """table (n,14): x y z, log-scale 3, quat wxyz 4, opacity logit, f_dc 3 -> (n,13) for the kernels.
    Same computation as gs_picker.covariances."""
    t = np.asarray(table, np.float64)
    n = len(t)
    q = t[:, 6:10]
    q = q / np.maximum(np.linalg.norm(q, axis=1, keepdims=True), 1e-12)
    w, x, y, z = q.T
    Rm = np.empty((n, 3, 3))
    Rm[:, 0, 0] = 1 - 2 * (y * y + z * z)
    Rm[:, 0, 1] = 2 * (x * y - w * z)
    Rm[:, 0, 2] = 2 * (x * z + w * y)
    Rm[:, 1, 0] = 2 * (x * y + w * z)
    Rm[:, 1, 1] = 1 - 2 * (x * x + z * z)
    Rm[:, 1, 2] = 2 * (y * z - w * x)
    Rm[:, 2, 0] = 2 * (x * z - w * y)
    Rm[:, 2, 1] = 2 * (y * z + w * x)
    Rm[:, 2, 2] = 1 - 2 * (x * x + y * y)
    s = np.exp(t[:, 3:6])
    M = Rm * s[:, None, :]
    cov = M @ M.transpose(0, 2, 1)
    g = np.empty((n, 13))
    g[:, 0:3] = t[:, 0:3]
    g[:, 3] = cov[:, 0, 0]
    g[:, 4] = cov[:, 0, 1]
    g[:, 5] = cov[:, 0, 2]
    g[:, 6] = cov[:, 1, 1]
    g[:, 7] = cov[:, 1, 2]
    g[:, 8] = cov[:, 2, 2]
    g[:, 9] = 1.0 / (1.0 + np.exp(-t[:, 10]))
    g[:, 10:13] = np.maximum(0.0, 0.5 + SH0 * t[:, 11:14])
    return g


def events(gauss, R, t, K, near, uv, radius, stride=1):
    """Light returns on the pixels within `radius` of the click."""
    cap = 200000
    while True:
        out = [np.empty(cap) for _ in range(5)]
        ids = np.empty(cap, np.int32)
        pix = np.empty(cap, np.int32)
        n = _dll().events(gauss, len(gauss), c64(R).ravel().copy(), c64(t), c64(K), float(near), c64(uv),
                          int(radius), int(stride), cap, *out, ids, pix)
        if n <= cap:
            du, dv, w, Z, thick = [a[:n] for a in out]
            return dict(du=du, dv=dv, w=w, Z=Z, thick=thick, id=ids[:n], pixel=pix[:n])
        cap = int(n) + 16


def plane_mode(x, y, W, Z, sd, theta0, planar=True, iters=60):
    """Mean-shift on the planes: calls the `plane_mode` kernel."""
    theta = np.ascontiguousarray(theta0, np.float64).reshape(-1, 3).copy()
    L = np.empty(len(theta))
    _dll().plane_mode(c64(x), c64(y), c64(W), c64(Z), c64(sd), len(x), int(planar), len(theta), int(iters), theta, L)
    return theta, L


# ---------------------------------------------------------------- preparation of the weights
def prepare(c, radius, stride=1):
    """Prepares the light returns and their weights. c: dict with gauss, table, R, t, K, near, uv."""
    ev = events(c["gauss"], c["R"], c["t"], c["K"], c["near"], c["uv"], radius, stride)
    keep = (ev["w"] > 0) & (ev["Z"] > 0)
    ev = {k: v[keep] for k, v in ev.items()}
    size = np.sort(np.exp(c["table"][ev["id"], 3:6].astype(np.float64)), 1)
    ev["mid"], ev["big"], ev["min"] = size[:, 1], size[:, 2], size[:, 0]
    # alpha of the fragment without occlusion: w / transmittance in front
    ev["alpha"] = np.empty(len(ev["w"]))
    order = np.argsort(ev["pixel"], kind="stable")
    p, w = ev["pixel"][order], ev["w"][order]
    cw = np.cumsum(w)
    start = np.flatnonzero(np.r_[True, np.diff(p) != 0])
    before = cw - w - np.repeat((cw - w)[start], np.diff(np.r_[start, len(p)]))
    ev["alpha"][order] = np.clip(w / np.maximum(1.0 - before, 1e-12), 0, 1)
    return ev


# ---------------------------------------------------------------- modes and variant VB
def _setup(c, ev, own_foot):
    """Setup of the mode search (own_foot=False: as in v1.1)."""
    du, dv, Z = ev["du"], ev["dv"], ev["Z"]
    G = np.exp(-0.5 * (du ** 2 + dv ** 2) / SW ** 2)
    inside = du ** 2 + dv ** 2 <= (3 * SW) ** 2 + 1e-9
    base = ev["w"] * G * inside
    if not base.sum() > 0:
        return None
    order = np.argsort(Z)
    cw = np.cumsum(base[order])
    foot = Z[order][min(np.searchsorted(cw, 0.5 * cw[-1]), len(order) - 1)] / c["K"][0]
    f = Z / c["K"][0] if own_foot else foot
    area = np.maximum(ev["mid"] * ev["big"] / f ** 2, 1.0)
    sd = np.sqrt(ev["thick"] ** 2 + f ** 2)
    return dict(G=G * inside, area=area, sd=sd, foot=foot, W=base / area)


def _modes(ev, st, W):
    """Mean-shift modes, with the parameters of v1.1."""
    use = W > W.max() * 1e-6
    Z = ev["Z"][use]
    order = np.argsort(Z)
    cw = np.cumsum(W[use][order])
    z0 = np.unique(Z[order][np.minimum(np.searchsorted(cw, np.linspace(0.02, 0.98, 16) * cw[-1]), len(order) - 1)])
    theta = np.zeros((len(z0), 3))
    theta[:, 0] = 1.0 / z0
    theta, L = plane_mode(ev["du"][use] / SW, ev["dv"][use] / SW, W[use], Z, st["sd"][use], theta, True, iters=40)
    return theta, L


def _refine(ev, st, theta, iters=3):
    """VB refinement: the returns of the layer do not occlude each other."""
    x, y = ev["du"] / SW, ev["dv"] / SW
    a = np.clip(ev["alpha"], 0.0, 0.999999)
    order = np.argsort(ev["pixel"], kind="stable")       # inside each pixel the front-to-back order is kept
    p = ev["pixel"][order]
    start = np.flatnonzero(np.r_[True, np.diff(p) != 0])
    counts = np.diff(np.r_[start, len(p)])
    th = theta.copy()
    for _ in range(iters):
        inv = th[0] + th[1] * x + th[2] * y
        e = np.where(inv > 0, (1.0 / np.maximum(inv, 1e-300) - ev["Z"]) / st["sd"], 1e9)
        m = np.exp(-0.5 * np.minimum(e * e, 700.0))
        lg = np.log1p(-a[order] * (1.0 - m[order]))
        cs = np.cumsum(lg)
        before = cs - lg - np.repeat((cs - lg)[start], counts)
        Tm = np.empty(len(a))
        Tm[order] = np.exp(before)
        w2 = m * a * Tm + (1.0 - m) * ev["w"]
        W = st["G"] * w2 / st["area"]
        use = W > W.max() * 1e-6
        t2, L = plane_mode(x[use], y[use], W[use], ev["Z"][use], st["sd"][use], th[None, :].copy(), True, iters=40)
        if not (L[0] > 0 and t2[0, 0] > 0):
            break
        th = t2[0]
    return th


def spread_of(ev, st, th):
    """Spread of the returns around the plane: weighted RMS depth offset (same formula as out[8] in pick_window)."""
    x, y = ev["du"] / SW, ev["dv"] / SW
    inv = th[0] + th[1] * x + th[2] * y
    ok = inv > 0
    e = 1.0 / inv[ok] - ev["Z"][ok]
    r = st["W"][ok] / st["sd"][ok] * np.exp(-0.5 * e * e / st["sd"][ok] ** 2)
    return float(np.sqrt((r * e * e).sum() / r.sum())) if r.sum() > 0 else float("nan")


# ---------------------------------------------------------------- experimental field size_px
SIZE_DEFINITION = ("mean of the middle sorted scale (exp) of the Gaussians of the "
                   "chosen layer (mode with the largest L), weighted by the light each Gaussian gives to that layer "
                   "(membership W*exp(-e^2/2)), divided by the footprint of the frozen picker; in pixels")


def chosen_size_px(ev, st, th, table14, foot):
    """Size on the screen of the Gaussians of the chosen layer, in pixels.
    Same returns and same weights as the picker, no new parameter. It does not change any point."""
    x, y = ev["du"] / SW, ev["dv"] / SW
    W = st["W"]
    inv = th[0] + th[1] * x + th[2] * y
    e = np.where(inv > 0, (1.0 / np.maximum(inv, 1e-300) - ev["Z"]) / st["sd"], 1e9)
    m = W * np.exp(-0.5 * np.minimum(e * e, 700.0))
    wg = np.bincount(ev["id"], weights=m, minlength=len(table14))
    total = wg.sum()
    if not total > 0 or not foot > 0:
        return None
    ssort = np.sort(np.exp(np.asarray(table14, np.float64)[:, 3:6]), 1)
    return float(((wg / total) * ssort[:, 1]).sum() / foot)


# ---------------------------------------------------------------- all distinct hypotheses
def support_of(ev, st, th):
    """Support of a plane: same formula as `support` in pick_window (share of the window weight that is explained)."""
    W = st["W"]
    use = W > W.max() * 1e-6
    x, y = ev["du"][use] / SW, ev["dv"][use] / SW
    inv = th[0] + th[1] * x + th[2] * y
    ok = inv > 0
    e = (1.0 / inv[ok] - ev["Z"][use][ok]) / st["sd"][use][ok]
    return float((W[use][ok] * np.exp(-0.5 * e * e)).sum() / W[use].sum())


def distinct_modes(theta, L, foot):
    """Indices of the distinct modes in order of evidence. The first two follow the rule of pick_window."""
    valid = [k for k in range(len(L)) if L[k] > 0 and theta[k, 0] > 0]
    if not len(L) or not L[int(np.argmax(L))] > 0:
        return []
    best = int(np.argmax(L))            # first maximum, as in the loop of pick_window
    kept = [best]
    for k in sorted(valid, key=lambda k: (-L[k], k)):   # for equal L the first index, as in pick_window
        if k in kept:
            continue
        if all(abs(1.0 / theta[k, 0] - 1.0 / theta[j, 0]) > 2 * foot for j in kept):
            kept.append(k)
    return kept


def _normal(th, cam, u, v, ray, Rm):
    """Plane normal (towards the camera), as in gs_picker.pick_table."""
    Z = 1.0 / th[0]
    g1, g2 = th[1] / SW, th[2] / SW
    n_cam = np.array([g1 * cam["fx"], g2 * cam["fy"], 0.0])
    n_cam[2] = 1.0 / Z - g1 * (u - cam["cx"]) - g2 * (v - cam["cy"])
    normal = Rm.T @ (n_cam / np.linalg.norm(n_cam))
    if normal @ ray > 0:
        normal = -normal
    return normal


def hypotheses(table14, cam, u, v, near=1e-3, v11=None, vb=False, context=0):
    """All the distinct LRP hypotheses for one click.

    table14 (n,14): selected Gaussians (same table passed to gs_picker.pick_table); cam: R, t, fx, fy, cx, cy;
    (u, v): continuous pixels. v11: result of gs_picker.pick_table (for the check and to anchor first and second).
    vb: also computes the VB depth of each hypothesis. context: maximum number of Gaussian centers to return
    (those that give the most light in the window) for the small zoom window.
    Pure function: no state, no writing.
    """
    tic = time.perf_counter()
    table14 = np.asarray(table14, np.float64)
    Rm = np.asarray(cam["R"], float).reshape(3, 3)
    c = dict(table=table14, gauss=gaussian_array(table14), R=Rm, t=np.asarray(cam["t"], float),
             K=np.array([cam["fx"], cam["fy"], cam["cx"], cam["cy"]], float), near=float(near), uv=np.array([u, v], float))
    d_cam = np.array([(u - cam["cx"]) / cam["fx"], (v - cam["cy"]) / cam["fy"], 1.0])
    cosz = 1.0 / np.linalg.norm(d_cam)          # as in gs_picker.pick_table
    ray = Rm.T @ (d_cam * cosz)
    ev = prepare(c, RADIUS)
    out = dict(version=VERSION, status="OK", hypotheses=[], returns=int(len(ev["w"])))
    st = _setup(c, ev, False) if len(ev["w"]) else None
    if st is None:
        out.update(status="SENZA_RITORNI", ms=1000 * (time.perf_counter() - tic))
        return out
    theta, L = _modes(ev, st, st["W"])
    kept = distinct_modes(theta, L, st["foot"])
    if not kept:
        out.update(status="SENZA_SUPPORTO", ms=1000 * (time.perf_counter() - tic))
        return out
    Lb = float(L[kept[0]])
    out.update(footprint=float(st["foot"]), modes_total=int(len(L)), cosz=float(cosz))
    # experimental field (not shown): uses the footprint of the frozen picker (res["footprint"])
    foot_v11 = float(v11["footprint"]) if v11 is not None and v11.get("status") == "OK" and v11.get("footprint") else float(st["foot"])
    out["experimental"] = dict(size_px=chosen_size_px(ev, st, theta[kept[0]], table14, foot_v11),
                               size_px_definition=SIZE_DEFINITION)
    for n, k in enumerate(kept):
        th = theta[k]
        h = dict(index=n, replica_depth=float(1.0 / th[0]) / cosz, depth=float(1.0 / th[0]) / cosz, source="replica",
                 ratio=float(L[k]) / Lb, support=support_of(ev, st, th), spread=spread_of(ev, st, th) / cosz,
                 normal=_normal(th, cam, u, v, ray, Rm).tolist())
        h["incidence"] = float(np.degrees(np.arccos(min(1.0, abs(float(np.asarray(h["normal"]) @ ray))))))
        if vb:
            tv = _refine(ev, st, th)
            h["vb_depth"] = float(1.0 / tv[0]) / cosz
            h["vb_shift"] = h["vb_depth"] - h["replica_depth"]
            # the refinement starts from the plane of the hypothesis; if it ends more than two footprints away (the minimum distance
            # between distinct hypotheses) it has left the layer and is no longer its "center": this is declared
            h["vb_left_layer"] = bool(abs(1.0 / tv[0] - 1.0 / th[0]) > 2 * st["foot"])
        out["hypotheses"].append(h)
    # check against v1.1; first and second hypothesis are anchored to the values of the frozen picker
    if v11 is not None and v11.get("status") == "OK":
        hs = out["hypotheses"]
        alt = v11.get("alternative_depth")
        check = dict(first_abs_diff=abs(hs[0]["replica_depth"] - float(v11["depth"])),
                     first_support_diff=abs(hs[0]["support"] - float(v11["support"])),
                     second_present_v11=alt is not None, second_present_replica=len(hs) > 1)
        if alt is not None and len(hs) > 1:
            check["second_abs_diff"] = abs(hs[1]["replica_depth"] - float(alt))
            check["second_ratio_diff"] = abs(hs[1]["ratio"] - float(v11.get("alternative_ratio") or 0.0))
        # consistent: second hypothesis present in both or in neither, offsets below one footprint (minimum distance is two)
        check["consistent"] = bool(check["second_present_v11"] == check["second_present_replica"]
                                   and check["first_abs_diff"] * cosz < st["foot"]
                                   and check.get("second_abs_diff", 0.0) * cosz < st["foot"])
        out["check"] = check
        if check["consistent"]:
            hs[0].update(depth=float(v11["depth"]), source="v1.1", support_v11=float(v11["support"]),
                         spread_v11=float(v11["spread"]))
            if alt is not None:
                hs[1].update(depth=float(alt), source="v1.1", ratio_v11=float(v11.get("alternative_ratio") or 0.0))
        else:
            # the replica does not reproduce v1.1 on this click: only the hypotheses of v1.1 are given
            first = dict(index=0, depth=float(v11["depth"]), source="v1.1", ratio=1.0, support=float(v11["support"]),
                         spread=float(v11["spread"]), normal=v11.get("normal"))
            out["hypotheses"] = [first]
            if alt is not None:
                out["hypotheses"].append(dict(index=1, depth=float(alt), source="v1.1",
                                              ratio=float(v11.get("alternative_ratio") or 0.0)))
            out["status"] = "REPLICA_DIVERSA"
    if vb:
        # the record says if VB is present and, if missing, why (extra fields; hypotheses unchanged)
        out["vb_status"] = "OK" if any(np.isfinite(h.get("vb_depth", np.nan)) for h in out["hypotheses"]) else "NON_CALCOLATA"
        if out["status"] == "REPLICA_DIVERSA":
            out["vb_reason"] = ("the replica does not reproduce v1.1 on this click: only the v1.1 hypotheses are shown, "
                                "without VB")
    if context:
        # centers of the Gaussians that give the most light in the window (picker weight summed per Gaussian)
        w = np.bincount(ev["id"], weights=st["W"], minlength=len(table14))
        ids = np.argsort(-w)[:int(context)]
        ids = ids[w[ids] > 0]
        out["context"] = dict(xyz=table14[ids, :3].tolist(), weight=(w[ids] / w[ids].max()).tolist(),
                              size=np.exp(table14[ids, 3:6]).max(1).tolist())
    out["ms"] = 1000 * (time.perf_counter() - tic)
    return out


def table_for_capture(picker, cam, u, v, near=1e-3):
    """The same Gaussians that bridge.NuovoPicker.pick passes to pick_table (same selection, same order)."""
    index = picker._select(cam, (u, v), near, math.ceil(3 * SW) + 1)
    sel = np.sort(index)
    rows = np.asarray(picker.table[sel][:, picker.idx], np.float64)
    table14 = np.zeros((len(sel), 14))
    table14[:, :3] = rows[:, :3]
    table14[:, 3:6] = rows[:, 3:6]
    table14[:, 6:10] = rows[:, 6:10]
    table14[:, 10] = rows[:, 10]
    return table14


def layers_for_pick(picker, res, vb=False, context=0, near=1e-3):
    """Hypotheses for a click already measured by bridge.NuovoPicker.pick (res: its result, with the camera)."""
    cam = res["camera"]
    cam = dict(R=np.asarray(cam["R"], float), t=np.asarray(cam["t"], float), fx=cam["fx"], fy=cam["fy"],
               cx=cam["cx"], cy=cam["cy"])
    u, v = float(res["camera"]["u"]), float(res["camera"]["v"])
    # the same Gaussians the picker has just selected (bridge.pick leaves them in res["_table14"]):
    # no second selection, identical result (same call, same arguments, same order)
    table14 = res.get("_table14")
    reused = table14 is not None
    if table14 is None:
        table14 = table_for_capture(picker, cam, u, v, near)
    out = hypotheses(table14, cam, u, v, near, v11=res, vb=vb, context=context)
    out["selection_reused"] = reused
    return out
