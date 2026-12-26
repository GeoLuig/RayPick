"""Data of the diagnostic charts along the ray of the click.

For display only: it changes nothing in nuovo_picker/, nor the point of any method, nor the layer hypotheses
(lrp_layers.py).

Two charts, computed on request with the same Gaussians as the picker (lrp_layers.table_for_capture, that is the selection
of bridge.NuovoPicker) and the same DLL kernels_picker.dll (kernels `events`, `plane_mode`):

1. `pixel_profile`: for the SuperSplat chart. For the clicked pixel only (window of radius 0), the light stopped by each
   Gaussian crossed by the ray, and the accumulated opacity.
2. `window_evidence`: for the chart of the Light-Return Picker (LRP). The evidence used by the picker: the light returns of
   its 19 x 19 pixel window around the click, with the weights of v1.1 (lrp_layers._setup), collected in a histogram along
   the ray; the candidate planes of the mean-shift (lrp_layers._modes, the 16 starts) with their relative evidence, and
   which ones are the distinct layers shown by the viewer (lrp_layers.distinct_modes).

The camera is rebuilt from the capture of the click with bridge.camera_from_capture (a pure function of the picker) and it
is checked, but WITHOUT calling NuovoPicker.pick: the LRP is not computed or recorded, and no file is written. In this way
the SuperSplat chart is available also when the LRP is off.

Camera check (the `camera-check-2` rule of the LRP, with the constants of the bridge, no new constant and no T): the
direction of the rebuilt ray must agree with r within RAY_DEG_MAX (0.01 degrees); the POINT measured by a method (Median
depth, ray_baselines.compute) must fall in the clicked pixel, within POINT_PX_MAX (0.5 px), with `point_check`. There is no
threshold on the relative center: its offset comes from the float32 precision of the view matrix, and a limit of 1e-5
rejected clicks that the LRP accepts. All the charts are computed in the rebuilt camera (u, v, matrices) and never use C:
only the direction matters for them. The relative center is kept as a diagnostic, without a threshold.

Depth along the ray of the click: view depth divided by cos(z), like `depth` of the LRP and of the layers.
"""
import math
import time

import numpy as np

import lrp_layers
from nuovo_picker.bridge import camera_from_capture, CAMERA_CHECK, POINT_PX_MAX, RAY_DEG_MAX

VERSION = "lrp-profile-3"  # camera check like the LRP (camera-check-2)


def camera(cap):
    """Camera of the picker (R, t, fx, fy, cx, cy) and continuous pixel (u, v) from the capture; check of the ray direction
    (the center has no threshold; the point is checked with point_check)."""
    cam, (u, v), _ = camera_from_capture(cap)
    r = np.asarray(cap["record"]["r"], float)
    r = r / np.linalg.norm(r)
    d = np.array([(u - cam["cx"]) / cam["fx"], (v - cam["cy"]) / cam["fy"], 1.0])
    ray = cam["R"].T @ (d / np.linalg.norm(d))
    ray_err = float(np.degrees(np.arctan2(np.linalg.norm(np.cross(ray, r)), float(ray @ r))))
    if not ray_err <= RAY_DEG_MAX:
        raise ValueError(f"camera of the click not reproduced (ray {ray_err:.3g} deg, limit {RAY_DEG_MAX} deg)")
    return cam, u, v


def point_check(cap, cam, u, v, depth):
    """Does the point X = C + depth * r, projected with the rebuilt camera, fall in the clicked pixel?
    Same quantity and same limit as the LRP (bridge.NuovoPicker.pick). Returns the `camera_check` dictionary."""
    C = np.asarray(cap["record"]["C"], float)
    r = np.asarray(cap["record"]["r"], float)
    r = r / np.linalg.norm(r)
    centre = -cam["R"].T @ cam["t"]
    centre_abs = float(np.linalg.norm(centre - C))
    X = C + float(depth) * r
    p = cam["R"] @ X + cam["t"]
    px = float(np.hypot(cam["fx"] * p[0] / p[2] + cam["cx"] - u, cam["fy"] * p[1] / p[2] + cam["cy"] - v)) if p[2] > 0 else float("inf")
    return dict(rule=CAMERA_CHECK, point_px=px, point_px_max=POINT_PX_MAX, ok=bool(px <= POINT_PX_MAX), centre_abs=centre_abs,
                centre_relative=centre_abs / max(1.0, float(np.linalg.norm(C))))


