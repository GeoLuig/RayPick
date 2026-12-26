"""R5: ray-local consistency audit, finite Gaussian support, visible layer lock.

Only input setting: positive T in metres. No dataset names, E57 or error labels.
Works on prepared GS evidence. Dependencies: Python standard library and NumPy.
"""
import numpy as np
from frozen.basis import basis
from frozen.adaptive_shape import quality
from frozen.r2.pair_policy import diagnostics
from policy_r5 import decide

def enrich(a,candidates,source):
    T=float(a['T']);C,r,pts,cov=[a[k] for k in ('C','r','pts','cov')]
    lam,V=np.linalg.eigh(cov);eig=np.maximum(lam,1e-20);Pr=((V/eig[:,None,:])@V.transpose(0,2,1))@r;den=Pr@r
    z=np.einsum('ij,ij->i',Pr,pts-C)/den;sd=1/np.sqrt(den);visible=a['visible'];weight=visible.mean(1)
    for c in candidates:
        ids=np.array(c['source_ids'],int);w=weight[ids]*np.exp(-.5*((z[ids]-c['z'])/np.maximum(T/4,sd[ids]))**2)
        c['shape_visible']=float(w.sum());c['effective']=float(w.sum()**2/max(w@w,1e-30));c['pixel_min']=float(visible[ids].sum(0).min())
    if source is not None:source['quality']=quality(a,source['z'])

def pick(evidence,branch=None):
    a=evidence;r3,cs,_=basis(a,branch);base=float(a['base']);source=min(cs,key=lambda c:abs(c['z']-r3['depth'])) if cs else None
    enrich(a,cs,source)
    h=dict(candidates=cs,base_quality=quality(a,base),shape_quality=quality(a,r3['shape_depth']),r3=r3,branch=branch)
    z,info=decide(a,h);T=float(a['T']);q=quality(a,z)
    anterior=info['lock']['front'] if info['lock'] else r3['front_depth']
    warning=bool(q['score']>2*T or (r3['layer_ambiguity'] and z>anterior+2*T))
    return dict(depth=z,xyz=(a['C']+z*a['r']).tolist(),T=T,acceptable=2*T,separation=5*T,
        rule=info['rule'],layer_lock=info['lock'],previous_depth=r3['depth'],base_depth=base,
        geometric_indicator_m=q['score'],warning=warning,accuracy_certified=False,
        **diagnostics(dict(candidates=cs,T=T,base=base),z))
