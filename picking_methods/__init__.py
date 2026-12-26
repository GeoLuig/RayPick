"""RayPick: interface of the added picking methods. Documentation: ADD_A_PICKING_METHOD.md.

A method is one Python file with a function pick(click), listed in methods.json. The app does the rest: button, record,
statistics, exports, comparison with the reference point cloud (E57) and with the mesh.
"""
import importlib.util
import json
import math
import os
import re
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
VERSION = "added-methods-1"
PREFIX = "added:"                 # key of the results in the session files: "added:<abbreviation>"
ON_RAY_PX = 0.5                   # a returned point must project inside the clicked pixel, as for the built-in methods
BUILT_IN = {"LRP", "SSV", "SSE", "MED", "GC", "AT", "SPV", "SPE"}  # SPV, SPE: old abbreviations of SSV and SSE, still found in older files


class Fragments:
    """Light returns of the splats on the clicked pixel (radius 0) or in the window around it; arrays of length n."""

    def __init__(self, ev, cosz, f):
        self.n = int(len(ev["w"]))
        self.weight = ev["w"]               # light of the pixel stopped by the splat (opacity x transmittance in front)
        self.view_depth = ev["Z"]           # depth along the optical axis of the densest point of the splat on the pixel ray
        self.du, self.dv = ev["du"], ev["dv"]   # offset of the pixel from the click, in pixels
        self.pixel = ev["pixel"]            # index of the pixel inside the window
        self.gaussian = ev["id"]            # row of click.gaussians
        self.thickness = ev["thick"]        # standard deviation of the splat along the pixel ray (project units)
        # depth along the CLICKED ray: exact on the clicked pixel; for the other pixels it is the point of the clicked ray
        # with the same view depth
        self.depth = ev["Z"] / cosz


class Gaussians:
    """Splats whose footprint reaches the window around the click. Local frame: file coordinates minus click.origin."""

    def __init__(self, table):
        self.n = len(table)
        self.xyz = table[:, 0:3]
        self.sigma = np.exp(table[:, 3:6])  # standard deviations along the three axes (project units)
        self.rotation = table[:, 6:10]      # quaternion w, x, y, z
        self.opacity = 1.0 / (1.0 + np.exp(-table[:, 10]))


class Click:
    """What a method receives. Everything is read-only for the method; nothing here depends on the reference data."""

    def __init__(self, cap, cam, u, v, table, epsilon, near=1e-3):
        import lrp_layers
        self.epsilon = float(epsilon)                       # target deviation, project units
        self.pixel = (float(u), float(v))                   # clicked point in framebuffer pixels (continuous)
        self.size = (int(cap["w"]), int(cap["h"]))          # framebuffer, pixels
        # pinhole camera, local frame: x_cam = R @ x + t (x right, y down, z forward); u = fx x/z + cx, v = fy y/z + cy
        self.camera = dict(R=np.array(cam["R"], float), t=np.array(cam["t"], float), fx=cam["fx"], fy=cam["fy"], cx=cam["cx"], cy=cam["cy"])
        self.origin = np.asarray(((cap.get("frame") or {}).get("origin")) or [0.0, 0.0, 0.0], float)
        self.C = np.asarray(cap["record"]["C"], float)      # centre of projection, local frame
        r = np.asarray(cap["record"]["r"], float)
        self.r = r / np.linalg.norm(r)                      # unit direction of the clicked ray
        self.gaussians = Gaussians(table)
        self._table, self._near, self._layers = table, near, lrp_layers
        d = np.array([(u - cam["cx"]) / cam["fx"], (v - cam["cy"]) / cam["fy"], 1.0])
        self._cosz = 1.0 / float(np.linalg.norm(d))
        self._cache = {}

    def window(self, radius=9):
        """Light returns on the pixels within `radius` (0 to 9) of the click; radius 9 = the 19 x 19 window of the LRP."""
        radius = int(radius)
        if not 0 <= radius <= 9:
            raise ValueError("radius must be between 0 and 9 pixels")
        if radius not in self._cache:
            c = self.camera
            K = np.array([c["fx"], c["fy"], c["cx"], c["cy"]], float)
            if len(self._table):
                ev = self._layers.events(self._layers.gaussian_array(self._table), c["R"], c["t"], K, self._near,
                                         np.array(self.pixel, float), radius)
            else:
                ev = {k: np.empty(0) for k in ("du", "dv", "w", "Z", "thick")} | {k: np.empty(0, int) for k in ("id", "pixel")}
            self._cache[radius] = Fragments(ev, self._cosz, c["fx"])
        return self._cache[radius]

    @property
    def ray(self):
        """Light returns on the clicked pixel, front to back in the compositing order of the renderer."""
        return self.window(0)

    def point_at_depth(self, depth, **diagnostics):
        """The point C + depth * r: on the clicked ray by construction. depth in project units from the camera centre."""
        return dict(depth=float(depth), diagnostics=diagnostics)

    @staticmethod
    def no_point(reason, **diagnostics):
        return dict(no_point=str(reason), diagnostics=diagnostics)


