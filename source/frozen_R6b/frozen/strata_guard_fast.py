"""Vectorized transverse-footprint overlap; same geometric rule as strata_guard."""
import numpy as np
from .r2.optical import transverse_frame

def detect(a,candidates,first):
    T=float(a['T']);R=float(a['radius']);uv=(a['pts']-a['C'])@transverse_frame(a['r'])
    sector=np.floor((np.arctan2(uv[:,1],uv[:,0])+np.pi)*4/np.pi).astype(int)%8
    grid=np.floor(uv/(R/2)).astype(int)+4
    code=np.clip(grid[:,0],0,8)*9+np.clip(grid[:,1],0,8)
    top=max((c['lateral_score'] for c in candidates),default=0)
    cs=[c for c in candidates if c['count']>=12 and c['sectors']>=4 and c['mass']>=.04 and c['lateral_score']>=.25*top]
    N=len(cs)
    if N<2:return dict(parallel_overlap=False,pairs=0,gap=None)
    point=np.zeros((N,len(uv)),np.float32);bins=np.zeros((N,81),np.float32);sec=np.zeros((N,8),np.float32)
    for j,c in enumerate(cs):
        ids=np.array(c['source_ids'],int);point[j,ids]=1;sec[j,sector[ids]]=1
        assert np.all((grid[ids]>=0)&(grid[ids]<=8))
        bins[j]=(np.bincount(code[ids],weights=a['opacity'][ids],minlength=81)>=.5)
    z=np.array([c['z'] for c in cs]);normals=np.array([c['normal'] for c in cs]);n=point.sum(1);nb=bins.sum(1)
    gap=abs(z[:,None]-z);shared=bins@bins.T
    overlap=shared/np.maximum(1,np.minimum(nb[:,None],nb))
    mask=(gap>2*T)&(abs(normals@normals.T)>=np.cos(np.radians(20)))
    mask &= (point@point.T)<=.15*np.minimum(n[:,None],n)
    mask &= (shared>=6)&(overlap>=.6)&((sec@sec.T)>=4)
    mask &= abs(np.minimum(z[:,None],z)-first)<=T
    mask &= np.triu(np.ones((N,N),bool),1)
    gaps=gap[mask]
    return dict(parallel_overlap=bool(len(gaps)),pairs=int(len(gaps)),gap=float(gaps.min()) if len(gaps) else None)
