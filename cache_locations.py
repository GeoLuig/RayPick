"""Where the app reads and writes its caches. No cache and no temporary file on the system disk (C:), unless the app itself
is on that disk.

Types of cache (same names in the .NET host, source/HostPortable/UserPaths.cs):
  GaussianGeometryRC52  GS scene (spatial index, geometry, render.ply)     -> next to the PLY
  CentreIndex           Gaussian centers for GS Centers                    -> next to the PLY
  ReferenceCache        k-d index and display structure of the E57         -> next to the E57 (written by the host)

Writing, in this order:
  1. <file folder>\\_gspicker_cache\\<type>  if the folder is not an archive (cache_locations.json,
     readOnlyDataFolders), is not on the system disk, is writable and has the space (estimate + 2 GB of reserve);
  2. <app>\\cache\\<type>, with the same conditions;
  3. ONLY if the app itself is on the system disk and steps 1-2 found nothing outside that disk, the system disk is tried
     with the same conditions (not an archive, writable, space): file folder, then next to the app, then the app folder in
     the user profile (%LOCALAPPDATA%);
  4. otherwise none: error with the reason (space, permission).
  With the app on another disk the system disk is never used.
Reading, in this order: file folder, folder next to the app, app folder in %LOCALAPPDATA%, folder of the older versions in
%LOCALAPPDATA% (read only: old caches, nothing is written there).
A cache is recognised by the SHA-256 of the content, not by the path: if the data folder is copied with its
_gspicker_cache to another disk or PC, the cache stays valid.
"""
import json
import os
import shutil
import uuid
from pathlib import Path

ROOT = Path(__file__).resolve().parent
RESERVE = 2 << 30
DEFAULT_FOLDER = "_gspicker_cache"


def policy():
    try:
        return json.loads((ROOT / "cache_locations.json").read_text(encoding="utf-8-sig"))
    except (OSError, ValueError):
        return {}


def data_folder_name():
    return str(policy().get("dataCacheFolder") or DEFAULT_FOLDER)


def _norm(p):
    return os.path.normcase(os.path.abspath(str(p))).rstrip("\\/")


def system_drive():
    return (os.environ.get("SystemDrive") or "C:").rstrip("\\/").upper()


def on_system_drive(p):
    return os.path.splitdrive(os.path.abspath(str(p)))[0].upper() == system_drive()


def archive_folder(folder):
    """True if the folder is (or is inside) an archive folder declared read only."""
    d = _norm(folder)
    for r in policy().get("readOnlyDataFolders", []):
        r = _norm(r)
        if d == r or d.startswith(r + os.sep):
            return True
    return False


def app_cache(kind):
    return ROOT / "cache" / kind


def app_on_system_drive():
    """The app itself is on the system disk (for example a package copied to C:)."""
    return on_system_drive(ROOT)


def user_cache(kind):
    """Fallback on the system disk, used only when the app is on the system disk."""
    base = os.environ.get("LOCALAPPDATA")
    return Path(base) / "RayPick" / "cache" / kind if base else None


def may_write(root):
    """True if a cache folder that was found can be written (or a record in it updated): never in an archive; on the system
    disk only when the app is on the system disk."""
    return not archive_folder(root) and (not on_system_drive(root) or app_on_system_drive())


def profile_cache(kind, profile=None):
    base = profile or os.environ.get("GS_R7_PROFILE") or (Path(os.environ["LOCALAPPDATA"]) / "RayPick" if os.environ.get("LOCALAPPDATA") else None)
    return Path(base) / kind if base else None


def data_cache(datafile, kind):
    return Path(datafile).resolve().parent / data_folder_name() / kind


def read_roots(datafile, kind, profile=None, explicit=None):
    """Folders to search for a cache, in order; the user profile (C:) is read only."""
    roots = []
    if datafile:
        roots.append(data_cache(datafile, kind))
    if explicit:
        roots.append(Path(explicit))
    roots.append(app_cache(kind))
    u = user_cache(kind)
    if u:
        roots.append(u)
    p = profile_cache(kind, profile)
    if p:
        roots.append(p)
    out, seen = [], set()
    for r in roots:
        k = _norm(r)
        if k not in seen:
            seen.add(k)
            out.append(Path(r))
    return out


