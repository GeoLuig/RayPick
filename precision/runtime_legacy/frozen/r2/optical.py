"""First supported optical component, with a depth scale set by T, no E57 input."""
import numpy as np
def quantile(x,w,f=.5):
    s=np.argsort(x,kind='stable');c=np.cumsum(w[s]);return float(x[s[np.searchsorted(c,f*c[-1])]])
def branch(profile,T):
    samples=profile['samples'];z=np.array([s['depth'] for s in samples]);a=np.array([s['alpha'] for s in samples])
    w=np.maximum(0,np.diff(np.r_[0,a]));keep=w>=max(1.5/255,.04*w.max(initial=0))
    z,w=z[keep],w[keep]
    if len(z)==0:return None
    order=np.argsort(z);z,w=z[order],w[order]
    groups=np.split(np.arange(len(z)),np.flatnonzero(np.diff(z)>T/2)+1)
    mass=np.array([w[g].sum() for g in groups]);threshold=max(.04,.15*mass.max())
    valid=np.flatnonzero(mass>=threshold)
    if not len(valid):return None
    i=valid[0];g=groups[i];seed=quantile(z[g],w[g]);lo=quantile(z[g],w[g],.05);hi=quantile(z[g],w[g],.95)
    nxt=next((k for k in valid if k>i),None)
    end=(float(z[g[-1]]+z[groups[nxt][0]])/2) if nxt is not None else float('inf')
    return dict(seed=seed,lo=lo,hi=hi,mass=float(mass[i]),next=float(z[groups[nxt][0]]) if nxt is not None else None,
                boundary=end if np.isfinite(end) else None,earlier_mass=float(mass[:i].sum()),width=hi-lo)

def transverse_frame(r):
    axis=np.eye(3)[np.argmin(abs(r))];x=np.cross(r,axis);x/=np.linalg.norm(x);y=np.cross(r,x)
    return np.stack([x,y],axis=1)