def _plain(x):
    if isinstance(x, dict):
        return {str(k): _plain(v) for k, v in x.items()}
    if isinstance(x, (list, tuple, np.ndarray)):
        return [_plain(v) for v in x]
    if isinstance(x, np.generic):
        x = x.item()
    if isinstance(x, float) and not math.isfinite(x):
        return None
    return x if isinstance(x, (str, int, float, bool, type(None))) else str(x)


def listing(all_methods=None):
    """Methods of methods.json that are enabled (all of them with RAYPICK_ADDED_METHODS=all, used by the tests)."""
    if all_methods is None:
        all_methods = os.environ.get("RAYPICK_ADDED_METHODS") == "all"
    data = json.loads((HERE / "methods.json").read_text(encoding="utf-8-sig"))
    out, seen = [], set(BUILT_IN)
    for m in data["methods"]:
        a = str(m.get("abbreviation") or "")
        if not (all_methods or m.get("enabled", True)):
            continue
        if not re.fullmatch(r"[A-Z][A-Z0-9]{1,7}", a) or a in seen:
            raise ValueError(f"methods.json: abbreviation {a!r} must be 2-8 capital letters or digits and not already used")
        if not re.fullmatch(r"#[0-9a-fA-F]{6}", str(m.get("color") or "")):
            raise ValueError(f"methods.json: {a}: color must be #rrggbb")
        f = HERE / str(m.get("file") or "")
        if f.parent != HERE or f.suffix != ".py" or not f.is_file():
            raise ValueError(f"methods.json: {a}: file not found in picking_methods: {m.get('file')}")
        seen.add(a)
        out.append(dict(key=PREFIX + a, abbreviation=a, name=str(m.get("name") or a), color=m["color"], file=f.name))
    return out


_loaded = {}


def load(entry):
    f = HERE / entry["file"]
    stamp = f.stat().st_mtime_ns
    if _loaded.get(entry["file"], (None,))[0] != stamp:
        spec = importlib.util.spec_from_file_location("raypick_added_" + f.stem, str(f))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        if not callable(getattr(module, "pick", None)):
            raise ValueError(f"{f.name}: no function pick(click)")
        _loaded[entry["file"]] = (stamp, module)
    return _loaded[entry["file"]][1]


def checked(click, answer, key, cap, cam):
    """Turns the answer of a method into a result of the app; raises ValueError if the answer breaks the rules."""
    import lrp_profile
    if not isinstance(answer, dict):
        raise ValueError("pick(click) must return click.point_at_depth(...), {'xyz': [x, y, z]} or click.no_point(...)")
    diagnostics = _plain(answer.get("diagnostics") or {})
    if "no_point" in answer:
        if not answer["no_point"]:
            raise ValueError("no_point needs a reason")
        return dict(status="FAILED", method=key, reason=str(answer["no_point"]), diagnostics=diagnostics)
    if answer.get("xyz") is not None:                 # a point in the local frame: it must lie on the clicked ray
        p = np.asarray(answer["xyz"], float)
        if p.shape != (3,) or not np.isfinite(p).all():
            raise ValueError("xyz must be three finite numbers")
        depth = float((p - click.C) @ click.r)
        off = float(np.linalg.norm(p - click.C - depth * click.r))
        if not depth > 0 or off > ON_RAY_PX * depth / max(click.camera["fx"], click.camera["fy"]):
            raise ValueError(f"the point is not on the clicked ray (distance from the ray {off:.4g})")
    else:
        depth = float(answer.get("depth", math.nan))
    if not (math.isfinite(depth) and depth > 0):
        raise ValueError("depth must be a finite positive number")
    check = lrp_profile.point_check(cap, cam, *click.pixel, depth)
    if not check["ok"]:
        raise ValueError(f"Camera reconstruction mismatch (measured point {check['point_px']:.3g} px from the clicked pixel)")
    local = click.C + depth * click.r
    return dict(status="VALID", method=key, depth=depth, xyz=(local + click.origin).tolist(), local_xyz=local.tolist(), lateral=0.0,
                diagnostics=diagnostics)


def compute(picker, cap, epsilon, keys=None, entries=None):
    """Results of the added methods for one click: {key: result}. An error in a method gives FAILED (failure: program) for that method only."""
    import lrp_layers
    import lrp_profile
    cam, u, v = lrp_profile.camera(cap)
    table = lrp_layers.table_for_capture(picker, cam, u, v, 1e-3)
    out = {}
    for e in entries if entries is not None else listing():
        if keys is not None and e["key"] not in keys:
            continue
        tic = time.perf_counter()
        click = Click(cap, cam, u, v, table, epsilon)
        try:
            q = checked(click, load(e).pick(click), e["key"], cap, cam)
        except Exception as exc:  # noqa: BLE001  (the other methods must not stop)
            q = dict(status="FAILED", method=e["key"], reason=f"{e['abbreviation']}: {str(exc) or type(exc).__name__}", error=True, failure="program", diagnostics={})
        q["durationMs"] = 1000 * (time.perf_counter() - tic)
        q["version"] = VERSION
        out[e["key"]] = q
    return out
