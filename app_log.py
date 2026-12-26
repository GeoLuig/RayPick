"""Log with date and time of start, errors and closing.

The lines go to the standard output of the process: logs/launcher.log for the control process (RayPick.exe opens it in
append mode), logs/python_service.log for the measurement service. The .NET host writes logs/host.log."""
import datetime
import faulthandler
import sys
import threading
import traceback
from pathlib import Path

FOLDER = Path(__file__).resolve().parent / "logs"
_lock = threading.Lock()


def write(text):
    line = datetime.datetime.now().strftime("%Y-%m-%d %H:%M:%S") + " " + str(text)
    with _lock:
        try:
            print(line, flush=True)
        except (OSError, ValueError, AttributeError):   # no standard output (start without a console)
            pass


def error(where, exc):
    text = "".join(traceback.format_exception(type(exc), exc, exc.__traceback__)).rstrip()
    write("ERROR · " + where + " · " + (str(exc).strip() or type(exc).__name__) + "\n" + text)


def rotate(path, limit=5_000_000):
    """Above 5 MB the log becomes <name>.old and a new one starts (only one old log is kept)."""
    try:
        path.parent.mkdir(parents=True, exist_ok=True)
        if path.exists() and path.stat().st_size > limit:
            path.replace(path.with_suffix(".old"))
    except OSError:
        pass


def install():
    """Writes unhandled errors (also in threads) and crashes of the native libraries in the log."""
    for stream in (sys.stdout, sys.stderr):
        try:
            stream.reconfigure(encoding="utf-8", errors="backslashreplace")
        except (AttributeError, ValueError):
            pass
    try:
        faulthandler.enable(file=sys.stderr)
    except (AttributeError, OSError, ValueError, RuntimeError):
        pass
    threading.excepthook = lambda a: error("thread " + (a.thread.name if a.thread else "?"), a.exc_value or a.exc_type())
    sys.excepthook = lambda kind, exc, tb: error("not handled", exc)


def process_watch(pid):
    """Function that says if the process pid is still alive. The handle is opened only once, so a process number used again
    by another program does not mislead it."""
    import ctypes
    k = ctypes.WinDLL("kernel32", use_last_error=True)
    k.OpenProcess.restype = ctypes.c_void_p
    k.WaitForSingleObject.argtypes = [ctypes.c_void_p, ctypes.c_uint32]
    handle = k.OpenProcess(0x00100000, False, int(pid))   # SYNCHRONIZE
    return (lambda: k.WaitForSingleObject(handle, 0) == 0x102) if handle else (lambda: False)
