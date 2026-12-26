"""Message shown when the Microsoft Visual C++ Redistributable is missing.

The package does not include it. Only two libraries need it: libE57Format (msvcp140.dll, E57 clouds) and Open3D
(vcomp140.dll, OBJ meshes). Everything else works without it.
"""
import ctypes

URL = "https://learn.microsoft.com/en-us/cpp/windows/latest-supported-vc-redist"


def message(what):
    return (f"The Microsoft Visual C++ Redistributable (x64) is missing or too old: RayPick needs it to open {what}. "
            f"Install it from {URL} and open the file again.")


def check(dll, what):
    """Raises the message if Windows does not find the DLL."""
    try:
        ctypes.WinDLL(dll)
    except OSError:
        raise RuntimeError(message(what)) from None


def explain(error, what):
    """The message, if a compiled module was not loaded because of a missing DLL; otherwise the original error."""
    return RuntimeError(message(what)) if "DLL load failed" in str(error) else error
