"""Guarded RC4 double-precision PCA using the LAPACK already shipped with the viewer."""
import ctypes as ct
import contextvars
import importlib.util
from pathlib import Path
import numpy as np
D=Path(__file__).resolve().parent
# The trial and the release module can both resolve the original, unmodified R18 implementation.
app=D.parent if (D.parent/'precision').is_dir() else D.parent/'application'
spec=importlib.util.spec_from_file_location('_original_stable_fit',app/'precision/stable_fit.py')
reference=importlib.util.module_from_spec(spec);spec.loader.exec_module(reference)
active=contextvars.ContextVar('rc4_pca_active',default=False)
library=ct.CDLL(str(D/'weighted_pca.dll'))
lapack=ct.CDLL(str(next((Path(np.__file__).parent/'.libs').glob('*openblas*.dll'))))
eig=ct.cast(lapack.LAPACKE_dsyevd64_,ct.c_void_p)
fn=library.rc4_pca
fn.argtypes=[ct.c_void_p,ct.c_int]+[ct.c_void_p]*3+[ct.c_double]+[ct.c_void_p]*4
fn.restype=ct.c_int
def fit(pts,w,cov=None,T=.01):
    if active.get() and 2<=len(pts)<=128:
        p=np.ascontiguousarray(pts,dtype=np.float64);weights=np.ascontiguousarray(w,dtype=np.float64)
        c=None if cov is None else np.ascontiguousarray(cov,dtype=np.float64)
        out=np.empty(10)
        if fn(eig,len(p),p.ctypes.data,weights.ctypes.data,None if c is None else c.ctypes.data,T,
              out.ctypes.data,out.ctypes.data+24,out.ctypes.data+48,out.ctypes.data+56):
            return out[:3],out[3:6],float(out[6]),out[7:]
    return reference.fit(pts,w,cov,T)
