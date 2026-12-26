"""Read the rows of clicks.jsonl with the results that arrived after the click.

AutoTriangulate does not stop the click: it works in a queue with the camera recorded at the click, and its result
arrives when the "clic" row is already written. Rows already written are never rewritten: the late result is
a separate event row

    {"kind": "evento", "record": {"event": "risultato_tardivo", "click_of": <number of the click row>, "id": "<click id>",
                                  "method": "AT", "result": {...}, "experimental": {...}, "arrived_ms": ..., ...}}

All code that reads the clicks (statistics, laser comparison, table clicks.csv, Replay, layer review, other scripts)
must use clicks(rows): it returns the click rows (copies) with the late results already in their place, in the usual
format (record['results'][method]). One rule for all; no dependency beyond the standard library
(it can also be imported by external scripts).
"""
import copy
import json
from pathlib import Path

LATE_EVENT = "risultato_tardivo"
VERSION = "session-rows-1"


def is_click(row):
    return row.get("kind", "clic") == "clic"


def is_late(row):
    rec = row.get("record") or {}
    return row.get("kind") == "evento" and rec.get("event") == LATE_EVENT


def clicks(rows):
    """Click rows with the late results applied (copies: the rows read stay as they are).

    A late result is applied to the click row with the same number (click_of) and the same record id; if there is more
    than one for the same method, the last one written is used. The updated record has late_results = {method: number of
    the event row} to show where the value comes from."""
    out, by = [], {}
    for row in rows:
        if is_click(row):
            c = copy.deepcopy(row)
            out.append(c)
            by[(row.get("click"), (row.get("record") or {}).get("id"))] = c
    for i, row in enumerate(rows):
        if not is_late(row):
            continue
        ev = row["record"]
        c = by.get((ev.get("click_of"), ev.get("id")))
        if c is None:
            continue
        rec = c["record"]
        method = ev.get("method")
        if method and isinstance(ev.get("result"), dict):
            rec.setdefault("results", {})[method] = ev["result"]
        # experimental LRP fields that depend on the late result (LRP-AutoTriangulate agreement)
        exp = ev.get("experimental")
        lrp = (rec.get("results") or {}).get("Nuovo picker")
        if isinstance(exp, dict) and isinstance(lrp, dict):
            lrp.setdefault("experimental", {}).update(exp)
        if isinstance(ev.get("timeline"), dict):
            rec.setdefault("timeline", {}).update(ev["timeline"])
        rec.setdefault("late_results", {})[method] = i + 1
    return out


def read(folder):
    """Rows of <folder>/clicks.jsonl (all) and clicks with the late results applied."""
    rows = [json.loads(l) for l in (Path(folder) / "clicks.jsonl").read_text(encoding="utf-8").splitlines() if l.strip()]
    return rows, clicks(rows)
