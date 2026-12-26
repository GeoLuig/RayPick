"""Automatic statistics of a session recorded with RayPick.

  runtime\\python\\python.exe -B statistiche_sessione.py <session folder> [--no-a-posteriori] [--e57 cache.kd]
      [--altra-T 0.02]

Written by the viewer at Stop (session service) and on request for any session, also an old one (Session statistics... in
the app, or from the command line). It reads session.json and clicks.jsonl (never modified) and writes statistiche.md
(readable), statistiche.json and statistiche.csv in the session folder.
It never overwrites a file that it did not write: if there is already a statistiche.md from another source (for example the
table of an old version of replay_sessione.py), it writes statistiche_sessione.md/.json/.csv.

One criterion for the point cloud: the nearest point of the reference cloud (as in the Inspector).
- T (target threshold, ε in the interface): the one in the table of the thresholds per project (soglie_T.json, read by
  scene_tolerances.project_lookup); the T recorded in the session only if the project is not in the table ("T not in
  project table"); with --altra-T, the chosen one.
- For each method, on all the valid clicks: distance from the nearest point (median, 90th percentile, maximum); four classes
  d <= T, T < d <= 2.5 T, 2.5 T < d <= 5 T, d > 5 T (comparison on d / T, the same as the viewer); FAILED counted apart;
  signed offset along the ray = (depth of the point of the method along the ray) - (depth of the projection on the same
  ray of the nearest reference point) = (point - reference) . r / |r|, negative = in front (toward the camera); median time.
Also: paired comparison, nearest method click by click, same clicks, warning and layers of the LRP, experimental fields.
"""
import argparse
import csv
import datetime
import hashlib
import io
import json
import math
import sys
import time
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
import session_rows  # noqa: E402  (results that arrived after the click)
import method_names  # noqa: E402  (abbreviations)
from epsilon_text import eps  # ε in the readable texts (.md)

VERSION = "statistiche-sessione-8"  # method abbreviations, mesh criterion (M0), added methods
# nearest point only, T from the project table, four classes, signed offset
MARK = "<!-- RayPick statistiche_sessione.py -->"
ORDER = ["Nuovo picker", "S", "SE", "MedianDepth", "Centres", "AT", "MaxContribution"]
SHORT = NAMES = method_names.short()   # abbreviations (one table only: method_names.py)
FULL = method_names.full()
# four separate classes on d / T, colors of the app (the same as viewer/app/np1-ui.mjs)
CLASSES = [("c1", 1.0, "≤ T", "within T", "green"), ("c2", 2.5, "T–2.5 T", "T–2.5T", "yellow"),
           ("c3", 5.0, "2.5 T–5 T", "2.5T–5T", "red"), ("c4", math.inf, "> 5 T", "beyond 5T", "violet")]
FAILED_COLOR = "grey"
# fixed sentence at the top of the statistics
CRITERION_EN = ("Nearest-neighbor distance to the reference point cloud (as in the app). It does not check that the "
                "reference point lies on the surface seen in the pixel; it favors methods whose point lies near some surface "
                "(e.g., GS Centers) and is stricter when the reference is sparse.")
CRITERION = CRITERION_EN
# second criterion: the reference mesh
MESH_EN = ("Distance to the reference mesh: distance between the picked point and M0, the first face of the mesh met by the "
           "clicked ray. The surface met depends on the mesh being right there: a hole or a false face changes the result.")
MESH_SIGNED_EN = ("Signed offset along the ray = (picked point - M0) . r / |r|; negative = in front of the mesh (toward the "
                  "camera), positive = behind.")
CRITERIA = {"e57": dict(short="E57", what="nearest E57 point"), "mesh": dict(short="mesh", what="mesh, M0")}


def mesh_distance(rec, q):
    """Distance and signed offset of a point from M0 (record field mesh). None without a mesh or if the ray misses it."""
    X = ((rec.get("mesh") or {}).get("M0") or {}).get("xyz")
    P, r = q.get("xyz"), rec.get("r")
    if not all(isinstance(a, list) and len(a) == 3 for a in (X, P, r)):
        return None
    v = np.asarray(P, float) - np.asarray(X, float)
    r = np.asarray(r, float)
    return float(np.linalg.norm(v)), float(v @ r / np.linalg.norm(r))


def active_mode(meta):
    """Reference chosen at recording: e57, mesh, both, none. Old sessions (field missing): e57."""
    m = meta.get("reference_mode")
    return m if m in ("e57", "mesh", "both", "none") else "e57"


SIGNED_EN = ("Signed offset along the ray = depth of the method point along the camera ray minus depth of the projection on "
             "the same ray of the nearest reference point; negative = in front (toward the camera), positive = behind.")
# texts of older versions, recognized in the CSV files already written (targets)
CRITERION_EN_OLD = ("Criterion: distance to the nearest E57 point (optimistic: it does not tell whether the point is on the "
                    "right layer")
CRITERION_EN_6 = ("Criterion: nearest-neighbor distance to the reference point cloud (optimistic: it does not tell whether "
                  "the point is on the correct layer")
PLANES_REMOVED = ("distances to planes fitted on the reference are not computed by the app")
SKIP_STATUS = (None, "NOT_RUN", "PENDING")


