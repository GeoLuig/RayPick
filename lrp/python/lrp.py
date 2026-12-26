"""Python wrapper of the Light-Return Picker (LRP). Needs only NumPy and the compiled library (see README.md).

Copyright (c) 2026 Luigi Barazzetti. SPDX-License-Identifier: MIT

    import lrp
    model = lrp.Model.from_ply("scene.ply")
    camera = lrp.look_at(position, forward, up, fov_y_deg, width, height)
    result = model.pick(camera, u, v)      # result["status"] == "OK" -> result["xyz"]
"""
import ctypes as ct
import math
import os
import sys
from pathlib import Path

import numpy as np

STATUS = {0: "OK", 1: "NO_GAUSSIANS", 2: "NO_SURFACE", 3: "BAD_INPUT"}


class _Gaussians(ct.Structure):
    _fields_ = [("count", ct.c_int64)] + [
        f for n in ("position", "log_scale", "rotation", "opacity_logit")
        for f in ((n, ct.POINTER(ct.c_float)), (n + "_stride", ct.c_int64))]


class Camera(ct.Structure):
    _fields_ = [("R", ct.c_double * 9), ("t", ct.c_double * 3), ("fx", ct.c_double), ("fy", ct.c_double),
                ("cx", ct.c_double), ("cy", ct.c_double)]


class _Result(ct.Structure):
    _fields_ = [("status", ct.c_int32), ("warning", ct.c_int32), ("xyz", ct.c_double * 3), ("depth", ct.c_double),
                ("origin", ct.c_double * 3), ("ray", ct.c_double * 3), ("normal", ct.c_double * 3),
                ("support", ct.c_double), ("alternative_depth", ct.c_double), ("alternative_ratio", ct.c_double),
                ("spread", ct.c_double), ("footprint", ct.c_double), ("returns", ct.c_int64), ("gaussians", ct.c_int64)]


def _load():
    names = ["lrp.dll"] if sys.platform == "win32" else ["liblrp.dylib", "liblrp.so"]
    here = Path(__file__).resolve().parent
    places = [here, here.parent / "build", here.parent / "build" / "Release"]
    files = [Path(os.environ["LRP_LIBRARY"])] if "LRP_LIBRARY" in os.environ else [p / n for p in places for n in names]
    for f in files:
        if f.exists():
            lib = ct.CDLL(str(f))
            break
    else:
        raise OSError("LRP library not found: compile it first (see README.md) or set LRP_LIBRARY")
    lib.lrp_create.argtypes, lib.lrp_create.restype = [ct.POINTER(_Gaussians)], ct.c_void_p
    lib.lrp_destroy.argtypes, lib.lrp_destroy.restype = [ct.c_void_p], None
    lib.lrp_pick.argtypes = [ct.c_void_p, ct.POINTER(Camera), ct.c_double, ct.c_double, ct.c_double, ct.POINTER(_Result)]
    lib.lrp_camera_from_matrices.argtypes = [ct.c_double * 16, ct.c_double * 16, ct.c_double, ct.c_double,
                                             ct.POINTER(Camera)]
    return lib


_lib = _load()


def camera(R, t, fx, fy, cx, cy):
    """x_cam = R x + t, with x right, y down, z forward."""
    return Camera((ct.c_double * 9)(*np.asarray(R, float).ravel()), (ct.c_double * 3)(*np.asarray(t, float)), fx, fy, cx, cy)


def look_at(position, forward, up, fov_y_deg, width, height):
    """Camera from position, viewing direction, up vector and vertical field of view."""
    C, f = np.asarray(position, float), np.asarray(forward, float)
    f = f / np.linalg.norm(f)
    right = np.cross(f, np.asarray(up, float))
    right /= np.linalg.norm(right)
    R = np.stack([right, np.cross(f, right), f])
    focal = height / 2 / math.tan(math.radians(fov_y_deg) / 2)
    return camera(R, -R @ C, focal, focal, width / 2, height / 2)


def camera_from_matrices(model_view, projection, width, height):
    """Column-major 4x4 matrices (16 values each), OpenGL / WebGL / three.js / PlayCanvas convention."""
    c = Camera()
    if _lib.lrp_camera_from_matrices((ct.c_double * 16)(*model_view), (ct.c_double * 16)(*projection), width, height, c):
        raise ValueError("Only perspective cameras with rotation, translation and uniform scale are supported")
    return c


class Model:
    def __init__(self, position, log_scale, rotation_wxyz, opacity_logit):
        n = len(position)
        arrays = [np.ascontiguousarray(a, np.float32).reshape(n, k)
                  for a, k in ((position, 3), (log_scale, 3), (rotation_wxyz, 4), (opacity_logit, 1))]
        g = _Gaussians(n)
        for (name, _), a in zip(_Gaussians._fields_[1::2], arrays):
            setattr(g, name, a.ctypes.data_as(ct.POINTER(ct.c_float)))
        self._m = _lib.lrp_create(g)
        if not self._m:
            raise ValueError("No valid Gaussians")

    @classmethod
    def from_ply(cls, path):
        """Uncompressed 3DGS PLY, binary little endian."""
        types = {"float": "<f4", "float32": "<f4", "double": "<f8", "float64": "<f8", "uchar": "u1", "uint8": "u1",
                 "char": "i1", "int8": "i1", "short": "<i2", "int16": "<i2", "ushort": "<u2", "uint16": "<u2",
                 "int": "<i4", "int32": "<i4", "uint": "<u4", "uint32": "<u4"}
        fields, count, element, first = [], None, None, None
        with open(path, "rb") as f:
            if f.readline().strip() != b"ply" or not f.readline().startswith(b"format binary_little_endian"):
                raise ValueError("A binary little-endian PLY is needed")
            while True:
                line = f.readline()
                if not line:
                    raise ValueError("Incomplete PLY header")
                w = line.decode("ascii", "replace").split()
                if not w:
                    continue
                if w[0] == "end_header":
                    break
                if w[0] == "element":
                    element = w[1]
                    first = first or element
                    if element == "vertex":
                        count = int(w[2])
                elif w[0] == "property" and element == "vertex":
                    fields.append((w[2], types[w[1]]))
            offset = f.tell()
        names = [n for n, _ in fields]
        groups = (["x", "y", "z"], ["scale_0", "scale_1", "scale_2"], ["rot_0", "rot_1", "rot_2", "rot_3"], ["opacity"])
        missing = [n for g in groups for n in g if n not in names]
        if missing or first != "vertex":
            raise ValueError("Not an uncompressed 3DGS PLY; missing: " + ", ".join(missing))
        d = np.memmap(path, mode="r", dtype=np.dtype(fields), offset=offset, shape=(count,))
        return cls(*[np.stack([d[n] for n in g], 1) for g in groups])

    def pick(self, camera, u, v, near=0.0):
        r = _Result()
        _lib.lrp_pick(self._m, camera, u, v, near, r)
        out = {"status": STATUS[r.status]}
        if r.status == 0:
            for name, _ in _Result._fields_[1:]:
                value = getattr(r, name)
                out[name] = np.array(value) if isinstance(value, ct.Array) else value
            out["warning"] = bool(out["warning"])
            out["alternative_depth"] = out["alternative_depth"] or None
        return out

    def __del__(self):
        if getattr(self, "_m", None):
            _lib.lrp_destroy(self._m)
            self._m = None
