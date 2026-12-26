"""Replay and statistics of a session recorded with RayPick.

  runtime\\python\\python.exe -B replay_sessione.py <session folder> [--ply path.ply]

For each click it computes the LRP again from the record (matrices P, V, M, pixel, ray, origin) and from the original
PLY, and compares it with the recorded result: they must be equal (same code, same data). SSV, GC and AT depend on the
GPU and on the interaction: their results are reported as recorded (they cannot be computed again offline).
It writes replay.json and the session statistics (statistiche_sessione.py, the same as the viewer at Stop) in the
session folder.
"""
import argparse
import json
import sys
from collections import defaultdict
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
from nuovo_picker.bridge import NuovoPicker, VERSION, FILES  # noqa: E402
from nuovo_picker.picker import gs_picker  # noqa: E402
import session_rows  # noqa: E402

FIELDS = ['x', 'y', 'z', 'opacity', 'scale_0', 'scale_1', 'scale_2', 'rot_0', 'rot_1', 'rot_2', 'rot_3']


def local_table(ply_path, origin):
    ply = gs_picker.read_ply(str(ply_path))
    table = np.empty((len(ply), len(FIELDS)))
    for k, name in enumerate(FIELDS):
        table[:, k] = ply[name]
    table[:, :3] -= np.asarray(origin, float)
    return table


def main():
    # with redirected output (not a console), printing the statistics (≤, Δ) fails in cp1252 and the message would say
    # that the statistics were not written even if the files were written
    try:
        sys.stdout.reconfigure(encoding="utf-8", errors="replace")
    except (AttributeError, ValueError):
        pass
    ap = argparse.ArgumentParser()
    ap.add_argument("session")
    ap.add_argument("--ply")
    a = ap.parse_args()
    folder = Path(a.session)
    meta = json.loads((folder / "session.json").read_text(encoding="utf-8"))
    clicks = session_rows.clicks([json.loads(l) for l in (folder / "clicks.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()])
    ply = a.ply or (meta.get("scene") or {}).get("path")
    if not ply:
        sys.exit("The path of the PLY is not recorded: use --ply")
    # the PLY must be the one of the session (SHA-256 recorded as the scene id)
    expected = (meta.get("scene") or {}).get("id") or next((c["record"].get("dataset") for c in clicks), None)
    if expected:
        import hashlib
        h = hashlib.sha256()
        with open(ply, "rb") as fh:
            for block in iter(lambda: fh.read(1 << 22), b""):
                h.update(block)
        if h.hexdigest() != expected:
            sys.exit(f"The PLY {ply} is not the one of the session (SHA256 {h.hexdigest()[:12]}… against {expected[:12]}…)")
    pickers = {}
    out, worst, mismatched = [], 0.0, 0
    stats = defaultdict(lambda: dict(n=0, valid=0, ms=[], e57=[]))
    for c in clicks:
        rec = c["record"]
        for name, q in (rec.get("results") or {}).items():
            if not isinstance(q, dict) or q.get("status") == "NOT_RUN":
                continue
            s = stats[name]
            s["n"] += 1
            s["valid"] += q.get("status") == "VALID"
            if isinstance(q.get("durationMs"), (int, float)):
                s["ms"].append(q["durationMs"])
            d = (q.get("reference") or {}).get("distance")
            if isinstance(d, (int, float)):
                s["e57"].append(d)
        cap = rec.get("nuovoCapture")
        mine = (rec.get("results") or {}).get("Nuovo picker") or {}
        if not cap or mine.get("status") in (None, "NOT_RUN", "PENDING"):
            continue
        origin = tuple((cap.get("frame") or {}).get("origin") or (0, 0, 0))
        if origin not in pickers:
            t = local_table(ply, origin)
            pickers[origin] = NuovoPicker(t, FIELDS)
        try:
            res = pickers[origin].pick(cap, T=(rec.get("settings") or {}).get("T"))
        except ValueError as exc:  # e.g. camera check not passed
            res = dict(status="ERROR", error=str(exc))
        live_ok, replay_ok = mine.get("status") == "VALID", res.get("status") == "OK"
        row = dict(click=c["click"], id=rec.get("id"), live_status=mine.get("status"), replay_status=res.get("status"))
        if live_ok and replay_ok:
            C = np.asarray(cap["record"]["C"], float)
            r = np.asarray(cap["record"]["r"], float)
            r /= np.linalg.norm(r)
            xyz = (C + res["depth"] * r + np.asarray(origin)).tolist()
            # with the second surface chosen by the user, the record has the coordinates of the second: the first is compared
            recorded = (mine.get("first") or {}).get("xyz") or mine["xyz"]
            diff = float(np.linalg.norm(np.asarray(xyz) - np.asarray(recorded)))
            worst = max(worst, diff)
            row.update(recorded_xyz=recorded, replay_xyz=xyz, difference=diff, support=res.get("support"),
                       alternative_ratio=res.get("alternative_ratio"))
        elif live_ok != replay_ok:
            mismatched += 1  # valid live but not in the replay, or vice versa
        out.append(row)
    report = dict(session=meta["id"], ply=ply, picker=VERSION, files_sha256=FILES, replayed=len(out),
                  worst_difference=worst, status_mismatches=mismatched, clicks=out)
    (folder / "replay.json").write_text(json.dumps(report, indent=1), encoding="utf-8")
    # the session statistics are those of statistiche_sessione.py (the same that the viewer writes at Stop):
    # one module only, so the numbers cannot differ. It does not overwrite files written by others: if there is already a
    # statistiche.md of another origin (the table of older versions of this script), it writes statistiche_sessione.*
    line = (f"LRP replay: {len(out)} clicks recomputed, largest difference {worst:.3g} (units of the PLY), "
            f"different outcomes between live and replay: {mismatched}.")
    try:
        import statistiche_sessione
        # as at Stop: closest point only, with the T of the project table
        # (nearest point only)
        st = statistiche_sessione.write(folder, at_stop=True)
        print(Path(st["files"][".md"]).read_text(encoding="utf-8"))
        print("Statistics:", st["files"][".md"])
    except Exception as exc:  # noqa: BLE001
        print("Statistics not written:", exc)
    print(line)


if __name__ == "__main__":
    main()