def classify(d, T):
    """Class 1-4 of a distance, on the ratio d / T like the viewer (np1-ui.mjs tClass)."""
    if d is None or not T:
        return None
    x = d / T
    return 1 if x <= 1.0 else 2 if x <= 2.5 else 3 if x <= 5.0 else 4


def signed_offset(delta, r):
    """Signed offset along the ray: (point - reference) . r / |r|; negative = in front."""
    if not (isinstance(delta, list) and len(delta) == 3 and isinstance(r, list) and len(r) == 3):
        return None
    rr = np.asarray(r, float)
    n = float(np.linalg.norm(rr))
    if not n:
        return None
    return float(np.dot(np.asarray(delta, float), rr / n))


def sign_test(a, b):
    n = a + b
    if not n:
        return None
    k = min(a, b)
    return min(1.0, 2 * sum(math.comb(n, i) for i in range(k + 1)) / 2 ** n)


def _rows(folder):
    raw = (Path(folder) / "clicks.jsonl").read_bytes()
    return [json.loads(l) for l in raw.decode("utf-8").splitlines() if l.strip()], hashlib.sha256(raw).hexdigest()


def _a_posteriori(folder, sha):
    p = Path(folder) / "a_posteriori" / "metodi_raggio.json"
    if not p.exists():
        return None, None
    try:
        d = json.loads(p.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return None, "a_posteriori/metodi_raggio.json unreadable"
    if (d.get("summary") or {}).get("session", {}).get("clicks_sha256") != sha:
        return None, "a_posteriori/metodi_raggio.json refers to another version of clicks.jsonl: not used"
    return {c["click"]: c for c in d.get("clicks") or []}, None


def _layers(rec):
    p = ((rec.get("results") or {}).get("Nuovo picker")) or {}
    hs = ((p.get("layers") or {}).get("hypotheses")) or []
    d = (p.get("first") or {}).get("diagnostics") or p.get("diagnostics") or {}
    out = []
    for k, h in enumerate(hs):
        xyz = h.get("xyz")
        if k == 0:
            xyz = (p.get("first") or {}).get("xyz") or p.get("xyz")
        elif k == 1 and h.get("source") == "v1.1" and isinstance(d.get("alternative_project_xyz"), list):
            xyz = d["alternative_project_xyz"]
        if isinstance(xyz, list) and len(xyz) == 3:
            out.append(xyz)
    return out


def _quant(v):
    if not v:
        return dict(n=0, median=None, p10=None, p90=None)
    a = np.asarray(v, float)
    return dict(n=len(v), median=float(np.median(a)), p10=float(np.percentile(a, 10)), p90=float(np.percentile(a, 90)))


def experimental(clicks, T_of):
    """Experimental fields of the LRP, recorded silently in every click and never shown in the app, summarized here.
    T_of(rec) = the T used to judge the click."""
    sp, sz, ratio, verdicts = [], [], [], {}
    for r in clicks:
        rec = r["record"]
        p = (rec.get("results") or {}).get("Nuovo picker")
        if not isinstance(p, dict) or p.get("status") != "VALID":
            continue
        T = T_of(rec)
        dg = (p.get("first") or {}).get("diagnostics") or p.get("diagnostics") or {}
        if dg.get("spread") is not None and T:
            sp.append(float(dg["spread"]) / float(T))
        e = p.get("experimental") or {}
        if e.get("size_px") is not None:
            sz.append(float(e["size_px"]))
        la = e.get("lrp_at")
        if not la:
            v = "not_recorded"
        elif la.get("distance") is not None and T:
            v = "agree" if la["distance"] <= float(T) else "disagree"
            ratio.append(la["distance"] / float(T))
        else:
            v = la.get("verdict") or "not_recorded"
        verdicts[v] = verdicts.get(v, 0) + 1
    with_verdict = verdicts.get("agree", 0) + verdicts.get("disagree", 0)
    return dict(version="experimental-1", lrp_valid=sum(verdicts.values()),
                spread_over_T=dict(_quant(sp), gt_1=sum(1 for x in sp if x > 1)),
                size_px=_quant(sz), lrp_at=dict(verdicts=verdicts, with_verdict=with_verdict, distance_over_T=_quant(ratio)))


def project_T(meta):
    """T of the project from the table soglie_T.json (hash, then path of the PLY)."""
    try:
        import scene_tolerances
        sc = meta.get("scene") or {}
        return scene_tolerances.project_lookup(sc.get("id"), sc.get("path"))
    except Exception:  # noqa: BLE001
        return None


def scene_default(meta):
    """Default T of the scene recorded in session.json or, for older sessions without it, the current one
    (project table, catalog, hash)."""
    if meta.get("T_scene_default"):
        return dict(T=float(meta["T_scene_default"]), source=meta.get("T_scene_default_source") or "recorded", recorded=True)
    try:
        import scene_tolerances
        sc = meta.get("scene") or {}
        d = scene_tolerances.lookup(sc.get("id"), None, sc.get("path"))
    except Exception:  # noqa: BLE001
        return None
    if not d.get("T"):
        return None
    return dict(T=float(d["T"]), source=d.get("source"), recorded=False)


def _same(a, b):
    return abs(float(a) - float(b)) <= 1e-12 * max(1.0, abs(float(b)))


def t_rule(meta, T_recorded, T_override):
    """Which T these statistics use, and the line to write at the top."""
    pt = project_T(meta)
    rec = ", ".join(f"{t:g}" for t in T_recorded) or "—"
    if T_override:
        used, source = float(T_override), "chosen"
        line = f"T used: {used:g} (chosen with Recompute with T)"
        if pt:
            line += f"; project table: {pt['T']:g}"
        line += f"; T recorded in session: {rec}"
        if not pt:
            line += "; T not in project table"
    elif pt:
        used, source = float(pt["T"]), "project table"
        line = f"T used: {used:g} (project table)"
        if not (len(T_recorded) == 1 and _same(T_recorded[0], used)):
            line += f"; T recorded in session: {rec}"
    else:
        used, source = None, "session"
        line = f"T used: {rec} (recorded in session); T not in project table"
    return dict(used=used, source=source, line=line, project=pt, recorded=T_recorded)


def compute(folder, posteriori=True, e57=None, laser=False, laser_T=None, T_override=None, at_stop=False, progress=None, criterion=None,
            override=None):
    """Statistics of a session. criterion = "e57" (nearest point) or "mesh" (M0); default: the active reference of the session.
    override = {(click, key): (distance, signed offset)} from the recalculation with another reference
    (recompute_reference.py). laser and laser_T are accepted for compatibility and ignored (the reference planes are no
    longer computed): this is written in laser_note. at_stop is kept only as information."""
    t0 = time.perf_counter()
    timing = {}
    folder = Path(folder)
    meta = json.loads((folder / "session.json").read_text(encoding="utf-8"))
    mode = active_mode(meta)
    criterion = criterion or ("mesh" if mode == "mesh" else "e57")
    on_mesh = criterion == "mesh"
    rows, sha = _rows(folder)
    clicks = session_rows.clicks(rows)  # with the late results
    post, post_note = _a_posteriori(folder, sha) if posteriori else (None, None)
    T_recorded = sorted({(r["record"].get("settings") or {}).get("T") for r in clicks if (r["record"].get("settings") or {}).get("T")})
    rule = t_rule(meta, T_recorded, T_override)

    def T_of(rec):
        return rule["used"] if rule["used"] else (rec.get("settings") or {}).get("T")
    Ts = [rule["used"]] if rule["used"] else T_recorded
    keys = [k for k in ORDER if any(isinstance((r["record"].get("results") or {}).get(k), dict) for r in clicks)]
    if post:
        keys += [k for k in ("MedianDepth", "MaxContribution") if k not in keys]
    extra = sorted({k for r in clicks for k, v in (r["record"].get("results") or {}).items()
                    if isinstance(v, dict) and k not in ORDER and k != "GS" and v.get("status") not in SKIP_STATUS})
    keys += extra
    timing["read_s"] = time.perf_counter() - t0
    # results per click and per method (also from the later calculation)
    per_click = []
    used_post = {k: 0 for k in keys}
    for r in clicks:
        rec = r["record"]
        T = T_of(rec)
        item = dict(click=r["click"], id=rec.get("id"), T=T, methods={})
        for k in keys:
            q = (rec.get("results") or {}).get(k)
            src = "recorded"
            if (not isinstance(q, dict) or q.get("status") in SKIP_STATUS) and post and k in ("MedianDepth", "MaxContribution"):
                q = (post.get(r["click"]) or {}).get(k)
                src = "a_posteriori"
            if not isinstance(q, dict) or q.get("status") in SKIP_STATUS:
                continue
            if src == "a_posteriori":
                used_post[k] += 1
            ref = (q.get("reference") or {}) if q.get("status") == "VALID" else {}
            d = ref.get("distance")
            d = d if isinstance(d, (int, float)) else None
            sg_ = None
            if on_mesh or override is not None or mode == "none":
                d = None
                if q.get("status") == "VALID" and mode + criterion != "nonee57":
                    x = override.get((r["click"], k)) if override is not None else mesh_distance(rec, q)
                    if x:
                        d, sg_ = x
            item["methods"][k] = dict(status=q.get("status"), e57=d,
                                      signed=(sg_ if sg_ is not None else signed_offset(ref.get("delta"), rec.get("r"))) if d is not None else None,
                                      ms=q.get("durationMs") if isinstance(q.get("durationMs"), (int, float)) else None,
                                      source=src, reason=q.get("reason") or q.get("error"),
                                      **(dict(failure=q["failure"]) if q.get("failure") else {}))
        per_click.append(item)
    # distance missing for a valid point (view changed after the measurement): it is computed again
    # from the saved point and the KD cache of the reference (same calculation; also the signed offset, from the delta)
    t1 = time.perf_counter()
    recomputed = {k: 0 for k in keys}
    e57_note = None
    missing = [(it, k) for it in per_click for k, e in it["methods"].items() if e["status"] == "VALID" and e["e57"] is None]
    near_cache = None
    has_reference = bool((meta.get("reference") or {}).get("name") or (meta.get("reference") or {}).get("path"))
    if missing and not on_mesh and override is None and mode != "none" and (has_reference or e57 or any(e["e57"] is not None for it in per_click for e in it["methods"].values())):
        try:
            import e57_cache
            near_cache, _ = e57_cache.for_records([r["record"] for r in clicks], e57)
        except Exception as exc:  # noqa: BLE001
            e57_note = f"missing distances not recomputed: {exc}"
        if near_cache is None and e57_note is None:
            e57_note = "missing distances not recomputed: KD cache of the reference not found"
        if near_cache is not None:
            byclick = {r["click"]: r for r in clicks}
            for it, k in missing:
                q = (byclick[it["click"]]["record"].get("results") or {}).get(k)
                if it["methods"][k]["source"] == "a_posteriori":
                    q = (post.get(it["click"]) or {}).get(k)
                xyz = (q or {}).get("xyz")
                if isinstance(xyz, list) and len(xyz) == 3:
                    dd, _, delta = near_cache.query(xyz)
                    it["methods"][k]["e57"] = dd
                    it["methods"][k]["signed"] = signed_offset(delta, byclick[it["click"]]["record"].get("r"))
                    it["methods"][k]["e57_source"] = "ricalcolata"
                    recomputed[k] += 1
    timing["recompute_missing_s"] = time.perf_counter() - t1
    # class of every point (the same function for statistics and checks; the viewer uses d / T in the same way)
    for it in per_click:
        for e in it["methods"].values():
            e["class"] = classify(e["e57"], it["T"]) if e["status"] == "VALID" else None
    methods = {}
    for k in keys:
        items = [(it["methods"][k], it["T"]) for it in per_click if k in it["methods"]]
        if not items:
            continue
        valid = [(e, T) for e, T in items if e["status"] == "VALID"]
        dist = [(e["e57"], T) for e, T in valid if e["e57"] is not None and T]
        v = np.array([d for d, _ in dist], float)
        vt = np.array([d / T for d, T in dist], float)
        sg = [(e["signed"], T) for e, T in valid if e["e57"] is not None and T and e["signed"] is not None]
        ms = [e["ms"] for e, _ in valid if e["ms"]]
        # a program error (or an interrupted click) is not a "no point" of the method: counted apart
        broken = sum(1 for e, _ in items if e.get("failure") in ("program", "interrupted"))
        m = dict(key=k, name=NAMES.get(k, k), clicks=len(items), valid=len(valid), failed=len(items) - len(valid) - broken, **(dict(program_errors=broken) if broken else {}),
                 with_e57=len(dist), valid_without_distance=len(valid) - len(dist), e57_recomputed=recomputed.get(k, 0),
                 a_posteriori=used_post.get(k, 0), median_ms=float(np.median(ms)) if ms else None)
        if len(v):
            m.update(median=float(np.median(v)), p90=float(np.quantile(v, .9)), max=float(np.max(v)),
                     median_T=float(np.median(vt)), p90_T=float(np.quantile(vt, .9)), max_T=float(np.max(vt)))
            cls = {}
            for name, _, _, _, color in CLASSES:
                n = sum(1 for e, T in valid if e["e57"] is not None and T and e["class"] == int(name[1]))
                cls[name] = dict(n=n, pct=100.0 * n / len(vt), color=color)
            m["classes"] = cls
            m["le_2.5T"] = dict(n=cls["c1"]["n"] + cls["c2"]["n"], pct=100.0 * (cls["c1"]["n"] + cls["c2"]["n"]) / len(vt))
        if sg:
            s = np.array([x for x, _ in sg], float)
            st = np.array([x / T for x, T in sg], float)
            m["signed"] = dict(n=len(s), median=float(np.median(s)), median_T=float(np.median(st)),
                               front=int((s < 0).sum()), behind=int((s > 0).sum()), zero=int((s == 0).sum()))
        methods[k] = m
    # paired comparison: for every pair of methods, on the clicks where both have the distance
    paired = []
    ks = [k for k in keys if k in methods]
    for i in range(len(ks)):
        for j in range(i + 1, len(ks)):
            a, b = ks[i], ks[j]
            both = [(it["methods"][a]["e57"], it["methods"][b]["e57"]) for it in per_click
                    if a in it["methods"] and b in it["methods"] and it["methods"][a]["e57"] is not None and it["methods"][b]["e57"] is not None]
            if not both:
                continue
            da = np.array([x for x, _ in both])
            db = np.array([y for _, y in both])
            wa, wb = int((da < db).sum()), int((db < da).sum())
            paired.append(dict(a=a, b=b, clicks=len(both), a_closer=wa, b_closer=wb, ties=len(both) - wa - wb,
                               median_difference=float(np.median(da - db)), sign_test_p=sign_test(wa, wb)))
    best = {k: 0 for k in ks}
    best_n = 0
    for it in per_click:
        cand = [(it["methods"][k]["e57"], k) for k in ks if k in it["methods"] and it["methods"][k]["e57"] is not None]
        if len(cand) >= 2:
            best_n += 1
            dmin = min(c[0] for c in cand)
            for d, k in cand:
                if d == dmin:
                    best[k] += 1
    # same clicks for all the methods (those with the distance for each one)
    same_keys = [k for k in ks if k != "MaxContribution"]
    common = [it for it in per_click if same_keys and all(k in it["methods"] and it["methods"][k]["e57"] is not None for k in same_keys)]
    same = dict(clicks=len(common), methods={k: dict(median=float(np.median([it["methods"][k]["e57"] for it in common])) if common else None,
                                                     le_T=sum(1 for it in common if it["methods"][k]["class"] == 1))
                                             for k in same_keys})
    # LRP: warning, layers, automatic layer against the reference
    t2 = time.perf_counter()
    lrp = None
    if "Nuovo picker" in methods:
        warn = multi = 0
        auto, auto_multi, better, better_inT, layer_err = 0, 0, 0, 0, None
        nearest = None
        need = []
        for r in clicks:
            rec = r["record"]
            p = (rec.get("results") or {}).get("Nuovo picker") or {}
            if p.get("status") != "VALID":
                continue
            dg = (p.get("first") or {}).get("diagnostics") or p.get("diagnostics") or {}
            warn += bool(dg.get("warning"))
            L = _layers(rec)
            multi += len(L) >= 2
            a = rec.get("acquisition") or {}
            if a.get("autoLayer") or a.get("blind"):
                auto += 1
                if len(L) >= 2:
                    auto_multi += 1
                    need.append((r, p, L))
        if need and (on_mesh or override is not None or mode == "none"):
            need = []
            layer_err = "computed only against the reference point cloud recorded in the session"
        if need:
            try:
                import e57_cache
                nearest = near_cache or e57_cache.for_records([r["record"] for r, _, _ in need], e57)[0]
            except Exception as exc:  # noqa: BLE001
                layer_err = str(exc)
            if nearest is None and layer_err is None:
                layer_err = "reference points not available (the KD cache recorded in the clicks is missing)"
        detail = []
        if nearest is not None:
            for r, p, L in need:
                T = T_of(r["record"])
                ds = [nearest.query(x)[0] for x in L]   # layer 1 included: same calculation for all the layers
                rec1 = (p.get("reference") or {}).get("distance") if not p.get("choice") else None
                k = int(np.argmin(ds))
                if k != 0 and ds[k] < ds[0]:
                    better += 1
                    better_inT += bool(T and ds[k] <= T < ds[0])
                detail.append(dict(click=r["click"], id=r["record"].get("id"), layers=len(L), e57=ds, closest=k,
                                   layer1_recorded_e57=rec1, layer1_check=(abs(ds[0] - rec1) if rec1 is not None else None)))
        lrp = dict(valid=methods["Nuovo picker"]["valid"], warning=warn, two_or_more_layers=multi, automatic_layer_clicks=auto,
                   automatic_with_two_or_more=auto_multi, other_layer_closer_to_e57=better if nearest is not None else None,
                   other_layer_within_T_only=better_inT if nearest is not None else None, layers_error=layer_err, detail=detail)
    timing["lrp_layers_s"] = time.perf_counter() - t2
    exp = experimental(clicks, T_of) if "Nuovo picker" in methods else None
    modes = {}
    for r in clicks:
        a = r["record"].get("acquisition") or {}
        acq = "blind" if a.get("blind") else "automatic layer" if a.get("autoLayer") else "normal"
        modes[acq] = modes.get(acq, 0) + 1
    sdef = scene_default(meta)
    any_distance = any(m.get("with_e57") for m in methods.values())
    no_reference_note = None
    if not any_distance:
        # without a reference, only statistics of agreement between methods would be possible;
        # this version does not compute them
        no_reference_note = ("no distance to the mesh in this session: the four classes and the signed offset are not available"
                             if on_mesh else
                             "no distance to a reference point cloud in this session: the four classes and the signed offset "
                             "are not available")
    timing["total_s"] = time.perf_counter() - t0
    return dict(schema="GSPickerStatistics", version=VERSION, computed_local=datetime.datetime.now().isoformat(timespec="seconds"),
                criterion=MESH_EN if on_mesh else CRITERION, criterion_en=MESH_EN if on_mesh else CRITERION_EN,
                signed_offset_en=MESH_SIGNED_EN if on_mesh else SIGNED_EN, criterion_key=criterion, reference_mode=mode,
                classes=[dict(key=n, upper_T=(None if math.isinf(hi) else hi), label=lab, label_en=en, color=c)
                         for n, hi, lab, en, c in CLASSES], failed_color=FAILED_COLOR,
                session=dict(id=meta.get("id"), name=meta.get("name") or folder.name, folder=str(folder), clicks_sha256=sha,
                             scene=(meta.get("scene") or {}).get("name"), scene_id=(meta.get("scene") or {}).get("id"),
                             reference=((meta.get("mesh") or {}) if on_mesh else (meta.get("reference") or {})).get("name"), started_local=meta.get("started_local")),
                clicks=len(clicks), modes=modes, T=Ts, units="project units",
                T_used=rule["used"], T_source=rule["source"], T_line=rule["line"],
                T_project=(dict(T=rule["project"]["T"], project=rule["project"].get("project"), n=rule["project"].get("n"),
                                matched_by=rule["project"].get("matched_by"), file=rule["project"].get("file"))
                           if rule["project"] else None),
                T_recorded=T_recorded, T_override=float(T_override) if T_override else None, T_scene_default=sdef,
                T_differs=bool(T_recorded and any(not _same(t, Ts[0]) for t in T_recorded)) if Ts else False,
                a_posteriori_note=post_note, e57_note=e57_note, no_reference_note=no_reference_note,
                laser_note=(PLANES_REMOVED + ": the 'laser' option is ignored") if laser else None,
                same_clicks=same, methods=[methods[k] for k in ks], paired=paired, closest=dict(clicks=best_n, by_method=best),
                lrp=lrp, experimental=exp, timing=timing, at_stop=bool(at_stop), per_click=per_click)


def _f(x, n=4):
    return "—" if x is None else f"{x:.{n}f}"


def markdown(s):
    T = s["T"]
    Tn = ", ".join(f"{t:g}" for t in T) if T else "—"
    title = f"# Statistics of session {s['session']['name']}" + (" — distance to the mesh (M0)" if s.get("criterion_key") == "mesh" else "")
    if s.get("T_override"):
        title += f" — recomputed with T = {s['T_override']:g}"
    L = [MARK, title, "", f"**{s['T_line']}** (project units).", "", f"> {s['criterion_en']}", ""]
    if s.get("T_override"):
        L += ["T chosen afterwards (*Recompute with T*): only the statistics change, not the clicks and the files of the session.", ""]
    elif s.get("T_source") == "project table" and s.get("T_differs"):
        L += [f"The T recorded in the session differs from the one in the project table (`soglie_T.json`, "
              f"{(s.get('T_project') or {}).get('project') or ''}): classes, percentages and colors use the T of the table.", ""]
    if s.get("T_source") == "session" and len(T) > 1:
        L += ["**Note: the clicks of this session have different values of T and the project is not in the table; every click is "
              "judged with its own T.**", ""]
    L += [f"Scene {s['session']['scene'] or '—'} · reference {s['session']['reference'] or '—'} · {s['clicks']} clicks ("
          + ", ".join(f"{v} {k}" for k, v in s["modes"].items()) + f") · T = {Tn} (project units) · "
          f"computed on {s['computed_local'].replace('T', ' ')} by `statistiche_sessione.py` ({s['version']}) in "
          f"{s['timing']['total_s']:.1f} s. The files of the session are only read.", ""]
    for key in ("a_posteriori_note", "e57_note", "no_reference_note", "laser_note"):
        if s.get(key):
            L += [f"Note: {s[key]}.", ""]
    L += ["## By method", "",
          "Abbreviations: " + "; ".join(f"{NAMES.get(m['key'], m['key'])} = {FULL.get(m['key'], m['key'])}" for m in s["methods"]) + ".", "",
          "All valid clicks of each method with a distance to the reference (" + ("M0 of the mesh" if s.get("criterion_key") == "mesh" else "nearest point of the cloud") + "; column \"with "
          "distance\": every method has its own number of clicks; to compare methods use the tables on the same clicks). "
          "FAILED (no point, grey) is counted apart. Separate classes with the colors of the app: "
          "**green** ≤ T, **yellow** T–2.5 T, **red** 2.5 T–5 T, **violet** > 5 T. Distances in project units, in "
          "brackets in T. In brackets next to the clicks with distance: how many were recomputed from the saved point and the KD "
          "cache of the reference.", "",
          "| Method | clicks | valid | FAILED (grey) | with distance (recomputed) | median | 90th perc. | maximum | green ≤ T | yellow T–2.5 T | red 2.5 T–5 T | violet > 5 T | ≤ 2.5 T (cumulative) | median time (ms) |",
          "|---|---|---|---|---|---|---|---|---|---|---|---|---|---|"]
    for m in s["methods"]:
        name = m["name"] + (f" (a posteriori: {m['a_posteriori']} clicks)" if m.get("a_posteriori") else "")
        if "median" in m:
            c = m["classes"]
            cells = [f"{_f(m['median'])} ({m['median_T']:.2f} T)", f"{_f(m['p90'])} ({m['p90_T']:.2f} T)",
                     f"{_f(m['max'])} ({m['max_T']:.2f} T)"] + \
                    [f"{c[k]['n']} ({c[k]['pct']:.1f}%)" for k in ("c1", "c2", "c3", "c4")] + \
                    [f"{m['le_2.5T']['n']} ({m['le_2.5T']['pct']:.1f}%)"]
        else:
            cells = ["—"] * 8
        L.append(f"| {name} | {m['clicks']} | {m['valid']} | {m['failed']} | {m.get('with_e57', '—')} ({m.get('e57_recomputed', 0)}) | "
                 + " | ".join(cells) + f" | {_f(m['median_ms'], 0)} |")
    if any(m.get("program_errors") for m in s["methods"]):
        L += ["", "Clicks without a result because of a program error or an interrupted click (not counted as FAILED of the method): "
              + ", ".join(f"{m['name']} {m['program_errors']}" for m in s["methods"] if m.get("program_errors")) + "."]
    L += ["", "## Signed offset along the ray", "", f"*{s['signed_offset_en']}* It does not change the class.", "",
          "| Method | clicks with offset | median | median (in T) | in front (< 0) | behind (> 0) | zero |", "|---|---|---|---|---|---|---|"]
    for m in s["methods"]:
        g = m.get("signed")
        if g:
            L.append(f"| {m['name']} | {g['n']} | {g['median']:+.4f} | {g['median_T']:+.2f} T | {g['front']} | {g['behind']} | {g['zero']} |")
        else:
            L.append(f"| {m['name']} | 0 | — | — | — | — | — |")
    L.append("")
    sc = s.get("same_clicks") or {}
    if sc.get("methods") and sc.get("clicks"):
        L += [f"## Same clicks for all methods ({sc['clicks']} clicks with a distance for every method)", "",
              "| Method | median | ≤ T |", "|---|---|---|"]
        for k, v in sc["methods"].items():
            L.append(f"| {SHORT.get(k, k)} | {_f(v['median'])} | {v['le_T']} |")
        L.append("")
    if s["paired"]:
        L += ["## Paired comparison (same clicks)", "",
              "For each pair of methods, on the clicks where both have a distance: how many times the first is closer to the "
              "reference and how many times the second; median difference (first − second); sign test (ties excluded).", "",
              "| First | Second | clicks | first closer | second closer | ties | median difference | p |",
              "|---|---|---|---|---|---|---|---|"]
        for p in s["paired"]:
            pv = "—" if p["sign_test_p"] is None else f"{p['sign_test_p']:.3f}"
            L.append(f"| {SHORT.get(p['a'], p['a'])} | {SHORT.get(p['b'], p['b'])} | {p['clicks']} | {p['a_closer']} | "
                     f"{p['b_closer']} | {p['ties']} | {p['median_difference']:+.4f} | {pv} |")
        cl = s["closest"]
        L += ["", f"Method closest to the reference, click by click ({cl['clicks']} clicks with at least two methods; with a tie all "
              "of them count): " + ", ".join(f"{SHORT.get(k, k)} {v}" for k, v in cl["by_method"].items()) + ".", ""]
    if s["lrp"]:
        g = s["lrp"]
        L += ["## Light-Return Picker: warning and layers", "",
              f"- Valid clicks of LRP: {g['valid']}; with the ambiguity warning: {g['warning']}; with two or more recorded layers: "
              f"{g['two_or_more_layers']}.",
              f"- Clicks taken with the automatic layer (or in blind mode): {g['automatic_layer_clicks']}, of which with two or more "
              f"layers: {g['automatic_with_two_or_more']}."]
        if g["other_layer_closer_to_e57"] is not None:
            L.append(f"- Of these, with a layer other than the first closer to the reference: **{g['other_layer_closer_to_e57']}** "
                     f"(within T only with that other layer: {g['other_layer_within_T_only']}). Same criterion: the nearest "
                     f"point does not tell which layer is right along the ray ({s['timing']['lrp_layers_s']:.1f} s).")
        elif g["automatic_with_two_or_more"]:
            L.append(f"- Distances of the other layers not computed: {g['layers_error']}.")
        L.append("")
    ex = s.get("experimental")
    if ex and ex.get("lrp_valid"):
        # experimental fields, only in the files (not in the panel of the app)
        def q(d, n=2):
            return "—" if not d.get("n") else f"{d['median']:.{n}f} (10th–90th perc. {d['p10']:.{n}f}–{d['p90']:.{n}f}, {d['n']} clicks)"
        v = ex["lrp_at"]["verdicts"]
        names = dict(agree="agreement (≤ T)", disagree="disagreement (> T)", at_failed="AutoTriangulate failed",
                     at_not_run="AutoTriangulate off", lrp_failed="LRP without a point", not_recorded="field not recorded")
        L += ["## Experimental fields of LRP (not shown in the app)", "",
              f"On {ex['lrp_valid']} clicks with a valid LRP point. Signals under study: they are not quality criteria and do "
              "not change any point.", "",
              f"- **spread / T** of the chosen layer: median {q(ex['spread_over_T'])}; clicks with spread > T: "
              f"{ex['spread_over_T']['gt_1']}.",
              f"- **Size in pixels of the Gaussians of the chosen layer** (`size_px`): median "
              f"{q(ex['size_px'])}.",
              "- **LRP–AutoTriangulate agreement** (3D distance between the two points; verdict made again with the T of these statistics): "
              + ", ".join(f"{names.get(k, k)} {n}" for k, n in sorted(v.items()))
              + f"; distance / T median {q(ex['lrp_at']['distance_over_T'])}.", ""]
    tm = s["timing"]
    L += [f"Times: reading {tm['read_s']:.1f} s, recomputed distances {tm['recompute_missing_s']:.1f} s, layers of LRP "
          f"{tm['lrp_layers_s']:.1f} s, total {tm['total_s']:.1f} s.", ""]
    return "\n".join(L) + "\n"


def csv_text(s):
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["# " + s["criterion_en"]])
    w.writerow(["# " + s["T_line"]])
    w.writerow(["method", "key", "clicks", "valid", "failed", "with_distance", "distance_recomputed", "a_posteriori",
                "median", "p90", "max", "median_T", "p90_T", "max_T",
                "n_within_T", "pct_within_T", "n_T_2.5T", "pct_T_2.5T", "n_2.5T_5T", "pct_2.5T_5T", "n_beyond_5T", "pct_beyond_5T",
                "n_le_2.5T", "pct_le_2.5T", "signed_n", "signed_median", "signed_median_T", "signed_front", "signed_behind",
                "signed_zero", "median_ms", "T_used", "T_source"])
    for m in s["methods"]:
        c = m.get("classes") or {}
        row = [m["name"], m["key"], m["clicks"], m["valid"], m["failed"], m["with_e57"], m["e57_recomputed"], m["a_posteriori"]]
        row += [m.get(k) for k in ("median", "p90", "max", "median_T", "p90_T", "max_T")]
        for k in ("c1", "c2", "c3", "c4"):
            row += [(c.get(k) or {}).get("n"), (c.get(k) or {}).get("pct")]
        row += [(m.get("le_2.5T") or {}).get("n"), (m.get("le_2.5T") or {}).get("pct")]
        g = m.get("signed") or {}
        row += [g.get("n"), g.get("median"), g.get("median_T"), g.get("front"), g.get("behind"), g.get("zero")]
        row += [m.get("median_ms"), s.get("T_used") if s.get("T_used") else ";".join(f"{t:g}" for t in s["T"]), s.get("T_source")]
        w.writerow(row)
    return buf.getvalue()


