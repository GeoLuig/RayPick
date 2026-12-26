"""RayPick: reference mesh (OBJ) and the point M0 (first mesh face met by the clicked ray, two-sided).

Ray casting: Open3D RaycastingScene (float32, on coordinates reduced to the mesh centre) finds the candidate faces; the
distance along the ray is then recomputed in float64 (Moller-Trumbore) on the original coordinates, so that large (UTM)
coordinates lose no precision. A hit needs |det| > 1e-15 and t > 1e-9.
Sign of a measured point P with respect to M0: s = (P - M0) . d / epsilon, > 0 behind the mesh, < 0 in front of it.
"""
import hashlib
import importlib.util
import json
import os
import sys
import threading
import time
import uuid
from pathlib import Path

import numpy as np

import cache_locations
import vc_runtime

ROOT = Path(__file__).resolve().parent
KIND = "MeshReference"
FORMAT = 1
PLY_MESSAGE = "This is a PLY file: use Open Gaussian PLY for Gaussian Splatting models."
_O3D = None


def open3d_core():
    """Open3D compiled module only (the full package needs plotting libraries the app does not use)."""
    global _O3D
    if _O3D is None:
        if "pybind" in sys.modules:
            _O3D = sys.modules["pybind"]
            return _O3D
        f = Path(sys.executable).resolve().parent / "open3d" / "cpu" / "pybind.cp311-win_amd64.pyd"
        if not f.is_file():
            f = ROOT / "runtime" / "python" / "open3d" / "cpu" / "pybind.cp311-win_amd64.pyd"
        spec = importlib.util.spec_from_file_location("pybind", str(f))
        try:
            module = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(module)
        except ImportError as e:
            raise vc_runtime.explain(e, "OBJ meshes") from None
        sys.modules["pybind"] = module
        _O3D = module
    return _O3D


def check_obj(path):
    """OBJ only. A PLY (by name or by content) is refused with the message that says where to open it."""
    p = Path(path)
    if not p.is_file():
        raise ValueError("Mesh file not found: " + str(p))
    with open(p, "rb") as f:
        head = f.read(4)
    if p.suffix.lower() == ".ply" or head[:3] == b"ply":
        raise ValueError(PLY_MESSAGE)
    if p.suffix.lower() != ".obj":
        raise ValueError("Open mesh reads OBJ files only: " + p.name)
    return p


def read_obj(path, tick=None):
    """Vertices (float64) and triangles (polygons as fans) of an OBJ; negative indices are relative to the vertices read."""
    V, F = [], []
    with open(path, "rb") as fh:
        for k, line in enumerate(fh):
            if tick and not k & 0x7FFF:
                tick(fh.tell())
            if line[:2] == b"v ":
                p = line.split()
                V.append((float(p[1]), float(p[2]), float(p[3])))
            elif line[:2] == b"f ":
                n = len(V)
                idx = [int(q.split(b"/")[0]) for q in line.split()[1:] if q[:1] != b"#"]
                idx = [i - 1 if i > 0 else n + i for i in idx]
                for i in range(1, len(idx) - 1):
                    F.append((idx[0], idx[i], idx[i + 1]))
    V = np.array(V, float).reshape(-1, 3)
    F = np.array(F, np.int64).reshape(-1, 3)
    if not len(F):
        raise ValueError("No faces in " + Path(path).name)
    if F.min() < 0 or F.max() >= len(V):
        raise ValueError("Face indices out of range in " + Path(path).name)
    if not np.isfinite(V).all():
        raise ValueError("Non-finite vertices in " + Path(path).name)
    return V, F


def sha256(path, tick=None):
    h = hashlib.sha256()
    with open(path, "rb") as f:
        for b in iter(lambda: f.read(1 << 22), b""):
            h.update(b)
            if tick:
                tick(f.tell())
    return h.hexdigest()


