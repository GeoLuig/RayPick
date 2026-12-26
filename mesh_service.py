"""RayPick: the reference mesh in the local service (routes /mesh/<operation> and GET /mesh/file). One mesh at a time."""
import re
import threading
from pathlib import Path

import mesh_reference

IMAGES = {".jpg": "image/jpeg", ".jpeg": "image/jpeg", ".png": "image/png", ".webp": "image/webp", ".bmp": "image/bmp"}


def materials(obj, limit=4000):
    """MTL files of an OBJ and the images they use: only files that exist inside the folder of the OBJ."""
    obj = Path(obj)
    root = obj.resolve().parent
    names = []
    with open(obj, "rb") as f:
        for k, line in enumerate(f):
            if line.startswith(b"mtllib "):
                names.append(line[7:].strip().decode("utf-8", "replace"))
            if k > limit:
                break
    mtl, images = [], {}

    def inside(name, base):
        p = (base / name.replace("\\", "/")).resolve()
        return p if p.is_file() and root in p.parents else None
    for n in names:
        m = inside(n, root)
        if m is None:
            continue
        mtl.append(m)
        for line in m.read_text(encoding="utf-8", errors="replace").splitlines():
            g = re.match(r"\s*map_Kd\s+(.*\S)", line, re.I)
            if not g:
                continue
            for cand in (g[1], g[1].split()[-1]):        # options (-s, -o, ...) come before the file name
                p = inside(cand, m.parent)
                if p is not None and p.suffix.lower() in IMAGES:
                    images[g[1]] = p
                    break
    return mtl, images


class Meshes:
    def __init__(self, loader=mesh_reference.load):
        self.loader = loader
        self.lock = threading.Lock()
        self.mesh, self.assets, self.job = None, [], dict(state="empty")
        self.version = 0

    def handle(self, route, q):
        op = getattr(self, "op_" + route, None)
        if op is None:
            raise ValueError("Unknown mesh operation")
        return op(q)

    def op_open(self, q):
        paths = [str(p) for p in q.get("paths") or []]
        if not paths:
            raise ValueError("No mesh file")
        for p in paths:
            mesh_reference.check_obj(p)                  # PLY and missing files are refused at once
        with self.lock:
            self.version += 1
            mine = self.version
            self.job = dict(state="loading", phase="Opening", version=mine)
        threading.Thread(target=self._load, args=(paths, mine), daemon=True).start()
        return self.op_status({})

    def _load(self, paths, mine):
        def progress(text, **state):
            with self.lock:
                if self.version == mine:
                    self.job = {**{k: v for k, v in self.job.items() if k not in ("done", "total")}, **state, "phase": text}
        try:
            m = self.loader(paths, progress)
            assets, tiles = [], []

            def add(path, kind):
                assets.append((Path(path), kind))
                return len(assets) - 1
            for p in paths:
                mtl, images = materials(p)
                tiles.append(dict(name=Path(p).name, obj=add(p, "text/plain"), bytes=Path(p).stat().st_size,
                                  mtl=[add(x, "text/plain") for x in mtl],
                                  images={n: add(x, IMAGES[x.suffix.lower()]) for n, x in images.items()}))
            with self.lock:
                if self.version != mine:
                    return
                self.mesh, self.assets = m, assets
                self.job = dict(state="ready", version=mine, info=m.info(), tiles=tiles, seconds=m.seconds, cache=m.cache,
                                cache_note=m.cache_note, from_cache=getattr(m, "from_cache", False))
        except Exception as e:  # noqa: BLE001
            with self.lock:
                if self.version == mine:
                    self.mesh, self.assets = None, []
                    self.job = dict(state="failed", version=mine, error=str(e).strip() or type(e).__name__)

    def op_status(self, q):
        with self.lock:
            return dict(self.job)

    def op_close(self, q):
        with self.lock:
            self.version += 1
            self.mesh, self.assets, self.job = None, [], dict(state="empty")
        return dict(self.job)

    def op_measure(self, q):
        with self.lock:
            m = self.mesh
        if m is None:
            raise ValueError("No mesh is open")
        if q.get("mesh") and q["mesh"] != m.id:
            raise ValueError("The mesh changed during the measurement")
        return m.measure(q["C"], q["r"], float(q["epsilon"]), q.get("points") or {})

    def op_recompute(self, q):
        """Distances of a recorded session from another reference (new files; the session is not changed)."""
        import recompute_reference
        with self.lock:
            m = self.mesh
        if not q.get("paths") and m is None:
            raise ValueError("Open a mesh first")
        return recompute_reference.mesh(q["folder"], self.loader([str(p) for p in q["paths"]]) if q.get("paths") else m)

    def asset(self, version, index):
        with self.lock:
            if version != self.job.get("version") or not 0 <= index < len(self.assets):
                raise KeyError("mesh file")
            return self.assets[index]