def targets(folder, T_override=None, suffix=""):
    """Names of the files to write: statistiche.* if missing or written by this module, otherwise statistiche_sessione.*
    With another T: statistiche_T<value>.*, new files next to those with the recorded T."""
    folder = Path(folder)

    def ours(p):
        if not p.exists():
            return True
        try:
            head = p.read_text(encoding="utf-8")[:4096]
        except (OSError, UnicodeDecodeError):
            return False
        # the csv module writes the first line of the CSV (a sentence with commas) between quotes
        first = head[1:] if head.startswith('"') else head
        return "statistiche_sessione.py -->" in head or '"GSPickerStatistics"' in head or any(first.startswith("# " + c) for c in (CRITERION_EN, CRITERION_EN_6, CRITERION_EN_OLD, MESH_EN))
    base = "statistiche" + suffix
    if T_override:
        base = f"statistiche{suffix}_T{float(T_override):g}"
        if not all(ours(folder / (base + ext)) for ext in (".md", ".json", ".csv")):
            raise ValueError("statistics files of another origin already in the session folder: nothing written")
        return {ext: folder / (base + ext) for ext in (".md", ".json", ".csv")}
    if not all(ours(folder / (base + ext)) for ext in (".md", ".json", ".csv")):
        base = "statistiche_sessione" + suffix
        if not all(ours(folder / (base + ext)) for ext in (".md", ".json", ".csv")):
            raise ValueError("statistics files of another origin already in the session folder: nothing written")
    return {ext: folder / (base + ext) for ext in (".md", ".json", ".csv")}


