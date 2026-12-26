"""Local, dimensionless plane fit. A non-unique normal is explicitly invalid.

The relative eigengap is a numerical rank check, not a metric accuracy setting.
Returning a zero normal makes existing incidence checks reject this candidate.
"""
import numpy as np

def fit(pts,w,cov=None,T=.01):
    pts=np.asarray(pts,dtype=np.float64);w=np.asarray(w,dtype=np.float64)
    origin=pts[0];p=(pts-origin)/T;ww=w.copy()
    for _ in range(3):
        centre=np.average(p,axis=0,weights=ww);dx=p-centre
        scatter=(dx*ww[:,None]).T@dx/ww.sum();matrix=scatter.copy()
        if cov is not None:matrix+=.25*np.einsum('i,ijk->jk',ww,cov/T**2)/ww.sum()
        lam,V=np.linalg.eigh(matrix)
        if lam[2]<=0 or lam[1]-lam[0]<=1e-10*lam[2]:
            return origin+T*centre,np.zeros(3),float(T*np.sqrt(max(lam[2],0))),lam*T*T
        n=V[:,0];errors=abs(dx@n);scale=max(1/8,1.4826*np.median(errors))
        ww=w*np.minimum(1,1.5*scale/np.maximum(errors,1e-15))
    thickness=float(T*np.sqrt(np.average((dx@n)**2,weights=ww)))
    return origin+T*centre,n,thickness,lam*T*T
