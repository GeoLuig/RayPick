"""Separate Gaussian ray-distribution modes, without reference data."""
import numpy as np
from runtime_groups import prepare,median

def augment(a,context,branch,baseline):
 aux=prepare(a,branch);T=aux['T'];d=aux['cond']/T;w=aux['vis'];s=np.sqrt((aux['sd']/T)**2+.25);valid=(w>0)&np.isfinite(d)&(d>0);ids=np.flatnonzero(valid)
 if len(ids)<3:return context,dict(modes=0)
 dd=d[ids];ww=w[ids];ss=s[ids];order=np.argsort(dd,kind='stable');cw=np.cumsum(ww[order]);seeds=[float(dd[order[np.searchsorted(cw,q*cw[-1])]]) for q in np.linspace(.025,.975,12)]+[baseline/T,aux['seed']/T];centres=[]
 for seed in seeds:
  z=seed
  for iteration in range(8):
   wt=ww/ss**3*np.exp(-.5*((dd-z)/ss)**2);total=wt.sum()
   if total<=1e-20:break
   z=float(wt@dd/total)
  if z>0 and np.isfinite(z):centres.append(z)
 modes=[]
 for z in sorted(centres):
  if not modes or z-modes[-1]>.5:modes.append(z)
 if not modes:return context,dict(modes=0)
 which=np.argmin(abs(d[:,None]-np.array(modes)[None,:]),axis=1);added=[]
 for k,z in enumerate(modes):
  ii=np.flatnonzero((which==k)&(abs(d-z)<=2*s)&np.isfinite(d)&(d>0))
  if len(ii)<3 or w[ii].sum()<=0:continue
  wt=w[ii]/w[ii].sum();mean=np.einsum('i,ij->j',wt,a['pts'][ii]);dx=(a['pts'][ii]-mean)/T;sc=np.einsum('i,ij,ik->jk',wt,dx,dx)+np.einsum('i,ijk->jk',wt,a['cov'][ii])/T**2;lam,V=np.linalg.eigh(sc);normal=V[:,0]
  if abs(normal@a['r'])<.2:continue
  added.append(dict(z=float(z*T),normal=normal.tolist(),source_ids=ii.tolist(),mode_origin='conditional_GS_mixture'))
 return dict(context,candidates=context['candidates']+added),dict(modes=len(added),total_groups=len(context['candidates'])+len(added))