def agreement(a, b):
    """Cloud and mesh on the same clicks, per method: within ε with both, with only one, with neither.
    Where they disagree, the mesh may have a defect."""
    out = {}
    mb = {it["click"]: it for it in b["per_click"]}
    for it in a["per_click"]:
        for k, e in it["methods"].items():
            f = ((mb.get(it["click"]) or {}).get("methods") or {}).get(k) or {}
            if e.get("class") is None or f.get("class") is None:
                continue
            g = out.setdefault(k, dict(clicks=0, both=0, only_e57=0, only_mesh=0, neither=0))
            x, y = e["class"] == 1, f["class"] == 1
            g["clicks"] += 1
            g["both" if x and y else "only_e57" if x else "only_mesh" if y else "neither"] += 1
    return out


def _agreement_md(g):
    L = ["## Cloud and mesh: agreement within ε", "", "Valid clicks with both distances. Where the two criteria do not agree "
         "the mesh may have a defect at that point: have a look.", "",
         "| Method | clicks | within ε with both | only with the cloud | only with the mesh | with neither |", "|---|---|---|---|---|---|"]
    for k, v in g.items():
        L.append(f"| {NAMES.get(k, k)} | {v['clicks']} | {v['both']} | {v['only_e57']} | {v['only_mesh']} | {v['neither']} |")
    return "\n".join(L) + "\n"