def pixel_profile(picker, cam, u, v, near=1e-3, limit=4000):
    """Light stopped by each Gaussian on the clicked pixel only, in order of depth."""
    tic = time.perf_counter()
    K = np.array([cam["fx"], cam["fy"], cam["cx"], cam["cy"]], float)
    table14 = lrp_layers.table_for_capture(picker, cam, u, v, near)
    d_cam = np.array([(u - cam["cx"]) / cam["fx"], (v - cam["cy"]) / cam["fy"], 1.0])
    cosz = 1.0 / np.linalg.norm(d_cam)
    ev = lrp_layers.events(lrp_layers.gaussian_array(table14), cam["R"], cam["t"], K, near, np.array([u, v], float), 0)
    keep = (ev["w"] > 0) & (ev["Z"] > 0)
    Z, w = ev["Z"][keep], ev["w"][keep]
    order = np.argsort(Z, kind="stable")
    depth, w = Z[order] / cosz, w[order]
    cum = np.cumsum(w)
    out = dict(status="OK" if len(w) else "SENZA_RITORNI", gaussians=int(len(w)), total=float(cum[-1]) if len(w) else 0.0)
    if len(w) > limit:  # keep the Gaussians that stop the most light; the accumulated opacity is still the complete one
        top = np.sort(np.argsort(-w, kind="stable")[:limit])
        out["truncated"] = int(len(w) - limit)
        depth, w, cum = depth[top], w[top], cum[top]
    out.update(depth=depth.tolist(), light=w.tolist(), cumulative=cum.tolist(), ms=1000 * (time.perf_counter() - tic))
    return out


def window_evidence(picker, cam, u, v, near=1e-3, bins=240):
    """Evidence of the LRP in its window: histogram of the returns, weighted as in v1.1, and candidate planes."""
    tic = time.perf_counter()
    K = np.array([cam["fx"], cam["fy"], cam["cx"], cam["cy"]], float)
    table14 = lrp_layers.table_for_capture(picker, cam, u, v, near)
    c = dict(table=table14, gauss=lrp_layers.gaussian_array(table14), R=cam["R"], t=cam["t"], K=K, near=float(near),
             uv=np.array([u, v], float))
    d_cam = np.array([(u - cam["cx"]) / cam["fx"], (v - cam["cy"]) / cam["fy"], 1.0])
    cosz = 1.0 / np.linalg.norm(d_cam)
    try:
        ev = lrp_layers.prepare(c, lrp_layers.RADIUS)
    except IndexError:  # no Gaussian in the window (sky). Only for the chart: the LRP does not use this code
        return dict(status="SENZA_RITORNI", returns=0, ms=1000 * (time.perf_counter() - tic))
    st = lrp_layers._setup(c, ev, False) if len(ev["w"]) else None
    if st is None:
        return dict(status="SENZA_RITORNI", returns=int(len(ev["w"])), ms=1000 * (time.perf_counter() - tic))
    W = st["W"]
    use = W > 0
    depth = ev["Z"][use] / cosz
    wts = W[use]
    # weighted histogram along the ray, between 1% and 99% of the accumulated weight (plus a margin), so that far tails do
    # not squeeze the chart; the fraction of weight outside the interval is reported
    order = np.argsort(depth)
    cw = np.cumsum(wts[order]) / wts.sum()
    lo = depth[order][np.searchsorted(cw, 0.01)]
    hi = depth[order][min(np.searchsorted(cw, 0.99), len(order) - 1)]
    margin = max(4 * st["foot"] / cosz, 0.1 * (hi - lo))
    lo, hi = lo - margin, hi + margin
    edges = np.linspace(lo, hi, bins + 1)
    hist, _ = np.histogram(depth, bins=edges, weights=wts)
    inside = float(wts[(depth >= lo) & (depth <= hi)].sum() / wts.sum())
    theta, L = lrp_layers._modes(ev, st, W)
    kept = lrp_layers.distinct_modes(theta, L, st["foot"])
    Lmax = float(np.max(L)) if len(L) else 1.0
    modes = []
    for k in range(len(L)):
        th = theta[k]
        if not (th[0] > 0):
            continue
        modes.append(dict(depth=float(1.0 / th[0]) / cosz, evidence=float(L[k]) / Lmax, layer=(kept.index(k) if k in kept else None)))
    return dict(status="OK", returns=int(use.sum()), footprint=float(st["foot"] / cosz), inside=inside,
                edges=edges.tolist(), weight=(hist / max(hist.max(), 1e-300)).tolist(), modes=modes,
                starts=int(len(L)), ms=1000 * (time.perf_counter() - tic))
