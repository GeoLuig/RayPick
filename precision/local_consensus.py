"""Bounded update within the current shape mode using pixel contributions.
Gaussian thinness is not treated as a metrological accuracy weight here.
"""
import numpy as np
from groups import median
from geometry_fit import fit

def propose(a,context,current,u):
 T=float(a['T']);r3=context['r3'];out=dict(depth=float(current),changed=False,reason='retain_current')
 if not r3['shape_stable'] or abs(current-r3['shape_depth'])>T/20:return out
 ii=np.array(r3['shape'].get('ids',[]),int)
 if len(ii)<6:return out
 v=u['vis'][ii];mass=v.sum()
 if mass<.15 or v.max()/mass>.5:return out
 z=median(u['cond'][ii],v);delta=(current-z)/T
 if not .1<=delta<=.5:return out
 pix=[median(u['cond'][ii],a['visible'][ii,k]) for k in range(5) if a['visible'][ii,k].sum()>=.02]
 if len(pix)!=5 or max(pix)-min(pix)>T/2 or max(pix)>current+T*1e-6 or sum(p<current-T/10 for p in pix)<3:return out
 centre,n,_,_=fit(a['pts'][ii],v*a['opacity'][ii],None,T);dot=n@a['r']
 if abs(dot)<.2:return out
 plane=float((centre-a['C'])@n/dot)
 if abs(plane-z)>T:return out
 return dict(depth=z,changed=True,reason='local_visible_median_consensus',support=ii.tolist(),delta_T=delta,visible=float(mass),dominance=float(v.max()/mass),pixel_depths=pix,plane_depth=plane)
