"""Runtime binding for the small, supported Windows QR solver. Use SVD at the rank boundary."""
import ctypes as ct
from pathlib import Path
import numpy as np

lib=ct.CDLL(str(Path(__file__).resolve().parent/'precision/ray_fit.dll'))
solve=lib.ray_irls
solve.argtypes=[ct.c_int,ct.c_int,ct.c_void_p,ct.c_void_p,ct.c_void_p,ct.c_double,ct.c_void_p,ct.c_void_p,ct.c_void_p]
solve.restype=ct.c_int

def fit(design, values, weights, floor):
    matrix,y,w=(np.ascontiguousarray(x,dtype=np.float64) for x in (design,values,weights))
    rows,cols=matrix.shape
    coef=np.empty(cols);residual=np.empty(rows);robust=np.empty(rows)
    ok=solve(rows,cols,matrix.ctypes.data,y.ctypes.data,w.ctypes.data,floor,coef.ctypes.data,residual.ctypes.data,robust.ctypes.data)
    return (coef,residual,robust) if ok==1 else None
