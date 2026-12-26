"""R6 inference. Inputs contain GS evidence only; the sole user setting is T.

scale_provider is prepared GS data, or a callable receiving the R5 depth and
returning GS-only initializations at 4T, 10T, 20T and their exact 64 neighbours.
The fourth neighbourhood is centred at R5. No E57, fixed 20 cm proposal or ID
is read. The returned position always remains on the click ray.
"""
import numpy as np
from frozen.basis import basis
from frozen.adaptive_shape import quality
from r5_core import enrich
from policy_r5 import decide as decide_r5
from policy_r6b import decide

def baseline_context(a,branch,scale_provider):
    r3,cs,_=basis(a,branch);src=min(cs,key=lambda c:abs(c['z']-r3['depth'])) if cs else None
    enrich(a,cs,src)
    h=dict(candidates=cs,base_quality=quality(a,float(a['base'])),shape_quality=quality(a,r3['shape_depth']),r3=r3,branch=branch)
    r5,info=decide_r5(a,h);T=float(a['T'])
    if info['lock']:
        return (dict(depth=r5,xyz=(a['C']+r5*a['r']).tolist(),previous_depth=r5,rule='preserve_R5_anterior_lock',T=T,accuracy_certified=False),r3,cs,None)
    s=scale_provider(r5) if callable(scale_provider) else scale_provider
    assert np.allclose(s['levels'],[4,10,20])
    zs=np.r_[s['depths'],r5];assert len(zs)==4 and abs(zs[1]-float(a['base']))<1e-6
    lam,V=np.linalg.eigh(a['cov']);Pr=((V/np.maximum(lam,1e-20)[:,None,:])@V.transpose(0,2,1))@a['r'];den=Pr@a['r']
    cz=np.einsum('ij,ij->i',Pr,a['pts']-a['C'])/den;sd=1/np.sqrt(den);w=a['visible'].mean(1);sc=[]
    for i,z in enumerate(zs):
        b={k:a[k] for k in ('C','r','T')};b.update(pts=s['neighbours'][i],opacity=s['opacity'][i]);f=quality(b,z)
        ww=w*np.exp(-.5*((cz-z)/np.maximum(T/4,sd))**2)
        f.update(z=float(z),mass=float(ww.sum()),effective=float(ww.sum()**2/max(ww@ww,1e-30)));sc.append(f)
    q=dict(T=T,depths=dict(base=float(a['base']),r5=r5),scales=sc,candidates=cs,r3=r3,r5_info=info,branch=branch)
    z,rule=decide(q)
    return (dict(depth=z,xyz=(a['C']+z*a['r']).tolist(),previous_depth=r5,rule=rule,T=T,accuracy_certified=False),r3,cs,s)
