"""Standard baseline picker on the click ray: Median depth.

Comparison method commonly used in 3DGS renderers, computed NEXT TO the frozen Light-Return Picker: it changes nothing in
nuovo_picker/, does not call NuovoPicker.pick and does not touch lrp_layers.py or the point of any other method. It uses
the same Gaussians as the picker (lrp_layers.table_for_capture, i.e. the selection of bridge.NuovoPicker) and the same
frozen DLL kernels_picker.dll, kernel `events` on the clicked pixel ONLY (radius 0), like the opacity graph of SuperSplat
(lrp_profile.pixel_profile).

The `events` kernel composites the fragments of the pixel like the renderer of the viewer (PlayCanvas gsplat): Gaussians
sorted by the depth of the center, front-to-back compositing, alpha_i = opacity x 2D profile (cut at m = 8),
alpha <= 0.999999, stop at transmittance < 1e-4. For each fragment it returns the contribution w_i = T_i * alpha_i (light
of the pixel stopped by that Gaussian, T_i = transmittance in front of it) and the depth of the point of the pixel ray
where the 3D Gaussian is densest (ray-Gaussian intersection of Gaussian Opacity Fields and RaDe-GS).

Definitions:
- Median depth (MedianDepth): the depth along the ray of the clicked pixel where the accumulated transmittance, composited
  front-to-back as in the rendering, drops to 0.5. The fragment is the first one after which the transmittance is <= 0.5
  (i.e. the last with T_i > 0.5, like z_median = max{z_i | T_i > 0.5} of 2DGS, eq. 19). Depth = the depth of maximum
  density of that Gaussian along the ray. If the transmittance never drops to 0.5 the method gives NO point (FAILED, with
  the fraction of light stopped): there is no fallback.
- Max-contribution Gaussian (MaxContribution): no longer computed, neither live nor afterwards; the clicks of older
  sessions keep it and stay readable.
The point is on the recorded ray of the click: xyz = C + depth * r (same formula as the LRP).

The camera is rebuilt from the capture of the click (bridge.camera_from_capture, pure function) with the check of
lrp_profile.camera (ray direction) and the check of the LRP point (lrp_profile.point_check: the Median depth point must
fall within 0.5 px of the clicked pixel, otherwise FAILED). A check on the rebuilt center is not used, because the float32
view matrix alone can move it by more than 1e-5 (relative). The capture is built from the click record (matrices P, V, M,
framebuffer, fractions u, v, center and ray moved to the local origin): so the live, Replay and offline computations
(metodi_raggio_sessione.py) start from the same numbers and give the same result.
"""
import math
import time

import numpy as np

import lrp_layers
import lrp_profile

VERSION = "ray-baselines-3"  # only Median depth; camera check as in the LRP
KEYS = ("MedianDepth",)
LEVEL = 0.5
NAMES = {"MedianDepth": "Median depth", "MaxContribution": "Max-contribution Gaussian"}  # the second one only to read old sessions


def capture_from_record(rec):
    """Capture of the click from the recorded record (same fields as captureOf in viewer/app/np1-ray.mjs)."""
    cam = rec.get("camera") or {}
    org = (rec.get("frame") or {}).get("origin") or [0.0, 0.0, 0.0]
    C, r = rec.get("C"), rec.get("r")
    if not all(isinstance(cam.get(k), list) for k in ("view", "projection", "model")) or not C or not r:
        return None
    if not isinstance(rec.get("u"), (int, float)) or not isinstance(rec.get("v"), (int, float)):
        return None
    return dict(job=dict(id=rec.get("id"), dataset=rec.get("name"), anchor="baselines"),
                record=dict(C=[float(x) - float(o) for x, o in zip(C, org)], r=r),
                V=cam["view"], P=cam["projection"], M=cam["model"], w=cam.get("deviceWidth"), h=cam.get("deviceHeight"),
                u=rec["u"], v=rec["v"], frame=rec.get("frame"))


def fragments(picker, cam, u, v, near=1e-3):
    """All fragments of the clicked pixel, in the compositing order of the kernel (no filter, no reordering)."""
    K = np.array([cam["fx"], cam["fy"], cam["cx"], cam["cy"]], float)
    index = picker._select(cam, (u, v), near, math.ceil(3 * lrp_layers.SW) + 1)
    sel = np.sort(index)
    table14 = lrp_layers.table_for_capture(picker, cam, u, v, near)
    d_cam = np.array([(u - cam["cx"]) / cam["fx"], (v - cam["cy"]) / cam["fy"], 1.0])
    cosz = 1.0 / float(np.linalg.norm(d_cam))
    if not len(table14):
        return dict(n=0, w=np.empty(0), Z=np.empty(0), id=np.empty(0, int), cosz=cosz, selected=0, centre_Z=np.empty(0))
    ev = lrp_layers.events(lrp_layers.gaussian_array(table14), cam["R"], cam["t"], K, near, np.array([u, v], float), 0)
    gid = sel[ev["id"]] if len(ev["id"]) else np.empty(0, int)
    centre_Z = table14[ev["id"], :3] @ np.asarray(cam["R"], float)[2] + float(np.asarray(cam["t"], float)[2]) if len(ev["id"]) else np.empty(0)
    return dict(n=int(len(ev["w"])), w=ev["w"], Z=ev["Z"], id=gid, cosz=cosz, selected=int(len(sel)), centre_Z=centre_Z)


