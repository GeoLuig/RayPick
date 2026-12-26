"""Reads an E57 point cloud and writes the binary PLY that the host turns into the k-d tree (Clouds.cs).

usage: python e57_reader.py <input.e57> <output.ply>

The file is decoded by libE57Format (Boost Software License 1.0) through the compiled module of pye57 (MIT), in runtime/e57.
Written for RayPick; nothing comes from CloudCompare.

- every scan of the file, in the order of the file, each one with its own pose (rotation, then translation);
- cartesian coordinates (floating point, scaled integer or integer) or, if a scan has none, spherical ones;
- points marked as invalid (cartesianInvalidState / sphericalInvalidState different from 0) and points with coordinates
  that are not finite are left out;
- colours brought to 0-255 with the limits written in the file; intensity as stored;
- coordinates up to SINGLE units from the origin are rounded to single precision (at most 0.00003 units), larger ones keep
  the double precision of the file. The rounding gives, coordinate by coordinate, the clouds used by earlier versions of
  RayPick, so that recorded sessions and published distances stay the same;
- blocks of BLOCK points: the memory used does not depend on the size of the file.

Standard output, one line each: "PROGRESS <read> <total>" and, at the end, "DONE <written> <left out>".
Any problem: message on standard error, exit code 1.
"""
import os
import sys
from pathlib import Path

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))      # the bundled Python does not add the folder of the script
import vc_runtime

FOLDER = Path(__file__).resolve().parent / "runtime" / "e57"
BLOCK = 1 << 19
SINGLE = 1024.
HEADER_COUNT = 12          # fixed width: the number of valid points is known only at the end


def library():
    os.add_dll_directory(str(FOLDER))
    sys.path.insert(0, str(FOLDER))
    try:
        import libe57
    except ImportError as e:
        raise vc_runtime.explain(e, "E57 point clouds") from None
    return libe57


def number(node, name, default=None):
    if not node.isDefined(name):
        return default
    n = node[name]
    return float(n.scaledValue() if hasattr(n, "scaledValue") else n.value())


def pose(scan):
    """Rotation matrix and translation of the scan (E57: X_file = R x + t); None if the pose does nothing."""
    if not scan.isDefined("pose"):
        return None
    p = scan["pose"]
    q, t = np.array([1., 0., 0., 0.]), np.zeros(3)
    if p.isDefined("rotation"):
        q = np.array([number(p["rotation"], k, 0.) for k in "wxyz"])
    if p.isDefined("translation"):
        t = np.array([number(p["translation"], k, 0.) for k in "xyz"])
    norm = np.linalg.norm(q)
    if not np.isfinite(norm) or norm == 0 or not np.isfinite(t).all():
        raise ValueError("a scan has an invalid pose")
    w, x, y, z = q / norm
    R = np.array([[1 - 2 * (y * y + z * z), 2 * (x * y - w * z), 2 * (x * z + w * y)],
                  [2 * (x * y + w * z), 1 - 2 * (x * x + z * z), 2 * (y * z - w * x)],
                  [2 * (x * z - w * y), 2 * (y * z + w * x), 1 - 2 * (x * x + y * y)]])
    return None if np.array_equal(R, np.eye(3)) and not t.any() else (R, t)


def same_grid(xyz):
    return np.where(np.abs(xyz) <= SINGLE, xyz.astype(np.float32).astype(np.float64), xyz)


def limits(scan, prototype, name):
    """Range of a colour channel: colorLimits of the scan, otherwise the range declared for the field."""
    key = name[0].upper() + name[1:]
    if scan.isDefined("colorLimits"):
        c = scan["colorLimits"]
        lo, hi = number(c, name + "Minimum"), number(c, name + "Maximum")
        if lo is not None and hi is not None and hi > lo:
            return lo, hi
    n = prototype[name]
    if hasattr(n, "scaledMinimum"):
        lo, hi = n.scaledMinimum(), n.scaledMaximum()
    else:
        lo, hi = n.minimum(), n.maximum()
    return (float(lo), float(hi)) if hi > lo and hi - lo < 1e18 else (0., 255.)


def to_byte(v, lo, hi):
    if lo != 0. or hi != 255.:
        v = (v - lo) * (255. / (hi - lo))
    return np.clip(np.rint(v), 0, 255).astype(np.uint8)


