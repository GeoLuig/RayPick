"""GS surface picker: surface under the click in a 3D Gaussian Splatting model.

Idea:
  1. The Gaussians are composited as the renderer does, on the pixels of a small window.
  2. Each fragment is a "light return": weight = opacity x transmittance in front,
     depth = point of the ray where the 3D Gaussian is densest.
  3. The weight is divided by the area of the Gaussian in pixels: it counts how many independent
     primitives support a surface, not how many pixels a giant veil covers.
  4. The surface is the plane (affine inverse depth) that passes through the densest zone
     of the returns, with uncertainty = thickness of the Gaussian + one pixel.
  5. The measured point is the intersection of that plane with the click ray.

No metric tolerance, no training, no site data.
The output coordinates are those of the PLY.
"""
import argparse
import ctypes as ct
import json
import math
import time
from pathlib import Path

import numpy as np

_HERE = Path(__file__).resolve().parent
# Build without OpenMP: it depends only on KERNEL32 and also runs where the Visual C++ runtime is missing.
_DLL = ct.CDLL(str(_HERE.parent / "native" / "kernels_picker.dll"))
_d = np.ctypeslib.ndpointer(np.float64, flags="C_CONTIGUOUS")
_f = np.ctypeslib.ndpointer(np.float32, flags="C_CONTIGUOUS")
_q = np.ctypeslib.ndpointer(np.int64, flags="C_CONTIGUOUS")
_DLL.select_gaussians.argtypes = [_f, _f, ct.c_int64, _d, _d, _d, _d, _d, ct.c_int, ct.c_double,
                                  ct.c_void_p, _q, ct.c_int]
_DLL.pick_window.argtypes = [_d, _d, ct.c_int64, _d, _d, _d, ct.c_double, _d, ct.c_double, _d]
_DLL.pick_window.restype = ct.c_int

SH0 = 0.28209479177387814
SIGMA_W = 3.0  # Gaussian window around the click, in screen pixels

_PLY_TYPES = {"float": "<f4", "float32": "<f4", "double": "<f8", "float64": "<f8", "uchar": "u1", "uint8": "u1",
              "char": "i1", "short": "<i2", "ushort": "<u2", "int": "<i4", "uint": "<u4"}
_FIELDS = ["x", "y", "z", "scale_0", "scale_1", "scale_2", "rot_0", "rot_1", "rot_2", "rot_3",
           "opacity", "f_dc_0", "f_dc_1", "f_dc_2"]
# The color (f_dc) is not used in the measurement: if it is missing, zero is used.
_REQUIRED = _FIELDS[:11]


def _columns(rows, n):
    """Table (n,14) from the rows of the PLY; missing color columns stay at zero."""
    table = np.zeros((n, len(_FIELDS)))
    names = rows.dtype.names
    for k, name in enumerate(_FIELDS):
        if name in names:
            table[:, k] = rows[name]
    return table


def _c(a):
    return np.ascontiguousarray(a, np.float64)


def read_ply(path):
    with open(path, "rb") as f:
        if f.readline().strip() != b"ply":
            raise ValueError("Not a PLY file")
        if not f.readline().strip().startswith(b"format binary_little_endian"):
            raise ValueError("A binary little endian PLY is needed")
        fields, count, element = [], None, None
        while True:
            line = f.readline()
            if not line:
                raise ValueError("Incomplete PLY header")
            s = line.decode("ascii", "replace").strip()
            if s == "end_header":
                break
            if s.startswith("element "):
                element = s.split()[1]
                if element == "vertex":
                    count = int(s.split()[2])
            elif s.startswith("property ") and element == "vertex":
                _, kind, name = s.split()
                fields.append((name, _PLY_TYPES[kind]))
        offset = f.tell()
    missing = [n for n in _REQUIRED if n not in dict(fields)]
    if missing:
        raise ValueError("Missing Gaussian properties: " + ", ".join(missing))
    return np.memmap(path, mode="r", dtype=np.dtype(fields), offset=offset, shape=(count,))


def covariances(table):
    """(n,14) -> array (n,13) for the kernels, and sizes (middle axis, largest axis)."""
    t = np.asarray(table, np.float64)
    q = t[:, 6:10]
    q = q / np.maximum(np.linalg.norm(q, axis=1, keepdims=True), 1e-12)
    w, x, y, z = q.T
    R = np.stack([1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y),
                  2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x),
                  2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)], 1).reshape(-1, 3, 3)
    s = np.exp(t[:, 3:6])
    M = R * s[:, None, :]
    cov = M @ M.transpose(0, 2, 1)
    g = np.empty((len(t), 13))
    g[:, :3] = t[:, :3]
    g[:, 3:9] = cov[:, [0, 0, 0, 1, 1, 2], [0, 1, 2, 1, 2, 2]]
    g[:, 9] = 1.0 / (1.0 + np.exp(-t[:, 10]))
    g[:, 10:13] = np.maximum(0.0, 0.5 + SH0 * t[:, 11:14])
    return g, np.ascontiguousarray(np.sort(s, 1)[:, 1:3])