def _write_one(s, paths, extra_md=""):
    paths[".md"].write_text(eps(markdown(s) + extra_md), encoding="utf-8")
    paths[".json"].write_text(json.dumps(s, indent=1, allow_nan=False, default=float), encoding="utf-8")
    paths[".csv"].write_text(csv_text(s), encoding="utf-8")
    s["files"] = {k: str(v) for k, v in paths.items()}


def write(folder, posteriori=True, e57=None, laser=False, laser_T=None, T_override=None, at_stop=False, progress=None):
    """Write statistiche.md/.json/.csv with the active reference of the session (E57 or mesh).
    With both: statistiche.* on the cloud and statistiche_mesh.* on the mesh, with the table of agreement.
    laser and laser_T: ignored."""
    s = compute(folder, posteriori, e57, laser, laser_T, T_override, at_stop, progress)
    if s["reference_mode"] == "both":
        m = compute(folder, posteriori, e57, T_override=T_override, at_stop=at_stop, criterion="mesh")
        g = agreement(s, m)
        s["agreement"] = m["agreement"] = g
        extra = _agreement_md(g)
        _write_one(m, targets(folder, T_override, "_mesh"), extra)
        _write_one(s, targets(folder, T_override), extra)
        s["second"] = {k: v for k, v in m.items() if k != "per_click"}
    else:
        _write_one(s, targets(folder, T_override))
    return s


def summary_for_viewer(s):
    """The part shown by the panel of the viewer (without the detail per click)."""
    return {k: v for k, v in s.items() if k != "per_click"}


def main():
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except (AttributeError, ValueError):
        pass
    ap = argparse.ArgumentParser(description=__doc__.split("\n")[0])
    ap.add_argument("session")
    ap.add_argument("--no-a-posteriori", action="store_true")
    ap.add_argument("--e57")
    ap.add_argument("--other-T", "--altra-T", type=float, dest="T_override",
                    help="statistics with this T instead of the one in the project table (files statistiche_T<value>.*)")
    a = ap.parse_args()
    s = write(a.session, not a.no_a_posteriori, a.e57, T_override=a.T_override)
    print(Path(s["files"][".md"]).read_text(encoding="utf-8"))
    print("Written:", ", ".join(s["files"].values()))


if __name__ == "__main__":
    main()