def free_bytes(folder):
    p = Path(folder)
    while not p.exists() and p.parent != p:
        p = p.parent
    try:
        return shutil.disk_usage(p).free
    except OSError:
        return -1


def gb(n):
    return "?" if n < 0 else f"{n / 2**30:.1f} GB"


def _writable(folder):
    try:
        Path(folder).mkdir(parents=True, exist_ok=True)
        probe = Path(folder) / (".probe-" + uuid.uuid4().hex)
        probe.write_bytes(b"")
        probe.unlink()
        return True
    except OSError:
        return False


def where(root, datafile=None):
    """Short description (for the interface) of the place of a cache folder."""
    r = _norm(root)
    if datafile and r.startswith(_norm(Path(datafile).resolve().parent / data_folder_name())):
        return "next to the data"
    if r.startswith(_norm(ROOT / "cache")):
        return "next to the app"
    u = user_cache("x")
    if u and r.startswith(_norm(u.parent)):
        return "in the user cache folder (" + str(u.parent) + ")"
    p = profile_cache("x")
    if p and r.startswith(_norm(p.parent)):
        return "in the old profile cache (C:, read only)"
    return "in " + str(root)


def choose(datafile, kind, need, explicit=None):
    """(folder, reason) of the folder where a new cache of `need` bytes is written; (None, reason) if there is none.

    The reason says why the folder next to the data was not used, if that is the case. With the app on the system disk, if
    there is nothing outside that disk, the data folder, the folder next to the app and the app folder in %LOCALAPPDATA%
    are tried on the system disk."""
    notes = []
    cands = []
    system = []  # folders on the system disk, tried only when the app is on the system disk
    if datafile:
        d = data_cache(datafile, kind)
        folder = Path(datafile).resolve().parent
        if archive_folder(folder):
            notes.append("the data folder is a read-only archive (cache_locations.json)")
        elif on_system_drive(folder):
            notes.append("the data folder is on the system drive " + system_drive())
            system.append(d)
        else:
            cands.append(("data", d))
    if explicit:
        cands.append(("explicit", Path(explicit)))
    cands.append(("app", app_cache(kind)))

    def ok(c):
        free = free_bytes(c)
        if free < need + RESERVE:
            notes.append(f"not enough free space in {c} ({gb(free)} free, {gb(need)} needed plus {gb(RESERVE)} kept free)")
            return False
        if not _writable(c):
            notes.append(f"{c} is not writable (no permission)")
            return False
        return True

    for label, c in cands:
        if on_system_drive(c):
            notes.append(f"{c} is on the system drive {system_drive()}")
            system.append(c)
            continue
        if ok(c):
            return c, "; ".join(notes)
    if app_on_system_drive():
        u = user_cache(kind)
        if u:
            system.append(u)
        seen = set()
        for c in system:
            k = _norm(c)
            if k in seen or archive_folder(c):
                continue
            seen.add(k)
            if ok(c):
                return c, "; ".join(notes + ["the app is on the system drive " + system_drive() + ": cache written there"])
    return None, "; ".join(notes) or "no cache folder available"


def no_folder_message(what, note):
    """Readable message when no folder can receive the cache."""
    if app_on_system_drive():
        return ("No folder can hold the " + what + " (not enough free space or no permission to write): " + note +
                ". Free some disk space or move the app folder to a folder you can write to.")
    return ("No folder outside the system drive " + system_drive() + " can hold the " + what + ": " + note +
            ". Free some space next to the data or next to the app.")


def _app_or_user(sub):
    """<app>\\cache\\<sub> if it is writable; otherwise (app in a protected folder) the cache folder of the app in
    %LOCALAPPDATA%, with the same <sub>. With the app outside the system disk it is always the first one."""
    a = ROOT / "cache" / sub
    if _writable(a):
        return a
    u = user_cache(sub)
    return u if u else a


def temp_root():
    """Folder of the temporary files of the app (next to the app): never %TEMP% on the system disk."""
    return _app_or_user("tmp")


def browser_root():
    """Folder of the temporary Chrome profiles (R5-browser-*), next to the app."""
    return _app_or_user("browser")
