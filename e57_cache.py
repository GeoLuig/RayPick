"""E57 points of the host cache (ReferenceCache\\<sha>.kd) and nearest E57 point, without external libraries.

The .kd cache of the host has a 16-byte header (magic, number of points) and then n x 3 doubles in project coordinates.
The nearest point is found by brute force in blocks (numpy): exact, and fast enough for tens of clicks.
"""
import struct
from pathlib import Path

import numpy as np

MAGIC = 0x3244495246535753


def read_kd(path):
    p = Path(path)
    with open(p, "rb") as f:
        magic, n = struct.unpack("<QQ", f.read(16))
    if magic != MAGIC:
        raise ValueError(f"{p.name}: not a KD cache of the host")
    return np.fromfile(p, dtype="<f8", offset=16, count=3 * n).reshape(n, 3)


class Nearest:
    def __init__(self, pts, block=2_000_000):
        self.pts = np.ascontiguousarray(pts, np.float64)
        self.block = block

    def __len__(self):
        return len(self.pts)

    def query(self, xyz):
        """(distance, nearest E57 point) for one point; distance as sqrt(dx^2 + dy^2 + dz^2)."""
        q = np.asarray(xyz, np.float64)
        best, arg = np.inf, -1
        for s in range(0, len(self.pts), self.block):
            d = self.pts[s:s + self.block] - q
            d2 = d[:, 0] * d[:, 0] + d[:, 1] * d[:, 1] + d[:, 2] * d[:, 2]
            k = int(np.argmin(d2))
            if d2[k] < best:
                best, arg = float(d2[k]), s + k
        p = self.pts[arg]
        delta = q - p
        return float(np.sqrt(best)), p.tolist(), delta.tolist()

    def cylinder(self, C, r, radius):
        """E57 points within `radius` of the ray C + s r (s > 0): depth s and offset from C (like native.ref_scan)."""
        C = np.asarray(C, np.float64)
        r = np.asarray(r, np.float64)
        r = r / np.linalg.norm(r)
        zs, offs = [], []
        for s0 in range(0, len(self.pts), self.block):
            d = self.pts[s0:s0 + self.block] - C
            s = d @ r
            perp2 = (d * d).sum(1) - s * s
            m = (s > 0) & (perp2 <= radius * radius)
            zs.append(s[m])
            offs.append(d[m])
        return np.concatenate(zs), np.concatenate(offs)


def _data_dirs(sha):
    """Folders _gspicker_cache\\ReferenceCache next to the E57 with this SHA-256, from the recent files of the host
    (Recent\\<sha>.json in the app profile, read only) and from the app catalog."""
    import json
    import os
    out = []
    here = Path(__file__).resolve().parent
    try:
        import cache_locations as cl
        name = cl.data_folder_name()
    except Exception:
        name = "_gspicker_cache"
    prof = os.environ.get("GS_R7_PROFILE") or (os.path.join(os.environ["LOCALAPPDATA"], "RayPick") if os.environ.get("LOCALAPPDATA") else None)
    paths = []
    if prof:
        rec = Path(prof) / "Recent" / (str(sha).lower() + ".json")
        try:
            paths.append(Path(json.loads(rec.read_text(encoding="utf-8-sig"))["Value"]))
        except (OSError, ValueError, KeyError):
            pass
    try:
        cat = json.loads((here / "viewer" / "datasets.json").read_text(encoding="utf-8-sig"))
        paths += [(here / "viewer" / s["reference"]).resolve() for s in cat.get("scenes", []) if s.get("reference")]
    except (OSError, ValueError, KeyError):
        pass
    for p in paths:
        d = p.parent / name / "ReferenceCache"
        if d not in out:
            out.append(d)
    return out


def candidates(records):
    """Possible .kd caches for the E57 of the clicks: the recorded one and, if the host rebuilt it with another name, the
    caches with the same SHA-256 of the E57 in the same folder or in the app profile."""
    import os
    out, seen = [], set()
    for rec in records:
        ref = rec.get("reference") or {}
        sha = rec.get("referenceSHA256") or ref.get("sourceSHA256")
        c = ref.get("cache")
        dirs = []
        if c:
            out.append((Path(c), ref.get("count")))
            dirs.append(Path(c).parent)
        # the cache recorded in the click may have been moved next to the E57
        # (<E57 folder>\_gspicker_cache\ReferenceCache; the folder is found from the recent files of the host, by
        # SHA-256), then next to the app, then in the user profile (location used by older versions)
        if sha:
            dirs += _data_dirs(sha)
        dirs.append(Path(__file__).resolve().parent / "cache" / "ReferenceCache")
        if os.environ.get("LOCALAPPDATA"):
            dirs.append(Path(os.environ["LOCALAPPDATA"]) / "RayPick" / "ReferenceCache")
        # first the file with the same name as the recorded one (the same cache, copied or moved), then the other caches
        # with the same SHA-256 of the E57
        if c:
            out += [(d / Path(c).name, ref.get("count")) for d in dirs[1:] if (d / Path(c).name).is_file()]
        if sha:
            for d in dirs:
                if d.is_dir():
                    out += [(p, ref.get("count")) for p in sorted(d.glob(sha + "-*.kd"))]
    uniq = []
    for p, n in out:
        if str(p) not in seen:
            seen.add(str(p))
            uniq.append((p, n))
    return uniq


def for_records(records, path=None):
    """Nearest on the cache recorded in the clicks (field reference.cache), on a cache with the same SHA-256 or on a given
    file; (None, reason) if there is none. If the number of points is recorded, it must match."""
    if path is None:
        for p, count in candidates(records):
            if p.exists():
                try:
                    with open(p, "rb") as f:
                        magic, n = struct.unpack("<QQ", f.read(16))
                except OSError:
                    continue
                if magic == MAGIC and (count is None or int(count) == n):
                    path = str(p)
                    break
    if not path or not Path(path).exists():
        return None, path
    if Path(path).suffix.lower() != ".kd":
        raise ValueError("Only the .kd cache of the host is read here")
    return Nearest(read_kd(path)), path
