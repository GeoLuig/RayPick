"""Keep a refinement on the already-resolved visible surface, without E57.

This never rejects the click. Ambiguous backward alternatives are removed while
the previous output stays available. Close layers are not declared resolvable.
"""
import numpy as np

def allowed(a,r3,z,seeds):
 T=float(a['T']);strict_front=bool(r3['guard']['parallel_overlap'] and abs(z-r3['front_depth'])<T/2)
 shape_anchor=bool(r3['shape_stable'] and abs(z-r3['shape_depth'])<T/2)
 upper=None;ids=None;cz=sd=vis=None
 if shape_anchor:
  ids=np.array(r3['shape'].get('ids',[]),int)
  if len(ids):
   from ray_stats import conditional,eigensystem
   lam,_=eigensystem(a);cz,sd=conditional(a);vis=a['visible'].mean(1)
   flat=np.maximum(0,1-lam[:,0]/np.maximum(lam[:,1],1e-30));w=vis[ids]*flat[ids]/(1+(sd[ids]/T)**2)
   order=np.argsort(cz[ids]);cum=np.cumsum(w[order])
   if cum[-1]>0:upper=float(cz[ids][order[np.searchsorted(cum,.95*cum[-1])]])
 result=[]
 for i,v in enumerate(seeds):
  ok=True
  if i and v>z+T/1000:
   if strict_front:ok=False
   if upper is not None:
    weights=vis*np.exp(-.5*((cz-v)/np.maximum(T/4,sd))**2)
    share=float(weights[ids].sum()/max(weights.sum(),1e-30))
    if v>upper or share<.6:ok=False
  result.append(ok)
 return np.array(result,bool),dict(strict_front=strict_front,shape_anchor=shape_anchor,mode_upper=upper)