def pinhole(position, forward, up, fov_y_deg, width, height):
    """Pinhole camera from position, direction, up vector and field of view (PLY coordinates)."""
    C = np.asarray(position, float)
    f = np.asarray(forward, float)
    f = f / np.linalg.norm(f)
    right = np.cross(f, np.asarray(up, float))
    right /= np.linalg.norm(right)
    down = np.cross(f, right)
    R = np.stack([right, down, f])
    focal = height / 2 / math.tan(math.radians(fov_y_deg) / 2)
    return dict(R=R, t=-R @ C, fx=focal, fy=focal, cx=width / 2, cy=height / 2, centre=C)


class Picker:
    """picker = Picker("model.ply"); r = picker.pick(camera, u, v)"""

    def __init__(self, ply_path):
        t0 = time.perf_counter()
        self.ply = read_ply(ply_path)
        n = len(self.ply)
        self.xyz = np.empty((n, 3), np.float32)
        for k, name in enumerate("xyz"):
            self.xyz[:, k] = self.ply[name]
        self.smax = np.exp(np.maximum(np.maximum(np.asarray(self.ply["scale_0"]), np.asarray(self.ply["scale_1"])),
                                      np.asarray(self.ply["scale_2"]))).astype(np.float32)
        self.load_seconds = time.perf_counter() - t0

    def _select(self, camera, uv, near, half):
        R = _c(camera["R"]).reshape(1, 9)
        t = _c(camera["t"]).reshape(1, 3)
        K = _c([[camera["fx"], camera["fy"], camera["cx"], camera["cy"]]])
        uv_ = _c(uv).reshape(1, 2)
        near_ = _c([near])
        counts = np.zeros(1, np.int64)
        args = (self.xyz, self.smax, len(self.xyz), R, t, K, uv_, near_, 1, float(half))
        _DLL.select_gaussians(*args, None, counts, 0)
        offsets = np.array([0, counts[0]], np.int64)
        index = np.empty(max(int(counts[0]), 1), np.int64)
        _DLL.select_gaussians(*args, offsets.ctypes.data_as(ct.c_void_p), index, 1)
        return index[:counts[0]]

    def pick(self, camera, u, v, near=1e-3, sigma_w=SIGMA_W):
        """(u,v) in continuous pixels (the center of pixel i,j is i+0.5, j+0.5)."""
        t0 = time.perf_counter()
        index = self._select(camera, (u, v), near, math.ceil(3 * sigma_w) + 1)
        if not len(index):
            return dict(status="NESSUNA_GAUSSIANA")
        table = _columns(self.ply[index], len(index))
        result = pick_table(table, camera, u, v, near, sigma_w)
        result["milliseconds"] = 1000 * (time.perf_counter() - t0)
        return result


def pick_table(table, camera, u, v, near=1e-3, sigma_w=SIGMA_W):
    """Picker on the given Gaussians only (n,14). Also used for validation."""
    gauss, size = covariances(table)
    R = _c(camera["R"]).ravel().copy()
    t = _c(camera["t"])
    K = _c([camera["fx"], camera["fy"], camera["cx"], camera["cy"]])
    out = np.zeros(9)
    ok = _DLL.pick_window(_c(gauss), _c(size), len(gauss), R, t, K, float(near), _c([u, v]), float(sigma_w), out)
    if not ok:
        return dict(status="SENZA_SUPPORTO")
    Rm = np.asarray(camera["R"], float).reshape(3, 3)
    centre = -np.linalg.solve(Rm, np.asarray(camera["t"], float))
    d_cam = np.array([(u - camera["cx"]) / camera["fx"], (v - camera["cy"]) / camera["fy"], 1.0])
    cosz = 1.0 / np.linalg.norm(d_cam)
    ray = Rm.T @ (d_cam * cosz)
    Z = float(out[0])
    depth = Z / cosz
    # plane normal: invZ(du,dv) = 1/Z + g1 du + g2 dv  <=>  n . X_cam = 1
    g1, g2 = float(out[1]), float(out[2])
    n_cam = np.array([g1 * camera["fx"], g2 * camera["fy"], 0.0])
    n_cam[2] = 1.0 / Z - g1 * (u - camera["cx"]) - g2 * (v - camera["cy"])
    normal = Rm.T @ (n_cam / np.linalg.norm(n_cam))
    if normal @ ray > 0:
        normal = -normal
    alternative = float(out[5]) / cosz if out[5] > 0 else None
    return dict(status="OK", xyz=(centre + depth * ray).tolist(), depth=depth, ray=ray.tolist(),
                origin=centre.tolist(), normal=normal.tolist(), support=float(out[3]), footprint=float(out[4]),
                alternative_depth=alternative, alternative_ratio=float(out[6]), spread=float(out[8]) / cosz,
                returns=int(out[7]))


def main():
    ap = argparse.ArgumentParser(description="Measure the surface point under a pixel of a GS model.")
    ap.add_argument("ply")
    ap.add_argument("--camera", required=True,
                    help="JSON with position, forward, up, fov_y, width, height, in the coordinates of the PLY")
    ap.add_argument("--pixel", nargs=2, type=float, required=True, help="u v (continuous pixels)")
    a = ap.parse_args()
    cfg = json.loads(Path(a.camera).read_text(encoding="utf-8-sig"))
    camera = pinhole(cfg["position"], cfg["forward"], cfg["up"], cfg["fov_y"], cfg["width"], cfg["height"])
    picker = Picker(a.ply)
    result = picker.pick(camera, *a.pixel)
    result["load_seconds"] = picker.load_seconds
    print(json.dumps(result, indent=2))


if __name__ == "__main__":
    main()
