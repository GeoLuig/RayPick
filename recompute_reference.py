r"""Distances of a recorded session from ANOTHER reference, computed afterwards from the saved points and rays (RayPick 1.0).

  runtime\python\python.exe -B recompute_reference.py <session folder> --mesh a.obj [b.obj ...] [--out folder]
  runtime\python\python.exe -B recompute_reference.py <session folder> --e57 cache.kd            [--out folder]

--e57 takes the KD-tree cache that the app writes for an E57 (<data folder>\_gspicker_cache\ReferenceCache\*.kd).
The session is only read. New files go in <session>\distances_<mesh|e57>_<name>_<id>: distanze.csv (one row per click and
method), statistiche.md/.json/.csv (same statistics as at Stop) and reference.json.
"""
import argparse
import csv
import hashlib
import json
import re
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import method_names
import session_rows
import statistiche_sessione as ST

VERSION = "recompute-reference-1"


def _read(folder):
    folder = Path(folder)
    if not (folder / "clicks.jsonl").is_file() or not (folder / "session.json").is_file():
        raise ValueError("Choose a recorded session folder (session.json, clicks.jsonl)")
    raw = (folder / "clicks.jsonl").read_bytes()
    rows = [json.loads(x) for x in raw.decode("utf-8").splitlines() if x.strip()]
    return folder, json.loads((folder / "session.json").read_text(encoding="utf-8")), session_rows.clicks(rows), hashlib.sha256(raw).hexdigest()


def _points(rec):
    return {k: q["xyz"] for k, q in (rec.get("results") or {}).items()
            if isinstance(q, dict) and q.get("status") == "VALID" and isinstance(q.get("xyz"), list) and len(q["xyz"]) == 3}


def _write(folder, meta, clicks, sha, kind, reference, values, rows, out):
    name = re.sub(r"[^A-Za-z0-9._-]+", "_", str(reference.get("name") or kind))[:60]
    out = Path(out) if out else folder / f"distances_{kind}_{name}_{str(reference.get('id') or '')[:8]}"
    out.mkdir(parents=True, exist_ok=True)
    s = ST.compute(folder, criterion=kind, override=values)
    s["session"]["reference"] = reference.get("name")
    s["recomputed_with"] = dict(kind=kind, version=VERSION, **reference)
    ST._write_one(s, ST.targets(out))
    with open(out / "distanze.csv", "w", newline="", encoding="utf-8") as f:
        w = csv.DictWriter(f, ["click", "id", "method", "epsilon", "x", "y", "z", "distance", "along_ray", "distance_eps", "signed_eps", "class",
                               "ref_x", "ref_y", "ref_z", "ref_normal_x", "ref_normal_y", "ref_normal_z"])
        w.writeheader()
        w.writerows(rows)
    (out / "reference.json").write_text(json.dumps(dict(version=VERSION, kind=kind, reference=reference, session=meta.get("id"),
                                                       clicks_sha256=sha), indent=1), encoding="utf-8")
    return dict(folder=str(out), statistics=ST.summary_for_viewer(s), clicks=len(clicks), distances=len(rows))


def _row(c, rec, k, p, T, d, along, ref, normal):
    n = list(normal) if normal else [None] * 3
    return dict(click=c["click"], id=rec.get("id"), method=method_names.label(k), epsilon=T, x=p[0], y=p[1], z=p[2], distance=d,
                along_ray=along, distance_eps=d / T if T else None, signed_eps=along / T if T else None, **{"class": ST.classify(d, T)},
                ref_x=ref[0], ref_y=ref[1], ref_z=ref[2], ref_normal_x=n[0], ref_normal_y=n[1], ref_normal_z=n[2])


def _epsilon(meta, clicks):
    rec = sorted({(c["record"].get("settings") or {}).get("T") for c in clicks if (c["record"].get("settings") or {}).get("T")})
    used = ST.t_rule(meta, rec, None)["used"]
    return lambda r: used or (r.get("settings") or {}).get("T")


def mesh(folder, m, out=None):
    folder, meta, clicks, sha = _read(folder)
    eps = _epsilon(meta, clicks)
    values, rows, misses = {}, [], 0
    for c in clicks:
        rec = c["record"]
        T = eps(rec)
        if not (isinstance(rec.get("C"), list) and isinstance(rec.get("r"), list) and T):
            continue
        pts = _points(rec)
        q = m.measure(rec["C"], rec["r"], T, pts)
        misses += not q["hit"]
        for k, v in q["points"].items():
            values[(c["click"], k)] = (v["distance"], v["along_ray"])
            rows.append(_row(c, rec, k, pts[k], T, v["distance"], v["along_ray"], q["M0"]["xyz"], q["M0"]["normal"]))
    ref = dict(m.info(), clicks_without_M0=misses)
    return _write(folder, meta, clicks, sha, "mesh", ref, values, rows, out)


def e57(folder, kd, out=None):
    import e57_cache
    folder, meta, clicks, sha = _read(folder)
    eps = _epsilon(meta, clicks)
    near = e57_cache.Nearest(e57_cache.read_kd(kd))
    values, rows = {}, []
    for c in clicks:
        rec = c["record"]
        T = eps(rec)
        for k, p in _points(rec).items():
            d, ref, delta = near.query(p)
            along = ST.signed_offset(delta, rec.get("r"))
            if along is None:
                continue
            values[(c["click"], k)] = (d, along)
            rows.append(_row(c, rec, k, p, T, d, along, ref, None))
    return _write(folder, meta, clicks, sha, "e57", dict(id=Path(kd).name, name=Path(kd).stem[:16], path=str(kd), count=len(near)), values, rows, out)


def main():
    ap = argparse.ArgumentParser(description="Distances of a recorded session from another reference")
    ap.add_argument("session")
    ap.add_argument("--mesh", nargs="+")
    ap.add_argument("--e57")
    ap.add_argument("--out")
    a = ap.parse_args()
    if bool(a.mesh) == bool(a.e57):
        ap.error("give --mesh or --e57")
    if a.mesh:
        import mesh_reference
        r = mesh(a.session, mesh_reference.load(a.mesh, lambda t, *_: print(t)), a.out)
    else:
        r = e57(a.session, a.e57, a.out)
    print(r["folder"], "·", r["clicks"], "clicks ·", r["distances"], "distances")


if __name__ == "__main__":
    main()
