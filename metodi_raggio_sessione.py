"""Median depth computed afterwards on a session already recorded.

  runtime\\python\\python.exe -B metodi_raggio_sessione.py <session folder> [--ply path.ply]
                                                          [--e57 cache.kd] [--out folder]

For each click it rebuilds the capture from the record (matrices P, V, M, framebuffer, u, v, ray, origin) and repeats the
computation with the same code as the viewer (ray_baselines.compute) on the Gaussians of the session PLY (same table as
replay_sessione.py). If the click already has the method, the two results are compared: they must be equal bit by bit.
The distance from the nearest E57 point is measured on the host KD cache recorded in the clicks (or --e57).
Max-contribution is no longer computed: the values recorded in old sessions stay in their files.

It NEVER writes in the session files: the output goes to <session>\\a_posteriori\\ (a folder next to the files, like
layer_reviews) or to --out. Files: metodi_raggio.json, metodi_raggio.csv, metodi_raggio.md.
statistiche_sessione.py uses them for the statistics of the clicks that have no recorded result of this method.
"""
import argparse
import csv
import datetime
import hashlib
import json
import sys
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from nuovo_picker.bridge import NuovoPicker  # noqa: E402
from nuovo_picker.picker import gs_picker  # noqa: E402
import session_rows  # noqa: E402
import e57_cache  # noqa: E402
import ray_baselines  # noqa: E402
from epsilon_text import eps  # ε in the readable texts (.md)

