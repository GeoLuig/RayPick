"""LRP (frozen version 1.1) in the viewer service.

For each click the viewer captures the matrices P, V, M (column order, as in PlayCanvas), the pixel (u, v as fractions of
the w x h framebuffer) and the ray C, r in the local system of the scene (source - origin). The pinhole camera of the
picker (x axis to the right, y down, z forward) is rebuilt from P, V, M in the same local system as the Gaussians.

The returned point is on the captured ray: xyz = C + depth * r.
"""
import hashlib
import math
import sys
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE / "picker"))
import gs_picker  # noqa: E402

VERSION = "nuovo-picker-1.1.1"
# 1.1.1: only the kernel kernels_picker.dll changes. The 2D box of a Gaussian very close to the
# camera exceeded the int32 range and the Gaussian was lost; the limits are now kept within +-1e9 before the conversion
# (source/LrpKernels/kernels.cpp, safe_int). Same method and same parameters as 1.1.
# camera check without T. The measured point, projected with the camera
# rebuilt from the matrices of the displayed view, must fall inside the clicked pixel (within 0.5 px of its center);
# the direction is also checked (0.01 degrees).
CAMERA_CHECK = "camera-check-2"
POINT_PX_MAX = 0.5
RAY_DEG_MAX = 0.01
FILES = {name: hashlib.sha256((HERE / name).read_bytes()).hexdigest()
         for name in ("picker/gs_picker.py", "native/kernels_picker.dll", "bridge.py")}
