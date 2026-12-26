"""Use Gaussian shape only when supported, with local multi-scale geometric checks."""
import numpy as np
from runtime_geometry_fit import fit

def quality(a,z):
    C,r,pts=a['C'],a['r'],a['pts'];T=float(a['T']);d=np.linalg.norm(pts-(C+z*r),axis=1)
    order=np.argsort(d,kind='stable')[:64];scores=[];planes=[];sigmas=[]
    for k in (12,36,64):
        ix=order[:k];w=a['opacity'][ix]/(1+(d[ix]/max(np.median(d[ix]),T/8))**2)
        centre,n,sd,lam=fit(pts[ix],w,None,T)
        dot=abs(n@r)
        if dot<.2:continue
        plane=float((centre-C)@n/(n@r));sigma=sd/dot
        if lam[0]>.35*lam[1]:continue
        scores.append(max(sigma,abs(plane-z)));planes.append(plane);sigmas.append(sigma)
    if not scores:return dict(score=10*T,plane_range=20*T,n=0)
    return dict(score=max(float(np.median(scores)),(max(planes)-min(planes))/2),plane_range=max(planes)-min(planes),n=len(planes))

def decide(a,shape,shape_info,r2,variant='checked'):
    T=float(a['T']);base=float(a['base']);qb=quality(a,base);qs=quality(a,shape)
    stable=shape_info['rule']=='first_shape_mode' and shape_info['support']>=6 and shape_info['mass']>=.15 and shape_info['spread']<=T and shape_info.get('pixel_range',10*T)<=T
    front=stable and shape<base-2*T and abs(shape-r2)<=T
    better=stable and abs(shape-base)<=2*T and qs['score']<.8*qb['score']
    if variant=='checked':z=shape if front or better else base
    elif variant=='blend':
        z=shape if front else base
        if better:
            w=1/max(qs['score'],T/8)**2;v=1/max(qb['score'],T/8)**2;z=(shape*w+base*v)/(w+v)
    elif variant=='keep_flat':
        confident=qb['n']==3 and qb['score']<T/4 and qb['plane_range']<T/2
        z=shape if stable and (not confident or front) else base
    else:raise ValueError(variant)
    return float(z),dict(base_quality=qb,shape_quality=qs,shape_stable=stable,front_transition=front,
                          local_improvement=better,rule=variant,changed=abs(z-base)>1e-10)
