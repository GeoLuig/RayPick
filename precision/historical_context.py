"""Bind the archived frozen_R6b implementation without replacing the module globals of the current one."""
import builtins
import importlib
import importlib.util
import sys
import types
from pathlib import Path

from baseline_context import baseline_context

APP = Path(__file__).resolve().parents[1]
if str(APP) not in sys.path:
    sys.path.insert(0, str(APP))
PACKAGE = 'source.frozen_R6b.'
ARCHIVE = APP/'source'/'frozen_R6b'
modules = {}


def _scoped_import(name, globals=None, locals=None, fromlist=(), level=0):
    if not level and name in modules:
        return modules[name]
    if not level and name.startswith('frozen.'):
        return importlib.import_module(PACKAGE+name)
    return builtins.__import__(name, globals, locals, fromlist, level)


for name in ('policy_r5', 'policy_r6b', 'r5_core', 'precision_picker_r6b'):
    spec = importlib.util.spec_from_file_location(PACKAGE+name, ARCHIVE/(name+'.py'))
    module = importlib.util.module_from_spec(spec)
    module.__builtins__ = dict(vars(builtins), __import__=_scoped_import)
    spec.loader.exec_module(module)
    modules[name] = module

historical_pick = modules['precision_picker_r6b'].pick
# The instrumented wrapper adds the diagnostics already calculated by archived
# pick() to its return tuple. Its imports use the original locked modules.
historical_context = types.FunctionType(baseline_context.__code__, historical_pick.__globals__)
