"""Default T of each scene.

The target threshold T (symbol ε in the interface) judges the results against the reference (classes and colors); the
methods do not use it to choose the point. A wrong T changes all the statistics, so every scene has its own default T,
set automatically when the scene is opened:

1. catalog scenes: field "T" of the scene in viewer/datasets.json;
2. other PLY files: scene_tolerances.json next to the app (never in the user profile), by SHA-256 of the PLY. Some scenes
   outside the catalog already have a T in the code (SEED); a T written by the user in the file takes priority;
3. a PLY never seen before: the viewer asks for T once and writes it here.

Before all this comes the TABLE OF T PER PROJECT, soglie_T.json next to the app (one PLY = one project; SHA-256 of the
PLY, then path; T in project units). The app reads it and never changes it (remember() writes only
scene_tolerances.json). NP1_SOGLIE_T can point to another file (for tests).

Command line use (python -B scene_tolerances.py <sha256>) to see the T of a scene.
"""
import json
import os
import sys
from pathlib import Path

ROOT = Path(__file__).resolve().parent
FILE = ROOT / "scene_tolerances.json"
CATALOG = ROOT / "viewer" / "datasets.json"
PROJECT_FILE = ROOT / "soglie_T.json"   # table of T per project (read only)

# SHA-256 of the PLY files, taken from recorded sessions (session.json, scene.id)
# or computed on the files.
SEED = {}
SEED_NOTE = ""


def _valid(T):
    try:
        T = float(T)
    except (TypeError, ValueError):
        return None
    return T if T > 0 and T == T and T != float("inf") else None


def _load():
    if not FILE.exists():
        return {}
    try:
        data = json.loads(FILE.read_text(encoding="utf-8"))
    except (OSError, ValueError):
        return {}
    return data.get("scenes") or {}


def _save(scenes):
    data = dict(schema="GSPickerSceneTolerances", version=1,
                note="Default target deviation ε per scene (key T; PLY SHA-256). Written by RayPick. "
                     "Catalog scenes take T from viewer/datasets.json.", scenes=scenes)
    tmp = FILE.with_suffix(".json.tmp")
    tmp.write_text(json.dumps(data, indent=1, ensure_ascii=False), encoding="utf-8")
    os.replace(tmp, FILE)


def catalog_T(index):
    """Catalog T for scene index of datasets.json (None if missing)."""
    try:
        scenes = json.loads(CATALOG.read_text(encoding="utf-8-sig"))["scenes"]
        entry = scenes[int(index)]
    except (OSError, ValueError, KeyError, IndexError, TypeError):
        return None, None
    return _valid(entry.get("T")), entry.get("name")


def catalog_index(path):
    """Index of the catalog scene with this PLY path (for recorded sessions, which store the path)."""
    if not path:
        return None
    try:
        scenes = json.loads(CATALOG.read_text(encoding="utf-8-sig"))["scenes"]
    except (OSError, ValueError, KeyError):
        return None
    want = os.path.normcase(os.path.abspath(str(path)))
    for i, e in enumerate(scenes):
        p = Path(e.get("path") or "")
        if not p.is_absolute():
            p = CATALOG.parent / p
        if os.path.normcase(os.path.abspath(str(p))) == want:
            return i
    return None


def _project_file():
    return Path(os.environ.get("NP1_SOGLIE_T") or PROJECT_FILE)


def project_table():
    """Projects of the T table (empty list if the file is missing or cannot be read)."""
    f = _project_file()
    try:
        data = json.loads(f.read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return []
    return [p for p in data.get("projects") or [] if _valid(p.get("T"))]


def _norm(path):
    return os.path.normcase(os.path.abspath(str(path))) if path else None


def project_lookup(sha256=None, path=None):
    """T of the project from the table (SHA-256 of the PLY, then path of the PLY); None if missing."""
    key = str(sha256 or "").lower()
    want = _norm(path)
    table = project_table()
    hit = next((p for p in table if key and str(p.get("sha256") or "").lower() == key), None)
    how = "sha256"
    if hit is None and want:
        hit = next((p for p in table if p.get("ply") and _norm(p["ply"]) == want), None)
        how = "path"
    if hit is None:
        return None
    return dict(T=_valid(hit["T"]), source="project table", name=hit.get("project"), project=hit.get("project"),
                n=hit.get("n"), matched_by=how, file=str(_project_file()), T_viewer_recorded=hit.get("T_viewer_recorded"))


def lookup(sha256=None, catalog=None, path=None):
    """Default T of a scene: first from the table of T per project, then from the catalog (index, or PLY path),
    then from scene_tolerances.json, then from the starting values."""
    pt = project_lookup(sha256, path)
    if pt:
        return pt
    if (catalog is None or catalog == "") and path:
        catalog = catalog_index(path)
    if catalog is not None and catalog != "":
        T, name = catalog_T(catalog)
        if T:
            return dict(T=T, source="catalog", name=name, file=str(CATALOG))
    key = str(sha256 or "").lower()
    if key:
        e = _load().get(key)
        if e and _valid(e.get("T")):
            return dict(T=_valid(e["T"]), source="remembered", name=e.get("name"), file=str(FILE), set_utc=e.get("set_utc"))
        if key in SEED:
            name, T = SEED[key]
            return dict(T=T, source="preset", name=name, file=str(FILE), note=SEED_NOTE)
    return dict(T=None, source=None)


def remember(sha256, name, T):
    """Writes the T of a PLY outside the catalog (asked once when it is opened)."""
    import datetime
    key = str(sha256 or "").lower()
    if len(key) != 64 or any(c not in "0123456789abcdef" for c in key):
        raise ValueError("Unknown scene fingerprint")
    T = _valid(T)
    if not T:
        raise ValueError("Enter a positive tolerance")
    scenes = _load()
    scenes[key] = dict(name=str(name or ""), T=T, set_utc=datetime.datetime.now(datetime.timezone.utc).isoformat())
    _save(scenes)
    return dict(T=T, source="remembered", name=name, file=str(FILE))


if __name__ == "__main__":
    print(json.dumps(lookup(sys.argv[1] if len(sys.argv) > 1 else None, sys.argv[2] if len(sys.argv) > 2 else None), indent=1))