class Scan:
    def __init__(self, lib, image, node):
        self.lib, self.image, self.node = lib, image, node
        self.points = node["points"]
        self.count = int(self.points.childCount())
        self.proto = lib.StructureNode(self.points.prototype())
        has = lambda *k: all(self.proto.isDefined(n) for n in k)
        if has("cartesianX", "cartesianY", "cartesianZ"):
            self.xyz, self.invalid, self.spherical = ("cartesianX", "cartesianY", "cartesianZ"), "cartesianInvalidState", False
        elif has("sphericalRange", "sphericalAzimuth", "sphericalElevation"):
            self.xyz, self.invalid, self.spherical = ("sphericalRange", "sphericalAzimuth", "sphericalElevation"), "sphericalInvalidState", True
        else:
            raise ValueError("a scan has neither cartesian nor spherical coordinates")
        self.invalid = self.invalid if has(self.invalid) else None
        self.rgb = ("colorRed", "colorGreen", "colorBlue") if has("colorRed", "colorGreen", "colorBlue") else None
        self.intensity = has("intensity")
        self.pose = pose(node)

    def blocks(self):
        """(points read, xyz, rgb or None, intensity or None) for each block, invalid points already left out."""
        if not self.count:
            return
        lib = self.lib
        size = min(BLOCK, self.count)
        names = list(self.xyz) + list(self.rgb or ()) + (["intensity"] if self.intensity else []) + ([self.invalid] if self.invalid else [])
        data = {k: np.empty(size, np.float64) for k in names}
        buffers = lib.VectorSourceDestBuffer()
        for k in names:                                  # conversion and scaling to double are done by the library
            buffers.append(lib.SourceDestBuffer(self.image, k, data[k], size, True, True))
        ranges = [limits(self.node, self.proto, k) for k in self.rgb or ()]
        reader = self.points.reader(buffers)
        done = 0
        try:
            while True:
                n = reader.read()
                if not n:
                    break
                done += n
                a, b, c = (data[k][:n] for k in self.xyz)
                if self.spherical:
                    ce = np.cos(c)
                    xyz = np.stack([a * ce * np.cos(b), a * ce * np.sin(b), a * np.sin(c)], 1)
                else:
                    xyz = np.stack([a, b, c], 1)
                if self.pose:
                    R, t = self.pose
                    xyz = xyz @ R.T + t
                keep = np.isfinite(xyz).all(1)
                if self.invalid:
                    keep &= data[self.invalid][:n] == 0
                rgb = np.stack([to_byte(data[k][:n], *r) for k, r in zip(self.rgb, ranges)], 1) if self.rgb else None
                inten = data["intensity"][:n].astype(np.float32) if self.intensity else None
                if not keep.all():
                    xyz = xyz[keep]
                    rgb = rgb[keep] if rgb is not None else None
                    inten = inten[keep] if inten is not None else None
                yield n, xyz, rgb, inten
        finally:
            reader.close()
        if done != self.count:
            raise ValueError(f"only {done} of {self.count} points could be read")


def convert(source, output):
    lib = library()
    image = lib.ImageFile(str(source), "r")
    try:
        root = image.root()
        scans = [Scan(lib, image, root["data3D"][i]) for i in range(len(root["data3D"]))] if root.isDefined("data3D") else []
        total = sum(s.count for s in scans)
        if not total:
            raise ValueError("the file contains no points")
        rgb, inten = any(s.rgb for s in scans), any(s.intensity for s in scans)
        dtype = [("xyz", "<f8", 3)] + ([("rgb", "u1", 3)] if rgb else []) + ([("i", "<f4")] if inten else [])
        header = lambda n: ("ply\nformat binary_little_endian 1.0\ncomment RayPick e57_reader\n"
                            f"element vertex {n:>{HEADER_COUNT}d}\nproperty double x\nproperty double y\nproperty double z\n"
                            + ("property uchar red\nproperty uchar green\nproperty uchar blue\n" if rgb else "")
                            + ("property float scalar_Intensity\n" if inten else "") + "end_header\n").encode("ascii")
        read = written = 0
        print("PROGRESS", 0, total, flush=True)
        with open(output, "wb") as f:
            f.write(header(0))
            for s in scans:
                for n, xyz, c, v in s.blocks():
                    row = np.empty(len(xyz), dtype)
                    row["xyz"] = same_grid(xyz)
                    if rgb:
                        row["rgb"] = 255 if c is None else c
                    if inten:
                        row["i"] = np.nan if v is None else v
                    f.write(row)
                    read += n
                    written += len(row)
                    print("PROGRESS", read, total, flush=True)
            if not written:
                raise ValueError("the file contains no valid points")
            f.seek(0)
            f.write(header(written))
        print("DONE", written, total - written, flush=True)
    finally:
        image.close()


if __name__ == "__main__":
    try:
        convert(sys.argv[1], sys.argv[2])
    except Exception as e:
        sys.stderr.write("E57 reading failed: " + (str(e).strip().splitlines() or [type(e).__name__])[0] + "\n")
        sys.exit(1)