class MeshReference:
    def __init__(self, V, F, files=(), name="mesh"):
        self.V, self.F, self.files, self.name = V, F, list(files), name
        self.min, self.max = V.min(0), V.max(0)
        self.center = (self.min + self.max) / 2
        self.diag = float(np.linalg.norm(self.max - self.min))
        c = open3d_core()
        self._core = c.core
        self.scene = c.t.geometry.RaycastingScene()
        self.scene.add_triangles(self._t((V - self.center).astype(np.float32)), self._t(F.astype(np.uint32)))
        self.lock = threading.Lock()
        self.id = None

    def _t(self, a):
        return self._core.Tensor(np.ascontiguousarray(a))

    def _moller(self, C, d, faces):
        A, B, D = (self.V[self.F[faces, k]] for k in range(3))
        e1, e2 = B - A, D - A
        h = np.cross(d, e2)
        det = np.einsum("ij,ij->i", e1, h)
        with np.errstate(divide="ignore", invalid="ignore"):
            inv = 1 / det
            s = C - A
            u = np.einsum("ij,ij->i", s, h) * inv
            q = np.cross(s, e1)
            v = q @ d * inv
            t = np.einsum("ij,ij->i", e2, q) * inv
        ok = (np.abs(det) > 1e-15) & (u >= 0) & (v >= 0) & (u + v <= 1) & (t > 1e-9)
        return np.where(ok, t, np.inf)

    def cast(self, C, d):
        """First two-sided hit of the ray C + t d. None if the mesh is not met."""
        C = np.asarray(C, float)
        d = np.asarray(d, float)
        if C.shape != (3,) or d.shape != (3,) or not (np.isfinite(C).all() and np.isfinite(d).all()) or not np.linalg.norm(d) > 0:
            raise ValueError("Invalid ray")
        d = d / np.linalg.norm(d)
        o = C - self.center
        # float32 origin close to the mesh: move along the ray to just before its bounding sphere
        shift = max(0.0, float(-o @ d) - self.diag)
        o = o + shift * d
        a = np.cross(d, [1.0, 0, 0] if abs(d[0]) < .9 else [0, 1.0, 0])
        a /= np.linalg.norm(a)
        b = np.cross(d, a)
        # the ray and eight neighbours a few float32 steps away: no candidate is lost on an edge
        e = 4e-7 * max(self.diag, float(np.abs(o).max()))
        off = [0 * a] + [e * (np.cos(k * np.pi / 4) * a + np.sin(k * np.pi / 4) * b) for k in range(8)]
        rays = np.array([np.r_[o + w, d] for w in off], np.float32)
        with self.lock:
            hit = self.scene.cast_rays(self._t(rays))
            lst = self.scene.list_intersections(self._t(rays))
        first = hit["primitive_ids"].numpy()
        cand = np.unique(np.r_[first[np.isfinite(hit["t_hit"].numpy())].astype(np.int64), lst["primitive_ids"].numpy().astype(np.int64)])
        if not len(cand):
            return None
        t = self._moller(C, d, cand)
        k = int(np.argmin(t))
        if not np.isfinite(t[k]):
            return None
        face = int(cand[k])
        P = self.V[self.F[face]]
        n = np.cross(P[1] - P[0], P[2] - P[0])
        ln = float(np.linalg.norm(n))
        n = n / ln if ln else n
        back = bool(n @ d > 0)
        return {"t": float(t[k]), "xyz": (C + t[k] * d).tolist(), "face": face, "back_face": back,
                "normal": (-n if back else n).tolist()}

    def measure(self, C, d, epsilon, points):
        """M0 of the ray and, for every point {key: xyz}, distance and signed distance (project units and epsilon)."""
        if not (np.isfinite(epsilon) and epsilon > 0):
            raise ValueError("Invalid epsilon")
        m = self.cast(C, d)
        out = {"mesh": self.id, "epsilon": float(epsilon), "hit": m is not None, "M0": m, "points": {}}
        if m is None:
            return out
        d = np.asarray(d, float)
        d = d / np.linalg.norm(d)
        X = np.asarray(m["xyz"])
        for key, p in (points or {}).items():
            p = None if p is None else np.asarray(p, float)
            if p is None or p.shape != (3,) or not np.isfinite(p).all():
                continue
            v = p - X
            dist, s = float(np.linalg.norm(v)), float(v @ d)
            out["points"][key] = {"distance": dist, "along_ray": s, "distance_eps": dist / epsilon, "signed_eps": s / epsilon,
                                  "side": "behind" if s > 0 else "in front"}
        return out

    def info(self):
        return {"id": self.id, "name": self.name, "vertices": len(self.V), "faces": len(self.F), "min": self.min.tolist(),
                "max": self.max.tolist(), "center": self.center.tolist(), "files": self.files}


