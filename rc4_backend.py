"""Install the guarded RC4 kernel for the viewer's legacy import names.

Some portable entry points load geometry before the Precision service. Only rebind
the R18 plane function imported by those modules. Frozen R6b owns a different
function. The default of the dispatcher always calls the original R18 algorithm.
"""
from pathlib import Path
import sys
from numerics_rc4 import stable_fit as pca

def install():
    name='stable_fit'
    old=sys.modules.get(name)
    if old is pca:return
    if old is not None:
        precision=(Path(__file__).resolve().parent/'precision').resolve()
        if Path(old.__file__).resolve()!=precision/'stable_fit.py':
            raise RuntimeError('Unexpected weighted plane implementation')
        original=old.fit
        for module in tuple(sys.modules.values()):
            if module is None:continue
            fields=vars(module)
            if fields.get('fit') is original and fields.get('__file__') and Path(fields['__file__']).resolve().is_relative_to(precision):
                module.fit=pca.fit
    sys.modules[name]=pca
