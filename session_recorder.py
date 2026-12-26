"""Recording of the click sessions.

Each session is a folder <root>/<date>/<time>_<id>/ with:
  session.json   metadata (versions, code hashes, scene, reference, start/end)
  clicks.jsonl   one click per line, written at once (a sudden exit does not lose the clicks already made)
  clicks.csv     flat table for statistics, rewritten when the session is closed
For each click the recorder saves the matrices P, V, M, the pixel (fraction and framebuffer pixel), the ray, the origin
of the local system and the results of all methods; the server adds the position, view direction, up vector and field of
view of the camera in the source system (PLY), computed from the matrices.
"""
import csv
import datetime
import hashlib
import io
import json
import math
import os
import threading
import uuid
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
VERSION = "RayPick"  # value of the `app` field (old sessions can have another name; they are read in the same way)
APP_VERSION = "1.0"


def _sha(path):
    try:
        return hashlib.sha256(Path(path).read_bytes()).hexdigest()
    except OSError:
        return None


def code_hashes():
    names = ["launch.py", "precision_service.py", "session_recorder.py", "lrp_layers.py", "nuovo_picker/bridge.py",
             # Median depth / Max-contribution (ray_baselines, lrp_profile for the camera), statistics
             "ray_baselines.py", "lrp_profile.py", "statistiche_sessione.py", "e57_cache.py",
             # default T of each scene; table of the T values per project (read only)
             "scene_tolerances.py", "soglie_T.json",
             # reads the clicks with the results that arrived after the click
             "session_rows.py",
             # reference mesh, added methods, abbreviations
             "mesh_reference.py", "mesh_service.py", "recompute_reference.py", "method_names.py", "picking_methods/__init__.py",
             "picking_methods/methods.json",
             "nuovo_picker/picker/gs_picker.py", "nuovo_picker/native/kernels_picker.dll",
             # also the .NET host and the style sheets of the interface
             "viewer/SplatWorksLab.dll", "viewer/SplatWorks.ReferenceIndex.dll", "viewer/datasets.json"]
    app = ROOT / "viewer" / "app"
    out = {n: _sha(ROOT / n) for n in names}
    for p in sorted(list(app.glob("*.mjs")) + list(app.glob("*.css")) + [app / "index.html"]):
        if p.name == "index.html":
            continue  # the CSP of index.html contains the port of the service, rewritten at every start
        out["viewer/app/" + p.name] = _sha(p)
    return out


def camera_pose(rec):
    """Position, view direction, up vector and field of view from the matrices of the click (source system)."""
    cam = rec.get("camera") or {}
    try:
        P, V, M = (np.asarray(cam[k], float).reshape(4, 4).T for k in ("projection", "view", "model"))
    except (KeyError, ValueError):
        return None
    MV = V @ M
    A = MV[:3, :3]
    s = float(np.cbrt(abs(np.linalg.det(A))))
    R = A / s                                  # local -> eye (OpenGL: x right, y up, looks at -z)
    t = MV[:3, 3] / s
    centre_local = -R.T @ t
    origin = np.asarray((rec.get("frame") or {}).get("origin") or [0, 0, 0], float)
    forward = -R[2]
    up = R[1]
    right = R[0]
    w = cam.get("deviceWidth")
    h = cam.get("deviceHeight")
    fov_y = 2 * math.degrees(math.atan(1 / P[1, 1])) if P[1, 1] else None
    fov_x = 2 * math.degrees(math.atan(1 / P[0, 0])) if P[0, 0] else None
    return dict(position_source=(centre_local + origin).tolist(), position_local=centre_local.tolist(),
                forward=forward.tolist(), up=up.tolist(), right=right.tolist(), fov_y_deg=fov_y, fov_x_deg=fov_x,
                focal_px=dict(fx=P[0, 0] * w / 2 if w else None, fy=P[1, 1] * h / 2 if h else None),
                framebuffer=[w, h], model_scale=s)


FLAT = ["click", "id", "created", "dataset_name", "dataset_sha256", "T", "u", "v", "px", "py",
        "cam_x", "cam_y", "cam_z", "dir_x", "dir_y", "dir_z", "up_x", "up_y", "up_z", "fov_y_deg",
        "ray_x", "ray_y", "ray_z", "inspector", "fixed_x", "fixed_y", "fixed_z"]



def _explorer_front(folder, wait_s=5.0):
    """Bring to the front the File Explorer window open on `folder` (title "<name>" or "<name> - ...",
    class CabinetWClass). Windows only; every error is ignored (the folder is open anyway)."""
    try:
        import ctypes
        import time
        from ctypes import wintypes
        u, k = ctypes.windll.user32, ctypes.windll.kernel32
        name = Path(folder).name
        proto = ctypes.WINFUNCTYPE(wintypes.BOOL, wintypes.HWND, wintypes.LPARAM)
        end = time.time() + wait_s
        while time.time() < end:
            found = []

            def cb(h, _):
                if not u.IsWindowVisible(h):
                    return True
                cls = ctypes.create_unicode_buffer(64)
                u.GetClassNameW(h, cls, 64)
                if cls.value != "CabinetWClass":
                    return True
                buf = ctypes.create_unicode_buffer(512)
                u.GetWindowTextW(h, buf, 512)
                if buf.value == name or buf.value.startswith(name + " - "):
                    found.append(h)
                    return False
                return True
            u.EnumWindows(proto(cb), 0)
            if found:
                h = found[0]
                fg = u.GetForegroundWindow()
                other = u.GetWindowThreadProcessId(fg, None) if fg else 0
                me = k.GetCurrentThreadId()
                attached = bool(other and other != me and u.AttachThreadInput(me, other, True))
                try:
                    u.ShowWindow(h, 9)  # SW_RESTORE
                    u.BringWindowToTop(h)
                    u.SetForegroundWindow(h)
                finally:
                    if attached:
                        u.AttachThreadInput(me, other, False)
                return True
            time.sleep(0.15)
    except Exception:
        return False
    return False