# share of the opening time of every phase: the bar is proportional to the bytes inside "check" and "read"
WEIGHTS = {"check": (0.0, 0.05), "read": (0.05, 0.80), "save": (0.80, 0.86), "tree": (0.86, 1.0),
           "cached": (0.05, 0.40), "cached-tree": (0.40, 1.0)}


def load(paths, progress=lambda *_, **__: None):
    """One mesh from one or more OBJ tiles, with the cache next to the data (keyed by the files' SHA-256).

    progress(text, value=, done=, total=, cached=): value = fraction of the whole opening, done / total = bytes of the phase."""
    paths = [check_obj(p) for p in paths]
    if not paths:
        raise ValueError("No mesh file")
    vc_runtime.check("vcomp140.dll", "OBJ meshes")      # before reading a large file
    t0 = time.perf_counter()
    total = sum(p.stat().st_size for p in paths) or 1

    def step(phase, text, before=0):
        """Callback of one file: `before` = bytes of the previous tiles."""
        a, b = WEIGHTS[phase]

        def tick(n):
            done = min(before + n, total)
            progress(text, value=a + (b - a) * done / total, done=done, total=total)
        tick(0)
        return tick
    files, before = [], 0
    for p in paths:
        size = p.stat().st_size
        files.append({"path": str(p.resolve()), "name": p.name, "bytes": size, "sha256": sha256(p, step("check", "Checking " + p.name, before))})
        before += size
    mid = files[0]["sha256"] if len(files) == 1 else hashlib.sha256("".join(f["sha256"] for f in files).encode()).hexdigest()
    V = F = None
    cached = None
    for root in cache_locations.read_roots(paths[0], KIND):
        f = Path(root) / f"{mid}-v{FORMAT}.npz"
        if f.is_file():
            progress("Reading the cache", value=WEIGHTS["cached"][0], cached=True)
            try:
                with np.load(f) as z:
                    V, F, starts = z["V"], z["F"], z["starts"]
                cached = str(f)
                break
            except Exception:
                V = F = None
    note = ""
    from_cache = V is not None
    if V is None:
        vs, fs, starts, n, before = [], [], [0], 0, 0
        for p in paths:
            v, f = read_obj(p, step("read", "Reading " + p.name, before))
            before += p.stat().st_size
            vs.append(v)
            fs.append(f + n)
            n += len(v)
            starts.append(starts[-1] + len(f))
        V, F, starts = np.vstack(vs), np.vstack(fs), np.array(starts, np.int64)
        folder, note = cache_locations.choose(paths[0], KIND, V.nbytes + F.nbytes)
        progress("Saving the cache", value=WEIGHTS["save"][0], cached=False)
        if folder:
            tmp = Path(folder) / f".{mid}-{uuid.uuid4().hex}.tmp"
            try:
                with open(tmp, "wb") as fh:
                    np.savez(fh, V=V, F=F, starts=starts)
                final = Path(folder) / f"{mid}-v{FORMAT}.npz"
                os.replace(tmp, final)
                cached = str(final)
            except OSError as e:
                note = str(e)
                tmp.unlink(missing_ok=True)
    progress("Building the ray-casting tree", value=WEIGHTS["cached-tree" if from_cache else "tree"][0], cached=from_cache)
    m = MeshReference(V, F, files, paths[0].name if len(paths) == 1 else f"{paths[0].name} + {len(paths) - 1}")
    m.id, m.starts, m.cache, m.cache_note, m.from_cache = mid, starts, cached, note, from_cache
    m.seconds = time.perf_counter() - t0
    return m