FIELDS = ['x', 'y', 'z', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3']
OUT_DIR = "a_posteriori"
BASENAME = "metodi_raggio"


def local_table(ply_path, origin):
    """Like replay_sessione.local_table: same table as the viewer service."""
    ply = gs_picker.read_ply(str(ply_path))
    table = np.empty((len(ply), len(FIELDS)))
    for k, name in enumerate(FIELDS):
        table[:, k] = ply[name]
    table[:, :3] -= np.asarray(origin, float)
    return table


def sha256_file(path):
    h = hashlib.sha256()
    with open(path, "rb") as fh:
        for block in iter(lambda: fh.read(1 << 22), b""):
            h.update(block)
    return h.hexdigest()


def run(folder, ply=None, e57=None, out=None, quiet=False):
    folder = Path(folder)
    meta = json.loads((folder / "session.json").read_text(encoding="utf-8"))
    raw = (folder / "clicks.jsonl").read_bytes()
    rows = [json.loads(l) for l in raw.decode("utf-8").splitlines() if l.strip()]
    clicks = session_rows.clicks(rows)  # with the late results
    ply = ply or (meta.get("scene") or {}).get("path")
    if not ply or not Path(ply).exists():
        raise SystemExit("PLY of the session not found: use --ply")
    expected = (meta.get("scene") or {}).get("id") or next((c["record"].get("dataset") for c in clicks), None)
    got = sha256_file(ply)
    if expected and got != expected:
        raise SystemExit(f"The PLY {ply} is not the one of the session (SHA256 {got[:12]}... against {expected[:12]}...)")
    nearest, e57_path = e57_cache.for_records([c["record"] for c in clicks], e57)
    pickers, items = {}, []
    worst, compared, status_diff = 0.0, 0, 0
    for c in clicks:
        rec = c["record"]
        cap = ray_baselines.capture_from_record(rec)
        item = dict(click=c["click"], id=rec.get("id"))
        if cap is None:
            item["error"] = "the camera of this click is not in the record"
            items.append(item)
            continue
        origin = tuple(((cap.get("frame") or {}).get("origin")) or (0.0, 0.0, 0.0))
        if origin not in pickers:
            pickers[origin] = NuovoPicker(local_table(ply, origin), FIELDS)
        try:
            res = ray_baselines.compute(pickers[origin], cap)
        except ValueError as exc:            # camera check not passed
            item["error"] = str(exc)
            items.append(item)
            continue
        item["common"] = res["common"]
        T = (rec.get("settings") or {}).get("T")
        for key in ray_baselines.KEYS:
            q = res[key]
            if q.get("status") == "VALID" and nearest is not None:
                d, p, delta = nearest.query(q["xyz"])
                q["reference"] = dict(distance=d, reference=p, delta=delta, referenceSHA256=rec.get("referenceSHA256"),
                                      source="a_posteriori:" + Path(e57_path).name)
            live = (rec.get("results") or {}).get(key)
            if isinstance(live, dict) and live.get("status") not in (None, "NOT_RUN"):
                compared += 1
                if (live.get("status") == "VALID") != (q.get("status") == "VALID"):
                    status_diff += 1
                elif q.get("status") == "VALID":
                    diff = float(np.linalg.norm(np.asarray(q["xyz"]) - np.asarray(live["xyz"])))
                    worst = max(worst, diff)
                    q["recorded_difference"] = diff
            item[key] = q
        item["T"] = T
        items.append(item)
    out_dir = Path(out) if out else folder / OUT_DIR
    out_dir.mkdir(parents=True, exist_ok=True)
    summary = dict(schema="GSPickerRayBaselines", version=ray_baselines.VERSION, computed_local=datetime.datetime.now().isoformat(),
                   session=dict(id=meta.get("id"), name=meta.get("name") or folder.name, folder=str(folder),
                                clicks_sha256=hashlib.sha256(raw).hexdigest()),
                   ply=str(ply), ply_sha256=got, e57=str(e57_path) if e57_path else None, e57_points=len(nearest) if nearest else 0,
                   files_sha256={n: sha256_file(ROOT / n) for n in ("ray_baselines.py", "lrp_layers.py", "lrp_profile.py",
                                                                    "nuovo_picker/bridge.py", "nuovo_picker/native/kernels_picker.dll")},
                   clicks=len(clicks), compared_with_recorded=compared, recorded_worst_difference=worst if compared else None,
                   recorded_status_mismatches=status_diff)
    (out_dir / (BASENAME + ".json")).write_text(json.dumps(dict(summary=summary, clicks=items), indent=1, allow_nan=False, default=float), encoding="utf-8")
    with open(out_dir / (BASENAME + ".csv"), "w", newline="", encoding="utf-8") as fh:
        w = csv.writer(fh)
        w.writerow(["click", "id", "method", "status", "x", "y", "z", "depth", "e57_dist", "fragment_index", "fragments",
                    "transmittance_before", "transmittance_after", "contribution", "opacity_total", "reason"])
        for it in items:
            for key in ray_baselines.KEYS:
                q = it.get(key) or {}
                xyz = q.get("xyz") or [None] * 3
                w.writerow([it["click"], it["id"], key, q.get("status") or it.get("error"), *xyz, q.get("depth"),
                            (q.get("reference") or {}).get("distance"), q.get("fragment_index"), q.get("fragments"),
                            q.get("transmittance_before"), q.get("transmittance_after"), q.get("contribution"),
                            q.get("opacity_total"), q.get("reason")])
    lines = [f"# Median depth a posteriori: session {summary['session']['name']}", "",
             f"*`metodi_raggio_sessione.py` ({ray_baselines.VERSION}), {summary['computed_local'][:16]}. The files of the session "
             f"are only read (`clicks.jsonl` SHA256 {summary['session']['clicks_sha256'][:12]}…). E57: "
             f"{Path(e57_path).name + ' (' + str(len(nearest)) + ' points)' if nearest else 'not available'}.*", "",
             "| Click | Id | " + " | ".join(ray_baselines.NAMES[k] + ": E57" for k in ray_baselines.KEYS) + " | Notes |",
             "|---|---|" + "---|" * len(ray_baselines.KEYS) + "---|"]
    for it in items:
        cells = []
        for key in ray_baselines.KEYS:
            q = it.get(key) or {}
            d = (q.get("reference") or {}).get("distance")
            cells.append(("—" if d is None else f"{d:.4f}") if q.get("status") == "VALID" else ("no point" if q else "—"))
        note = it.get("error") or "; ".join(f"{ray_baselines.NAMES[k]}: {it[k]['reason']}" for k in ray_baselines.KEYS
                                            if isinstance(it.get(k), dict) and it[k].get("reason"))
        lines.append(f"| {it['click']} | {it['id']} | " + " | ".join(cells) + f" | {note} |")
    lines += ["", f"Clicks: {len(clicks)}. Comparison with the methods recorded live: {compared} results"
              + (f", largest difference {worst:.3g} units, different outcomes {status_diff}." if compared else " (session recorded without the method).")]
    (out_dir / (BASENAME + ".md")).write_text(eps("\n".join(lines) + "\n"), encoding="utf-8")
    if not quiet:
        print("\n".join(lines))
        print("Written in", out_dir)
    return dict(summary=summary, clicks=items, folder=str(out_dir))


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("session")
    ap.add_argument("--ply")
    ap.add_argument("--e57", help=".kd cache of the host (default: the one recorded in the clicks)")
    ap.add_argument("--out", help="output folder (default: <session>\\a_posteriori)")
    a = ap.parse_args()
    run(a.session, a.ply, a.e57, a.out)


if __name__ == "__main__":
    main()