class Sessions:
    def __init__(self, root=None, resolve=None, state_file=None):
        self.root = Path(root or os.environ.get("NP1_SESSION_ROOT", ROOT / "sessioni"))
        self.lock = threading.Lock()
        self.active = {}
        # sessions closed in this run (id -> result of the Stop). A second Stop, or a row that arrives after the closing,
        # gets the result already saved and not the error "Unknown or closed recording session"
        self.closed = {}
        self.resolve = resolve
        # last folder chosen by the user, in the app profile
        self.state_file = Path(state_file) if state_file else None
        # open sessions are also written to disk. If the service crashes and the app restarts it
        # (RAYPICK_RESUME, set by launch.py), the recording continues with the same number, from the rows already written
        self.open_file = self.state_file.with_name("recording_open.json") if self.state_file else None
        self._resume(os.environ.get("RAYPICK_RESUME") == "1")

    def _keep(self):
        """State of the sessions opened and closed in this run of the app (under self.lock). Never an error for the click."""
        if not self.open_file:
            return
        try:
            data = dict(active={k: dict(folder=str(s["folder"]), base=str(s["base"]), name=s["name"], created=s.get("created", True), meta=s["meta"])
                                for k, s in self.active.items()}, closed=self.closed)
            tmp = self.open_file.with_suffix(".tmp")
            tmp.write_text(json.dumps(data, default=str), encoding="utf-8")
            tmp.replace(self.open_file)
        except (OSError, ValueError, TypeError) as exc:
            print("recording state not written: " + str(exc), flush=True)

    def _resume(self, again):
        if not self.open_file or not self.open_file.exists():
            return
        try:
            data = json.loads(self.open_file.read_text(encoding="utf-8")) if again else {}
            for sid, s in (data.get("active") or {}).items():
                folder, n, lost = Path(s["folder"]), 0, 0
                if s["created"]:
                    path = folder / "clicks.jsonl"
                    raw = path.read_bytes() if path.exists() else b""
                    if raw and not raw.endswith(b"\n"):   # row cut by the crash: it is removed, the page sends it again
                        path.write_bytes(raw[:raw.rfind(b"\n") + 1])
                        raw = path.read_bytes()
                    n = sum(1 for l in raw.splitlines() if l.strip() and json.loads(l).get("kind", "clic") == "clic")
                    d = folder / "clicks_discarded.jsonl"
                    lost = sum(1 for l in d.read_text(encoding="utf-8").splitlines() if l.strip()) if d.exists() else 0
                self.active[sid] = dict(folder=folder, base=Path(s["base"]), name=s["name"], created=s["created"], meta=s["meta"], n=n)
                if lost:
                    self.active[sid]["discarded"] = lost
                print("recording resumed: " + str(folder) + " · " + str(n) + " clicks", flush=True)
            self.closed.update(data.get("closed") or {})
            if not again:
                self.open_file.unlink()
        except (OSError, ValueError, KeyError, TypeError) as exc:
            print("ERROR · recording not resumed: " + str(exc), flush=True)

    def defaults(self):
        """Folders for the Record window: the last one chosen by the user, the one proposed the first time, the one of the
        program (automatic tests)."""
        last = None
        if self.state_file and self.state_file.exists():
            try:
                last = json.loads(self.state_file.read_text(encoding="utf-8")).get("last_folder")
            except (OSError, ValueError):
                last = None
        # if the last folder no longer exists (disk removed, folder moved), the default folder is proposed,
        # not a folder that the dialog cannot open
        if last and not Path(last).is_dir():
            last = None
        # the first time, the folder of the manual sessions of the project is proposed (next to the app)
        manual = ROOT.resolve() / "recordings"
        return dict(last_folder=last, default_folder=str(manual), program_folder=str(self.root))

    @staticmethod
    def safe_name(name):
        """Valid folder name on Windows: no reserved characters, no dots or spaces at the end."""
        import re
        name = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "_", str(name or "")).strip().rstrip(". ")
        return name[:120] or "session"

    def start(self, q):
        now = datetime.datetime.now()
        sid = now.strftime("%H%M%S") + "_" + uuid.uuid4().hex[:8]
        target_list = q.get("target_list") or None
        if target_list and q.get("folder") and any(part.lower() == "manual_measurements" for part in Path(q["folder"]).parts):
            # the Replay from a target list never writes among the manual sessions
            raise ValueError("Replay from target list: choose an output folder outside Manual_measurements")
        if q.get("folder"):
            # session of the user in the chosen folder, with the chosen name; if it exists, suffix _2, _3, ...
            base = Path(q["folder"])
            if not base.is_absolute():
                raise ValueError("Choose a full folder path for the session")
            base.mkdir(parents=True, exist_ok=True)
            name = self.safe_name(q.get("name") or sid)
            folder, n = base / name, 2
            while folder.exists():
                folder, n = base / f"{name}_{n}", n + 1
            # the folder is created when the first row is written, not at the start: a recording
            # stopped without clicks leaves no empty folders
            location = "user"
            if self.state_file and not target_list:  # the tool does not change the last folder of the user
                try:
                    self.state_file.write_text(json.dumps(dict(last_folder=str(base))), encoding="utf-8")
                except OSError:
                    pass
        else:
            # automatic tests (scripts): folder of the program
            folder = self.root / now.date().isoformat() / sid
            location = "program"
        scene = q.get("scene") or None
        if scene and self.resolve:
            try:
                scene["path"] = str(self.resolve(scene["id"]))  # original PLY, for the offline replay
            except Exception as exc:  # the recording also works without a path
                scene["path_error"] = str(exc)
        q["scene"] = scene
        meta = dict(schema="GSPickerSession", version=1, app=VERSION, app_version=APP_VERSION, id=sid, folder=str(folder),
                    started_local=now.isoformat(), started_utc=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                    name=(folder.name if location == "user" else q.get("name") or ""), note=q.get("note") or "",
                    location=location, scene=q.get("scene"), reference=q.get("reference"),
                    # loaded mesh and active reference chosen in the Record window (e57, mesh, both, none)
                    mesh=q.get("mesh"), reference_mode=q.get("reference_mode") or ("e57" if q.get("reference") else "none"),
                    client=q.get("client"), code_sha256=code_hashes(), clicks=0, stopped_utc=None,
                    # options and active methods at the start of the session (each click also records its own)
                    options=q.get("options"), methods=q.get("methods"))
        if target_list:
            # session written by the tool "Replay from target list" (input file, hash, targets)
            meta.update(target_list=target_list, statistics_at_stop=bool(q.get("statistics_at_stop")))
        # T used at the start, default T of the scene and choice confirmed in the Record window
        tol = q.get("tolerance") or {}
        if tol:
            meta.update(T=tol.get("T"), T_scene_default=tol.get("scene_default"), T_scene_default_source=tol.get("source"),
                        T_choice=tol.get("choice"))
            # T of the project table and T used, both when they are different
            if tol.get("source") == "project table" and tol.get("scene_default") is not None:
                meta["T_table"] = tol.get("scene_default")
        with self.lock:
            self.active[sid] = dict(folder=folder, meta=meta, n=0, created=False, base=folder.parent, name=folder.name)
            self._keep()
        return dict(session=sid, folder=str(folder), folder_created_at_first_click=True)

    def _materialize(self, s):
        """Create the session folder and session.json when the first row is written (under self.lock). If a folder with the
        same name has appeared in the meantime, the next free suffix is used (_2, _3, ...)."""
        if s.get("created", True):
            return
        folder, n = s["folder"], 2
        while folder.exists():
            folder, n = s["base"] / f"{s['name']}_{n}", n + 1
        folder.mkdir(parents=True)
        s["folder"] = folder
        s["meta"]["folder"] = str(folder)
        if s["meta"].get("location") == "user":
            s["meta"]["name"] = folder.name
        (folder / "session.json").write_text(json.dumps(s["meta"], indent=2), encoding="utf-8")
        s["created"] = True
        self._keep()

    def _after_stop(self, sid, q, kind):
        """Row that arrived after the Stop (click finished late, late result): it is not lost and gives no error. It goes to
        <session>/clicks_after_stop.jsonl (the closing statistics and clicks.csv do not count it: this is said here)."""
        closed = self.closed.get(sid)
        if closed is None:
            raise ValueError("Unknown recording session (not started in this run of the app)")
        if not closed.get("folder"):
            return dict(saved=False, after_stop=True, clicks=0, reason="the session was closed without clicks")
        row = dict(kind=kind, after_stop=True, received_utc=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                   record=q.get("record") or q.get("item") or {})
        with open(Path(closed["folder"]) / "clicks_after_stop.jsonl", "a", encoding="utf-8") as fh:
            fh.write(json.dumps(row, allow_nan=False, default=float) + "\n")
        return dict(saved=True, after_stop=True, clicks=closed.get("clicks", 0), folder=closed["folder"])

    def append(self, q):
        sid = q["session"]
        with self.lock:
            s = self.active.get(sid)
            if s is None:
                return self._after_stop(sid, q, "evento" if (q.get("record") or {}).get("event") else "clic")
            rec = q["record"]
            kind = "evento" if rec.get("event") else "clic"
            self._materialize(s)
            if q.get("retry"):
                # row sent again after a restart: if the last written row is the same, it is not written twice
                path = s["folder"] / "clicks.jsonl"
                last = [l for l in path.read_text(encoding="utf-8").splitlines() if l.strip()][-1:] if path.exists() else []
                if last and json.loads(last[0]).get("record") == json.loads(json.dumps(rec, default=float)):
                    return dict(saved=True, clicks=s["n"], folder=str(s["folder"]), already_written=True)
            if kind == "clic":
                s["n"] += 1
            row = dict(click=s["n"], kind=kind, received_utc=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                       pose=camera_pose(rec), record=rec)
            with open(s["folder"] / "clicks.jsonl", "a", encoding="utf-8") as fh:
                fh.write(json.dumps(row, allow_nan=False, default=float) + "\n")
                fh.flush()
                os.fsync(fh.fileno())
            return dict(saved=True, clicks=s["n"], folder=str(s["folder"]))

    def discard(self, q):
        """Click rejected at once (view still moving), not a measurement: row in clicks_discarded.jsonl."""
        sid = q["session"]
        with self.lock:
            s = self.active.get(sid)
            if s is None:
                return self._after_stop(sid, q, "scartato")
            self._materialize(s)
            s["discarded"] = s.get("discarded", 0) + 1
            row = dict(discarded=s["discarded"], after_click=s["n"],
                       received_utc=datetime.datetime.now(datetime.timezone.utc).isoformat(), item=q.get("item") or {})
            with open(s["folder"] / "clicks_discarded.jsonl", "a", encoding="utf-8") as fh:
                fh.write(json.dumps(row, allow_nan=False, default=float) + "\n")
            return dict(saved=True, discarded=s["discarded"])

    def stop(self, q):
        sid = q["session"]
        with self.lock:
            s = self.active.pop(sid, None)
            if s is None:
                closed = self.closed.get(sid)
                if closed is None:
                    raise ValueError("Unknown recording session (not started in this run of the app)")
                # second Stop (for example while the statistics are computed): the result of the first one
                return dict(closed, already_closed=True)
            if not s.get("created", True):
                # no row written (0 clicks): no folder created, nothing to save
                out = dict(stopped=True, clicks=0, folder=None, empty=True, planned_folder=str(s["folder"]))
                self.closed[sid] = out
                self._keep()
                return out
            self.closed[sid] = dict(stopped=True, clicks=s["n"], folder=str(s["folder"]), closing=True)
        tic = datetime.datetime.now()
        meta = s["meta"]
        meta.update(clicks=s["n"], stopped_utc=datetime.datetime.now(datetime.timezone.utc).isoformat())
        if s.get("discarded"):
            meta["discarded_clicks"] = s["discarded"]  # clicks rejected at once (view moving), not measurements
        if meta.get("location") == "review":
            # layer review: only event rows, no table of the clicks
            path = s["folder"] / "clicks.jsonl"
            meta["events"] = sum(1 for l in path.read_text(encoding="utf-8").splitlines() if l.strip()) if path.exists() else 0
            (s["folder"] / "session.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
            return dict(stopped=True, clicks=0, events=meta["events"], folder=str(s["folder"]))
        (s["folder"] / "session.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
        t_json = datetime.datetime.now()
        csv_text = self.table(s["folder"])
        (s["folder"] / "clicks.csv").write_text(csv_text, encoding="utf-8")
        t_csv = datetime.datetime.now()
        out = dict(stopped=True, clicks=s["n"], folder=str(s["folder"]),
                   phases_ms=dict(session_json=(t_json - tic).total_seconds() * 1000, clicks_csv=(t_csv - t_json).total_seconds() * 1000))
        # automatic statistics at the end of the recording (an error here must not make the Stop fail).
        # The viewer asks for them in a second step (statistics=False here, then the route "close_statistics"), so
        # the window "Closing the session" shows the current step; the files written are the same
        if meta.get("target_list") and not meta.get("statistics_at_stop"):
            out["statistics_skipped"] = "Replay from target list: statistics not requested"
        elif q.get("statistics", True) is not False:
            out["statistics"] = self._statistics(s["folder"]) if s["n"] else None
            out["phases_ms"]["statistics"] = (datetime.datetime.now() - t_csv).total_seconds() * 1000
        with self.lock:
            self.closed[sid] = dict(out)
            self._keep()
        return out

    def close_statistics(self, q):
        """Statistics of the session just closed (statistiche_sessione.write)."""
        sid = q["session"]
        with self.lock:
            closed = self.closed.get(sid)
        if closed is None:
            raise ValueError("Unknown recording session (not started in this run of the app)")
        if closed.get("statistics") is not None or not closed.get("folder") or not closed.get("clicks"):
            return dict(statistics=closed.get("statistics"), phases_ms=closed.get("phases_ms"), already=True)
        if closed.get("statistics_skipped"):
            return dict(statistics=None, skipped=closed["statistics_skipped"], phases_ms=closed.get("phases_ms"))
        tic = datetime.datetime.now()
        st = self._statistics(Path(closed["folder"]))
        ms = (datetime.datetime.now() - tic).total_seconds() * 1000
        with self.lock:
            closed["statistics"] = st
            closed.setdefault("phases_ms", {})["statistics"] = ms
        return dict(statistics=st, phases_ms=closed.get("phases_ms"))

    @staticmethod
    def _statistics(folder):
        try:
            import statistiche_sessione
            # only the nearest point, T of the project table (errors: a note,
            # they never stop the Stop)
            st = statistiche_sessione.write(folder, at_stop=True)
            return statistiche_sessione.summary_for_viewer(st)
        except Exception as exc:  # noqa: BLE001
            return dict(error=str(exc))

    def stats(self, q):
        """Statistics of any session, also an old one (menu Replay -> Session statistics...). Writes
        statistiche.md/.json/.csv in the session folder (never clicks.jsonl); if the folder is not a session,
        it lists the sessions inside it."""
        folder = Path(str(q.get("folder") or ""))
        if not folder.is_absolute():
            raise ValueError("Choose the full path of a recorded session folder")
        if not folder.is_dir():
            raise ValueError("Folder not found: " + str(folder))
        if not (folder / "clicks.jsonl").exists() or not (folder / "session.json").exists():
            listed = self.review_load(dict(folder=str(folder)))
            return dict(is_session=False, folder=str(folder), sessions=listed.get("sessions", []))
        meta = json.loads((folder / "session.json").read_text(encoding="utf-8"))
        if meta.get("location") == "review":
            raise ValueError("This is a review folder: choose the recorded session it belongs to")
        with self.lock:
            busy = any(Path(a["folder"]) == folder for a in self.active.values())
        if busy:
            raise ValueError("This session is still recording: Stop first")
        import statistiche_sessione
        computed = None
        if q.get("compute_baselines", True) is not False:
            computed = self._baselines_a_posteriori(folder)
        # the planes (normal offset from the laser plane) are not computed; "laser" from the panel is ignored
        # statistics with another T: only statistics, in new files (statistiche_T<value>.*)
        T_other = q.get("T_override")
        if T_other is not None:
            T_other = float(T_other)
            if not (T_other > 0 and math.isfinite(T_other)):
                raise ValueError("Enter a positive target deviation ε")
        st = statistiche_sessione.write(folder, posteriori=q.get("a_posteriori", True) is not False, T_override=T_other)
        return dict(is_session=True, statistics=statistiche_sessione.summary_for_viewer(st), baselines=computed)

    @staticmethod
    def _baselines_a_posteriori(folder):
        """Median depth computed afterwards (metodi_raggio_sessione.py) for a session recorded without it
        (Max-contribution is not computed): only if
        it is missing in some click and was not already computed for this version of clicks.jsonl. Writes in
        <session>/a_posteriori/, never in the session files."""
        rows, sha = Sessions._rows(folder)
        import session_rows
        clicks = session_rows.clicks(rows)
        missing = sum(1 for r in clicks if not all(isinstance((r["record"].get("results") or {}).get(k), dict)
                                                    for k in ("MedianDepth",)))
        if not missing:
            return dict(status="recorded", missing=0)
        p = Path(folder) / "a_posteriori" / "metodi_raggio.json"
        if p.exists():
            try:
                if json.loads(p.read_text(encoding="utf-8"))["summary"]["session"]["clicks_sha256"] == sha:
                    return dict(status="already computed", missing=missing, folder=str(p.parent))
            except (OSError, ValueError, KeyError):
                pass
        try:
            import metodi_raggio_sessione
            out = metodi_raggio_sessione.run(folder, quiet=True)
            return dict(status="computed", missing=missing, folder=out["folder"])
        except BaseException as exc:  # noqa: BLE001 (SystemExit: PLY missing or different)
            return dict(status="not computed", missing=missing, error=str(exc))

    # ---------------------------------------------------------------- later review of the LRP layers
    # After a blind acquisition, or one with the automatic layer, the user can review the clicks
    # where the LRP had more than one layer and choose by hand. The recorded session is NOT changed: the choices go to a
    # review session inside its folder, <session>/layer_reviews/review_<YYYY-MM-DD>_<HHMM>/, with event rows
    # "revisione_strato" (same format as the event rows of the live choices) and session.json with review_of.
    REVIEW_DIR = "layer_reviews"
    RESULTS_DIR = "result_reviews"  # judgements of "Review results"

    @staticmethod
    def _rows(folder):
        raw = (Path(folder) / "clicks.jsonl").read_bytes()
        rows = [json.loads(l) for l in raw.decode("utf-8").splitlines() if l.strip()]
        return rows, hashlib.sha256(raw).hexdigest()

    @staticmethod
    def _hypotheses(rec):
        p = ((rec.get("results") or {}).get("Nuovo picker")) or {}
        return ((p.get("layers") or {}).get("hypotheses")) or []

    def review_load(self, q):
        """Clicks with two or more LRP layers of a recorded session (files read only), live layer choices and
        choices of the previous reviews. If the folder is not a session, it lists the sessions inside it."""
        folder = Path(str(q.get("folder") or ""))
        if not folder.is_absolute():
            raise ValueError("Choose the full path of a recorded session folder")
        if not folder.is_dir():
            raise ValueError("Folder not found: " + str(folder))
        if not (folder / "clicks.jsonl").exists() or not (folder / "session.json").exists():
            found = []
            for sj in sorted(folder.glob("*/session.json"))[:500]:
                try:
                    m = json.loads(sj.read_text(encoding="utf-8"))
                except (OSError, ValueError):
                    continue
                if m.get("location") == "review" or not (sj.parent / "clicks.jsonl").exists():
                    continue
                found.append(dict(folder=str(sj.parent), name=m.get("name") or sj.parent.name, clicks=m.get("clicks"),
                                  started=m.get("started_local"), scene=(m.get("scene") or {}).get("name")))
            return dict(is_session=False, folder=str(folder), sessions=found)
        meta = json.loads((folder / "session.json").read_text(encoding="utf-8"))
        if meta.get("location") == "review":
            raise ValueError("This is a review folder: choose the recorded session it belongs to")
        rows, sha = self._rows(folder)
        import session_rows
        clicks = session_rows.clicks(rows)
        modes, with_layers, multi = {}, 0, []
        for r in clicks:
            rec = r.get("record") or {}
            a = rec.get("acquisition") or {}
            mode = "blind" if a.get("blind") else "auto" if a.get("autoLayer") else "normal"
            modes[mode] = modes.get(mode, 0) + 1
            hs = self._hypotheses(rec)
            if ((rec.get("results") or {}).get("Nuovo picker") or {}).get("layers"):
                with_layers += 1
            if len(hs) >= 2:
                multi.append(r)
        live = {}
        for r in rows:
            rec = r.get("record") or {}
            if r.get("kind") == "evento" and rec.get("event") == "candidato_scelto":
                live[rec.get("id")] = (rec.get("candidate") or {}).get("index")
        reviews = []
        for sj in sorted((folder / self.REVIEW_DIR).glob("*/session.json")):
            try:
                m = json.loads(sj.read_text(encoding="utf-8"))
                evs, _ = self._rows(sj.parent) if (sj.parent / "clicks.jsonl").exists() else ([], None)
            except (OSError, ValueError):
                continue
            if (m.get("review_of") or {}).get("id") != meta.get("id"):
                continue
            choices = {}
            for e in evs:
                rec = e.get("record") or {}
                if rec.get("event") != "revisione_strato":
                    continue
                rv, c = rec.get("review") or {}, rec.get("candidate") or {}
                choices[str(rv.get("of_click"))] = dict(index=c.get("index"), e57_shown=rv.get("e57_shown"),
                                                        received_utc=e.get("received_utc"))
            reviews.append(dict(folder=str(sj.parent), name=sj.parent.name, started=m.get("started_local"), choices=choices))
        return dict(is_session=True, folder=str(folder), clicks_sha256=sha,
                    session=dict(id=meta.get("id"), name=meta.get("name") or folder.name, note=meta.get("note"),
                                 started_local=meta.get("started_local"), scene=meta.get("scene"), reference=meta.get("reference"),
                                 location=meta.get("location")),
                    clicks=len(clicks), with_layers=with_layers, modes=modes, multi=multi, live=live, reviews=reviews)

    def results_load(self, q):
        """Data for "Review results": all the clicks of a recorded session (files read only) with, for each
        method, status, distance from the reference (from the record, or from statistiche.json if present) and time; the
        judgements already given (event rows "giudizio_risultato" of the reviews in layer_reviews). Read only: nothing
        new is computed."""
        folder = Path(str(q.get("folder") or ""))
        csv_path = folder if folder.suffix.lower() == ".csv" else folder / "risultati_mire.csv"
        if folder.is_absolute() and csv_path.is_file() and not (folder / "clicks.jsonl").exists():
            return self._results_csv(csv_path)
        if not folder.is_absolute() or not (folder / "clicks.jsonl").exists() or not (folder / "session.json").exists():
            raise ValueError("Choose the full path of a recorded session folder (clicks.jsonl, session.json) or a risultati_mire.csv")
        meta = json.loads((folder / "session.json").read_text(encoding="utf-8"))
        if meta.get("location") == "review":
            raise ValueError("This is a review folder: choose the recorded session it belongs to")
        rows, sha = self._rows(folder)
        import session_rows
        clicks = session_rows.clicks(rows)
        stats = {}
        sp = folder / "statistiche.json"
        if sp.exists():
            try:
                st = json.loads(sp.read_text(encoding="utf-8"))
                stats = {c.get("click"): c for c in (st.get("per_click") or [])}
            except (OSError, ValueError):
                stats = {}
        # same T as the statistics (table of the T values per project, statistiche_sessione.t_rule); from statistiche.json if present
        import statistiche_sessione
        T_recorded = sorted({(r["record"].get("settings") or {}).get("T") for r in clicks if (r["record"].get("settings") or {}).get("T")})
        try:
            rule = statistiche_sessione.t_rule(meta, T_recorded, None)
        except Exception:  # noqa: BLE001 (without the table: the recorded T)
            rule = dict(used=None, source="recorded")
        keep_cam = ("width", "height", "deviceWidth", "deviceHeight", "model", "view", "projection", "orbit", "clip", "upAxis")
        out = []
        for r in clicks:
            rec = r.get("record") or {}
            methods = {}
            for k, v in (rec.get("results") or {}).items():
                if not isinstance(v, dict) or v.get("status") in (None, "NOT_RUN"):
                    continue
                ref = v.get("reference") if isinstance(v.get("reference"), dict) else {}
                d = ref.get("distance") if isinstance(ref.get("distance"), (int, float)) else None
                srow = ((stats.get(r.get("click")) or {}).get("methods") or {}).get(k) or {}
                if d is None and isinstance(srow.get("e57"), (int, float)):
                    d = srow["e57"]
                md = statistiche_sessione.mesh_distance(rec, v) if v.get("status") == "VALID" else None
                md = md[0] if md else None
                mode = statistiche_sessione.active_mode(meta)
                if mode in ("mesh", "none"):  # only the active reference; with both, d = cloud, d_mesh = mesh
                    d = md if mode == "mesh" else None
                methods[k] = dict(status=v.get("status"), d=d, d_mesh=md if mode == "both" else None, depth=v.get("depth"),
                                  ms=v.get("durationMs") if isinstance(v.get("durationMs"), (int, float)) else None,
                                  reason=v.get("error") or v.get("reason"), xyz=v.get("xyz"))
            cam = {k: (rec.get("camera") or {}).get(k) for k in keep_cam}
            T = (stats.get(r.get("click")) or {}).get("T") or rule.get("used") or (rec.get("settings") or {}).get("T")
            out.append(dict(click=r.get("click"), id=rec.get("id"), T=T,
                            pixel=rec.get("pixel"), dataset=rec.get("dataset"), name=rec.get("name"),
                            rec=dict(id=rec.get("id"), C=rec.get("C"), r=rec.get("r"), pixel=rec.get("pixel"),
                                     dataset=rec.get("dataset"), frame=rec.get("frame"), camera=cam),
                            methods=methods))
        judged = {}
        for sj in sorted((folder / self.RESULTS_DIR).glob("*/session.json")):
            try:
                m = json.loads(sj.read_text(encoding="utf-8"))
                evs, _ = self._rows(sj.parent) if (sj.parent / "clicks.jsonl").exists() else ([], None)
            except (OSError, ValueError):
                continue
            if (m.get("review_of") or {}).get("id") != meta.get("id"):
                continue
            for e in evs:
                rec = e.get("record") or {}
                if rec.get("event") != "giudizio_risultato":
                    continue
                key = str(rec.get("of_click")) + "|" + str(rec.get("method"))
                judged[key] = dict(judgment=rec.get("judgment"), note=rec.get("note_text"), utc=e.get("received_utc"),
                                   review=sj.parent.name)
        return dict(folder=str(folder), clicks_sha256=sha, statistics=bool(stats), T_source=rule.get("source"),
                    session=dict(id=meta.get("id"), name=meta.get("name") or folder.name, scene=meta.get("scene"),
                                 reference=meta.get("reference"), mesh=meta.get("mesh"),
                                 reference_mode=statistiche_sessione.active_mode(meta), started_local=meta.get("started_local")),
                    clicks=out, judged=judged)

    CSV_METHODS = {"LRP": "Nuovo picker", "SuperSplat": "S", "GS Centers": "Centres", "AutoTriangulate": "AT",
                   "Median depth": "MedianDepth", "SSV": "S", "SSE": "SE", "SPV": "S", "SPE": "SE", "MED": "MedianDepth", "GC": "Centres", "AT": "AT"}
    CSV_JUDGMENTS = "review_results_giudizi.jsonl"

    def _results_csv(self, path):
        """Data for "Review results" from a file risultati_mire.csv (read only; one row per target and method; the row with
        record_usato_nel_49B2 = si is kept). The judgements are in review_results_giudizi.jsonl next to it."""
        import csv as _csv
        rows = list(_csv.DictReader(path.open(encoding="utf-8", newline="")))
        num = lambda v: float(v) if v not in (None, "") else None  # noqa: E731
        vec = lambda r, a: [num(r.get(a + k)) for k in ("_x", "_y", "_z")]  # noqa: E731
        by, order = {}, []
        for r in rows:
            if next((v for k, v in r.items() if k and k.startswith("record_usato")), "si") != "si":
                continue
            mid = r.get("id_mira")
            if mid not in by:
                cam = None
                try:
                    cam = json.loads(r.get("camera_json") or "null")
                except ValueError:
                    cam = None
                cam = cam if isinstance(cam, dict) else {}
                if r.get("camera_rimettibile") == "si":
                    try:
                        cam["orbit"] = dict(position=json.loads(r["camera_posizione"]), angles=json.loads(r["camera_angoli"]),
                                            distance=num(r["camera_distanza_orbita"]), fov=num(r.get("camera_fov")))
                    except (KeyError, ValueError, TypeError):
                        pass
                C, rr = vec(r, "C"), vec(r, "r")
                by[mid] = dict(click=mid, id=mid, T=num(r.get("T")), dataset=r.get("ply_sha256"), name=r.get("nome"),
                               tipo=r.get("tipo_punto"), elenco=r.get("elenco"), sessione=r.get("sessione"),
                               camera=r.get("camera_rimettibile") == "si", camera_motivo=r.get("camera_motivo"),
                               rec=dict(id=mid, C=C if None not in C else None, r=rr if None not in rr else None,
                                        dataset=r.get("ply_sha256"), camera=cam), methods={})
                order.append(mid)
            key = self.CSV_METHODS.get(r.get("metodo"), r.get("metodo"))
            st = r.get("stato")
            xyz = [num(r.get(k)) for k in ("x", "y", "z")]
            by[mid]["methods"][key] = dict(status="VALID" if st == "VALID" else st, d=num(r.get("d")), depth=None, ms=None,
                                           reason=r.get("messaggio") or None, xyz=xyz if None not in xyz else None,
                                           giudizio_csv=next((v for k, v in r.items() if k and k.startswith("giudizio_") and v), None))
        judged = {}
        jp = path.parent / self.CSV_JUDGMENTS
        if jp.exists():
            for line in jp.read_text(encoding="utf-8").splitlines():
                try:
                    e = json.loads(line)
                except ValueError:
                    continue
                judged[str(e.get("of_click")) + "|" + str(e.get("method"))] = dict(judgment=e.get("judgment"), note=e.get("note_text"),
                                                                              utc=e.get("utc"), review=jp.name)
        first = rows[0] if rows else {}
        return dict(mode="csv", folder=str(path), csv=str(path), clicks_sha256=None, statistics=True, T_source="risultati_mire.csv",
                    session=dict(id=None, name=(first.get("nome") or path.parent.name) + " · " + path.name, scene=None,
                                 reference=None), clicks=[by[k] for k in order], judged=judged)

    def results_judge(self, q):
        """Judgement of "Review results" on a file risultati_mire.csv: one row in review_results_giudizi.jsonl
        next to the file (the .csv does not change)."""
        path = Path(str(q.get("csv") or ""))
        if not path.is_absolute() or path.suffix.lower() != ".csv" or not path.is_file():
            raise ValueError("risultati_mire.csv not found")
        rec = dict(q.get("record") or {})
        rec["received_utc"] = datetime.datetime.now(datetime.timezone.utc).isoformat()
        with open(path.parent / self.CSV_JUDGMENTS, "a", encoding="utf-8") as fh:
            fh.write(json.dumps(rec, allow_nan=False, default=float) + "\n")
        return dict(saved=True, file=str(path.parent / self.CSV_JUDGMENTS))

    def review_start(self, q):
        """Review session inside the folder of the recorded session; it does not change the last Record folder."""
        base = Path(str(q.get("folder") or ""))
        if not base.is_absolute() or not (base / "clicks.jsonl").exists():
            raise ValueError("The recorded session folder is not available")
        of = q.get("review_of") or {}
        meta0 = json.loads((base / "session.json").read_text(encoding="utf-8"))
        if of.get("id") != meta0.get("id"):
            raise ValueError("The session in the folder is not the one under review")
        now = datetime.datetime.now()
        sid = now.strftime("%H%M%S") + "_" + uuid.uuid4().hex[:8]
        # the judgements of "Review results" are in their own folder (the layer review does not list them)
        root = base / (self.RESULTS_DIR if q.get("kind") == "results" else self.REVIEW_DIR)
        root.mkdir(exist_ok=True)
        name = "review_" + now.strftime("%Y-%m-%d_%H%M")
        folder, n = root / name, 2
        while folder.exists():
            folder, n = root / f"{name}_{n}", n + 1
        folder.mkdir()
        meta = dict(schema="GSPickerSession", version=1, app=VERSION, app_version=APP_VERSION, id=sid, folder=str(folder),
                    started_local=now.isoformat(), started_utc=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                    name=folder.name, note=q.get("note") or ("Review of the LRP layers of " + str(meta0.get("name") or base.name)),
                    location="review", review_of=dict(id=meta0.get("id"), name=meta0.get("name") or base.name, folder=str(base),
                                                       clicks_sha256=of.get("clicks_sha256")),
                    scene=q.get("scene"), reference=q.get("reference"), client=q.get("client"), code_sha256=code_hashes(),
                    clicks=0, events=0, stopped_utc=None, options=q.get("options"), methods=q.get("methods"),
                    # order of the reviewed clicks (random with the seed, or as acquired) and E57 distances hidden or not
                    order=q.get("order"), e57=q.get("e57"))
        (folder / "session.json").write_text(json.dumps(meta, indent=2), encoding="utf-8")
        with self.lock:
            self.active[sid] = dict(folder=folder, meta=meta, n=0)
        return dict(session=sid, folder=str(folder))

    def review_note(self, q):
        """Note in the open review session when the E57 distances are shown or hidden (after the user confirms);
        it stays in session.json (e57.log), in addition to the field e57_shown of each choice."""
        sid = q.get("session")
        with self.lock:
            s = self.active.get(sid)
            if s is None or s["meta"].get("location") != "review":
                raise ValueError("No open layer review")
            e = s["meta"].get("e57") or {}
            e.setdefault("log", []).append(dict(shown=bool(q.get("shown")), utc=q.get("utc") or
                                                datetime.datetime.now(datetime.timezone.utc).isoformat()))
            e["shown_now"] = bool(q.get("shown"))
            s["meta"]["e57"] = e
            (s["folder"] / "session.json").write_text(json.dumps(s["meta"], indent=2), encoding="utf-8")
        return dict(saved=True)

    @staticmethod
    def table(folder):
        """One row per click and per method: coordinates, depth, E57 distance, indicators."""
        rows = []
        path = Path(folder) / "clicks.jsonl"
        if not path.exists():
            return ""
        methods = set()
        import session_rows
        clicks = session_rows.clicks([json.loads(l) for l in path.read_text(encoding="utf-8").splitlines() if l.strip()])
        for c in clicks:
            methods |= {k for k, v in (c["record"].get("results") or {}).items() if isinstance(v, dict)}
        methods = sorted(methods)
        with_failure = any(isinstance(v, dict) and v.get("failure") for c in clicks for v in (c["record"].get("results") or {}).values())
        # abbreviations in the headers and only the distances of the active reference (all of them stay in clicks.jsonl)
        import method_names
        import statistiche_sessione
        name = {m: method_names.label(m) for m in methods}
        try:
            meta = json.loads((Path(folder) / "session.json").read_text(encoding="utf-8"))
        except (OSError, ValueError):
            meta = {}
        mode = statistiche_sessione.active_mode(meta)
        on_cloud, on_mesh = mode in ("e57", "both"), mode in ("mesh", "both")
        dist = (("e57_dist", "fixed_dist") if on_cloud else ()) + (("mesh_dist", "mesh_signed") if on_mesh else ())
        head = FLAT + ["reference_mode"] + (["M0_x", "M0_y", "M0_z", "mesh_normal_x", "mesh_normal_y", "mesh_normal_z"] if on_mesh else []) + \
            [f"{name[m]}:{k}" for m in methods for k in ("status",) + (("failure",) if with_failure else ()) + ("x", "y", "z", "depth") + dist + ("support", "alt_ratio", "spread", "ms")]
        for c in clicks:
            r, p = c["record"], c.get("pose") or {}
            fixed = (r.get("precisionClick") or {}).get("fixed_inspector") or {}
            row = dict(click=c["click"], id=r.get("id"), created=r.get("created"), dataset_name=r.get("name"),
                       dataset_sha256=r.get("dataset"), T=(r.get("settings") or {}).get("T"), u=r.get("u"), v=r.get("v"),
                       px=(r.get("framebufferPixel") or [None, None])[0], py=(r.get("framebufferPixel") or [None, None])[1],
                       fov_y_deg=p.get("fov_y_deg"), inspector=r.get("cloud"))
            for k, key in (("cam", "position_source"), ("dir", "forward"), ("up", "up")):
                for i, a in enumerate("xyz"):
                    row[f"{k}_{a}"] = (p.get(key) or [None] * 3)[i]
            for i, a in enumerate("xyz"):
                row["ray_" + a] = (r.get("r") or [None] * 3)[i]
                row["fixed_" + a] = (fixed.get("xyz") or [None] * 3)[i]
            M0 = (r.get("mesh") or {}).get("M0") or {}
            row["reference_mode"] = r.get("reference_mode") or mode
            for i, a in enumerate("xyz"):
                row["M0_" + a] = (M0.get("xyz") or [None] * 3)[i]
                row["mesh_normal_" + a] = (M0.get("normal") or [None] * 3)[i]
            for key in methods:
                q = (r.get("results") or {}).get(key) or {}
                m = name[key]
                md = (statistiche_sessione.mesh_distance(r, q) if q.get("status") == "VALID" else None) or (None, None)
                xyz = q.get("xyz") or [None] * 3
                d = q.get("diagnostics") or {}
                ref = q.get("reference") or {}
                fd = q.get("fixedDisplacement") or {}
                row.update({f"{m}:status": q.get("status"), f"{m}:failure": q.get("failure"), f"{m}:x": xyz[0], f"{m}:y": xyz[1], f"{m}:z": xyz[2],
                            f"{m}:depth": q.get("depth"), f"{m}:e57_dist": ref.get("distance"),
                            f"{m}:fixed_dist": fd.get("distance"), f"{m}:support": d.get("support"),
                            f"{m}:alt_ratio": d.get("alternative_ratio"), f"{m}:spread": d.get("spread"),
                            f"{m}:ms": q.get("durationMs"), f"{m}:mesh_dist": md[0], f"{m}:mesh_signed": md[1]})
            rows.append(row)
        buf = io.StringIO()
        w = csv.DictWriter(buf, head, extrasaction="ignore")
        w.writeheader()
        w.writerows(rows)
        return buf.getvalue()

    def list(self):
        out = []
        for p in sorted(self.root.glob("*/*/session.json"), reverse=True)[:200]:
            try:
                m = json.loads(p.read_text(encoding="utf-8"))
                out.append(dict(id=m["id"], folder=str(p.parent), started=m["started_local"], clicks=m.get("clicks"),
                                name=m.get("name"), scene=(m.get("scene") or {}).get("name")))
            except (OSError, ValueError, KeyError):
                continue
        return dict(sessions=out, root=str(self.root))

    def handle(self, route, q):
        if route == "start":
            return self.start(q)
        if route == "append":
            return self.append(q)
        if route == "discard":
            return self.discard(q)
        if route == "stop":
            return self.stop(q)
        if route == "close_statistics":
            return self.close_statistics(q)
        if route == "open_folder":
            # "Open folder" in the closing window, only for a session closed in this run
            closed = self.closed.get(str(q.get("session")))
            if not closed or not closed.get("folder"):
                raise ValueError("Unknown recording session")
            os.startfile(closed["folder"])  # noqa: S606 (File Explorer on the session folder)
            # the File Explorer window opens behind the app (the service is not in the foreground):
            # it is brought to the front, as the host does with its dialogs
            threading.Thread(target=_explorer_front, args=(closed["folder"],), daemon=True).start()
            return dict(opened=closed["folder"])
        if route == "list":
            return self.list()
        if route == "defaults":
            return self.defaults()
        if route == "review_load":
            return self.review_load(q)
        if route == "review_start":
            return self.review_start(q)
        if route == "results_load":
            return self.results_load(q)
        if route == "results_judge":
            return self.results_judge(q)
        if route == "stats":
            return self.stats(q)
        if route == "review_note":
            return self.review_note(q)
        if route == "scene_t":
            # default T of the scene: first the table of the T values per project
            # (soglie_T.json), then the catalogue or scene_tolerances.json next to the app
            import scene_tolerances
            return scene_tolerances.lookup(q.get("sha256"), q.get("catalog"), q.get("path"))
        if route == "scene_t_remember":
            import scene_tolerances
            return scene_tolerances.remember(q.get("sha256"), q.get("name"), q.get("T"))
        raise ValueError("Unknown session operation")