def choose(fr):
    """Index of the fragment chosen by Median depth, with the quantities needed for checking."""
    w, n = fr["w"], fr["n"]
    T_after = 1.0 - np.cumsum(w) if n else np.empty(0)   # transmittance after each fragment (T_i - w_i = T_i (1 - alpha_i))
    T_before = np.concatenate([[1.0], T_after[:-1]]) if n else np.empty(0)
    out = dict(T_after=T_after, T_before=T_before, opacity=float(1.0 - T_after[-1]) if n else 0.0)
    cross = np.flatnonzero(T_after <= LEVEL)
    out["median"] = int(cross[0]) if len(cross) else None
    return out


def _result(key, k, fr, ch, C, r, origin, extra):
    Zv = float(fr["Z"][k])
    if not (Zv > 0):
        return dict(status="FAILED", method=key, reason="the chosen Gaussian is densest behind the camera along the ray",
                    fragment_index=k, **extra)
    depth = Zv / fr["cosz"]                              # along the ray, like `depth` of the LRP
    local = C + depth * r
    tb, ta = float(ch["T_before"][k]), float(ch["T_after"][k])
    return dict(status="VALID", method=key, depth=depth, view_depth=Zv, xyz=(local + origin).tolist(), local_xyz=local.tolist(),
                fragment_index=int(k), fragments=fr["n"], gaussian_index=int(fr["id"][k]),
                contribution=float(fr["w"][k]), alpha=float(fr["w"][k] / tb) if tb > 0 else None,
                transmittance_before=tb, transmittance_after=ta, opacity_total=ch["opacity"],
                centre_depth=float(fr["centre_Z"][k]) / fr["cosz"], lateral=0.0, **extra)


def chart(picker, cap, near=1e-3, limit=4000):
    """Data of the graph (display only, never recorded): fragments of the clicked pixel IN COMPOSITING ORDER, with the depth
    along the ray, the contribution, the transmittance before and after, and the fragment chosen by Median depth."""
    tic = time.perf_counter()
    cam, u, v = lrp_profile.camera(cap)
    fr = fragments(picker, cam, u, v, near)
    ch = choose(fr)
    n = fr["n"]
    keep = np.arange(n)
    if n > limit:  # keeps the fragments that give the most light and the two chosen ones; the transmittances stay the full ones
        top = set(np.argsort(-fr["w"], kind="stable")[:limit].tolist()) | ({ch["median"]} if ch["median"] is not None else set())
        keep = np.array(sorted(top), int)
    return dict(status="OK" if n else "SENZA_RITORNI", version=VERSION, level=LEVEL, fragments=n, shown=int(len(keep)),
                truncated=int(n - len(keep)), opacity_total=ch["opacity"], order=keep.tolist(),
                depth=(fr["Z"][keep] / fr["cosz"]).tolist() if n else [], light=fr["w"][keep].tolist() if n else [],
                before=ch["T_before"][keep].tolist() if n else [], after=ch["T_after"][keep].tolist() if n else [],
                median=ch["median"], ms=1000 * (time.perf_counter() - tic))


def compute(picker, cap, near=1e-3):
    """Median depth for one click. cap: capture (capture_from_record or the LRP one). Never raises for an empty pixel."""
    tic = time.perf_counter()
    cam, u, v = lrp_profile.camera(cap)                  # check: ray direction (the point is checked below)
    C = np.asarray(cap["record"]["C"], float)
    r = np.asarray(cap["record"]["r"], float)
    r = r / np.linalg.norm(r)
    origin = np.asarray(((cap.get("frame") or {}).get("origin")) or [0.0, 0.0, 0.0], float)
    fr = fragments(picker, cam, u, v, near)
    ch = choose(fr)
    ms = 1000 * (time.perf_counter() - tic)
    common = dict(version=VERSION, level=LEVEL, selected_gaussians=fr["selected"], fragments=fr["n"],
                  opacity_total=ch["opacity"], ms=ms, pixel=[u, v])
    extra = dict(durationMs=ms)
    out = {}
    if ch["median"] is None:
        out["MedianDepth"] = dict(status="FAILED", method="MedianDepth", fragments=fr["n"], opacity_total=ch["opacity"],
                                  reason=("no Gaussian along the clicked pixel" if not fr["n"] else
                                          f"the transmittance never falls to {LEVEL}: the Gaussians stop "
                                          f"{100 * ch['opacity']:.0f}% of the light of the clicked pixel"), **extra)
    else:
        out["MedianDepth"] = _result("MedianDepth", ch["median"], fr, ch, C, r, origin, extra)
        q = out["MedianDepth"]
        if q.get("status") == "VALID":
            # as in the LRP (camera-check-2), the measured point must fall in the clicked pixel (0.5 px)
            chk = lrp_profile.point_check(cap, cam, u, v, q["depth"])
            common["camera_check"] = chk
            if not chk["ok"]:
                out["MedianDepth"] = dict(status="FAILED", method="MedianDepth", fragments=fr["n"], opacity_total=ch["opacity"],
                                          camera_check=chk,
                                          reason=(f"Camera reconstruction mismatch (measured point {chk['point_px']:.3g} px from "
                                                  f"the clicked pixel, limit {chk['point_px_max']} px)"), **extra)
    out["common"] = common
    return out