NEED = ["x", "y", "z", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3", "opacity"]


def camera_from_capture(cap):
    """Pinhole camera of the picker from the captured matrices. Returns camera, pixel (u, v in continuous pixels), scale."""
    P, V, M = (np.asarray(cap[k], float).reshape(4, 4).T for k in ("P", "V", "M"))
    MV = V @ M
    A = MV[:3, :3]
    s = float(np.cbrt(abs(np.linalg.det(A))))
    if not s > 0:
        raise ValueError("Degenerate view matrix")
    flip = np.diag([1.0, -1.0, -1.0])  # OpenGL (y up, looks at -z) -> picker (y down, looks at +z)
    R = flip @ (A / s)
    t = flip @ (MV[:3, 3] / s)
    w, h = float(cap["w"]), float(cap["h"])
    if abs(P[3, 2] + 1) > 1e-6 or abs(P[3, 3]) > 1e-6:
        raise ValueError("Only perspective cameras are supported")
    cam = dict(R=R, t=t, fx=P[0, 0] * w / 2, fy=P[1, 1] * h / 2, cx=(1 - P[0, 2]) * w / 2, cy=(1 + P[1, 2]) * h / 2)
    return cam, (float(cap["u"]) * w, float(cap["v"]) * h), s


class NuovoPicker:
    """Light index on the table prepared by the viewer (local coordinates, float64, fields FIELDS)."""

    def __init__(self, table, fields):
        idx = [fields.index(n) for n in NEED]
        self.table, self.idx = table, idx
        tic = time.perf_counter()
        self.xyz = np.ascontiguousarray(np.asarray(table[:, idx[:3]], np.float32))
        sc = np.asarray(table[:, idx[3:6]], np.float64)
        self.smax = np.exp(sc.max(1)).astype(np.float32)
        self.build_ms = 1000 * (time.perf_counter() - tic)

    def _select(self, cam, uv, near, half):
        R = np.ascontiguousarray(cam["R"], np.float64).reshape(1, 9)
        t = np.ascontiguousarray(cam["t"], np.float64).reshape(1, 3)
        K = np.ascontiguousarray([[cam["fx"], cam["fy"], cam["cx"], cam["cy"]]], np.float64)
        uv_ = np.ascontiguousarray(uv, np.float64).reshape(1, 2)
        near_ = np.ascontiguousarray([near], np.float64)
        counts = np.zeros(1, np.int64)
        args = (self.xyz, self.smax, len(self.xyz), R, t, K, uv_, near_, 1, float(half))
        gs_picker._DLL.select_gaussians(*args, None, counts, 0)
        offsets = np.array([0, counts[0]], np.int64)
        index = np.empty(max(int(counts[0]), 1), np.int64)
        import ctypes as ct
        gs_picker._DLL.select_gaussians(*args, offsets.ctypes.data_as(ct.c_void_p), index, 1)
        return index[:counts[0]]

    def pick(self, cap, near=None, T=None):
        """T is not used at any step; it stays among the arguments only for the callers."""
        tic = time.perf_counter()
        cam, (u, v), scale = camera_from_capture(cap)
        C = np.asarray(cap["record"]["C"], float)
        r = np.asarray(cap["record"]["r"], float)
        r = r / np.linalg.norm(r)
        # consistency check: the camera rebuilt from the matrices (float32, those of the GPU) and the ray C, r computed
        # by the viewer in double precision. centre_abs (project units) and centre_relative are only diagnostics:
        # the offset of the center comes from the float32 precision of the view matrix. There is no threshold
        # on the center; what counts is where the measured point falls in the image (below, after the computation)
        centre = -cam["R"].T @ cam["t"]
        d = np.array([(u - cam["cx"]) / cam["fx"], (v - cam["cy"]) / cam["fy"], 1.0])
        ray = cam["R"].T @ (d / np.linalg.norm(d))
        span = max(1.0, float(np.linalg.norm(C)))
        centre_abs = float(np.linalg.norm(centre - C))
        # angle with atan2: arccos of the dot product is inaccurate near 1 with float32 matrices
        ray_err = float(np.degrees(np.arctan2(np.linalg.norm(np.cross(ray, r)), float(ray @ r))))
        if not ray_err <= RAY_DEG_MAX:
            self._mismatch(cap)
            raise ValueError(f"Camera reconstruction mismatch (ray {ray_err:.3g} deg, limit {RAY_DEG_MAX} deg)")
        if near is None:
            near = 1e-3
        sigma = gs_picker.SIGMA_W
        index = self._select(cam, (u, v), near, math.ceil(3 * sigma) + 1)
        if not len(index):
            return dict(status="NESSUNA_GAUSSIANA", select_ms=1000 * (time.perf_counter() - tic))
        sel = np.sort(index)
        rows = np.asarray(self.table[sel][:, self.idx], np.float64)
        table14 = np.zeros((len(sel), 14))
        table14[:, :3] = rows[:, :3]
        table14[:, 3:6] = rows[:, 3:6]
        table14[:, 6:10] = rows[:, 6:10]
        table14[:, 10] = rows[:, 10]
        t_sel = time.perf_counter()
        res = gs_picker.pick_table(table14, cam, u, v, near, sigma)
        # the selected Gaussians stay in the result (private key, never serialized) so that
        # the LRP layers (lrp_layers.layers_for_pick) use them again instead of repeating the selection
        res["_table14"] = table14
        point_px = None
        if res.get("status") == "OK":
            # does the measured point X = C + depth*r, projected with the rebuilt camera, fall in the clicked pixel?
            X = C + float(res["depth"]) * r
            p = cam["R"] @ X + cam["t"]
            point_px = float(np.hypot(cam["fx"] * p[0] / p[2] + cam["cx"] - u, cam["fy"] * p[1] / p[2] + cam["cy"] - v))                 if p[2] > 0 else float("inf")
            if not point_px <= POINT_PX_MAX:
                self._mismatch(cap)
                raise ValueError(f"Camera reconstruction mismatch (measured point {point_px:.3g} px from the clicked pixel, "
                                 f"limit {POINT_PX_MAX} px)")
        res["select_ms"] = 1000 * (t_sel - tic)
        res["fit_ms"] = 1000 * (time.perf_counter() - t_sel)
        res["gaussians_selected"] = int(len(sel))
        res["camera_check"] = dict(centre_abs=centre_abs, centre_relative=centre_abs / span, ray_deg=ray_err,
                                   model_scale=scale, point_px=point_px, point_px_max=POINT_PX_MAX,
                                   ray_deg_max=RAY_DEG_MAX, rule=CAMERA_CHECK)
        res["camera"] = dict(R=cam["R"].tolist(), t=cam["t"].tolist(), fx=cam["fx"], fy=cam["fy"], cx=cam["cx"],
                             cy=cam["cy"], u=u, v=v)
        if res.get("status") == "OK":
            # the depth of the picker is along its own ray, equal to r within the check above
            res["xyz_capture_ray"] = (C + res["depth"] * r).tolist()
        return res


    @staticmethod
    def _mismatch(cap):
        import json
        (HERE / "ultima_cattura_non_coerente.json").write_text(json.dumps(cap, default=float), encoding="utf-8")


STATUS_TEXT = {"NESSUNA_GAUSSIANA": "no Gaussians along the clicked ray",
               "SENZA_SUPPORTO": "no surface with enough support along the clicked ray"}


def result_for_viewer(res, cap, T):
    """Result in the same form as that of the viewer methods."""
    C = np.asarray(cap["record"]["C"], float)
    r = np.asarray(cap["record"]["r"], float)
    r = r / np.linalg.norm(r)
    if res.get("status") != "OK":
        # the status codes of the frozen picker are in Italian: English message for the interface
        reason = STATUS_TEXT.get(str(res.get("status")), str(res.get("status")))
        raise ValueError("New Picker: " + reason)
    depth = float(res["depth"])
    n = np.asarray(res["normal"], float)
    incidence = float(np.degrees(np.arccos(min(1.0, abs(float(n @ r))))))
    alt = res.get("alternative_depth")
    support = float(res["support"])
    ratio = float(res.get("alternative_ratio") or 0.0)
    warn = support < 0.3 or ratio >= 0.5
    reasons = []
    if support < 0.3:
        reasons.append(f"low support ({support:.2f})")
    if ratio >= 0.5:
        reasons.append(f"second surface at depth {alt:.4g} with {ratio:.2f} of the evidence")
    return dict(
        depth=depth, xyz=(C + depth * r).tolist(), model=VERSION,
        diagnostics=dict(
            geometry="Densest plane of light returns (area-weighted)", residual_m=float(res["spread"]),
            stability_m=None, incidence=incidence, effective_support=support, indicator_m=float(res["spread"]),
            scales=[], candidate_count=int(res.get("returns", 0)), warning=bool(warn),
            warning_text=("Indicator, not a probability: " + "; ".join(reasons)) if warn else None,
            interpretation="Uncalibrated internal indicators: support, second hypothesis, spread",
            support=support, alternative_depth=alt, alternative_ratio=ratio, spread=float(res["spread"]),
            alternative_xyz=(C + float(alt) * r).tolist() if alt else None,
            footprint=float(res["footprint"]), normal=res["normal"], returns=int(res.get("returns", 0)),
            gaussians_selected=res.get("gaussians_selected"), camera_check=res.get("camera_check"),
            select_ms=res.get("select_ms"), fit_ms=res.get("fit_ms")),
        camera=res.get("camera"))
