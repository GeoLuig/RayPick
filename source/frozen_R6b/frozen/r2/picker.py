"""Ray-constrained local fitting with a first optical component and transverse support.
Inputs are GS geometry/rendering and user tolerance only. Dataset names are not inputs.
"""
import numpy as np
from .optical import transverse_frame,quantile

def fit(pts,w,cov=None,T=.01):
    ww=w.copy()
    for _ in range(3):
        centre=np.average(pts,axis=0,weights=ww);dx=pts-centre
        scatter=(dx*ww[:,None]).T@dx/ww.sum();matrix=scatter.copy()
        if cov is not None:matrix+=.25*np.einsum('i,ijk->jk',ww,cov)/ww.sum()
        lam,V=np.linalg.eigh(matrix);n=V[:,0]
        errors=abs(dx@n);scale=max(T/8,1.4826*np.median(errors));ww=w*np.minimum(1,1.5*scale/np.maximum(errors,1e-15))
    thickness=float(np.sqrt(np.average((dx@n)**2,weights=ww)))
    return centre,n,thickness,lam

def solve(data,branch,mode='transverse',k=64,keep_base=True):
    C,r,pts,cov,op=[data[s] for s in ('C','r','pts','cov','opacity')]
    T=float(data['T']);base=float(data['base']);R=float(data['radius'])
    if branch is None:return base,dict(reason='solo_candidato_iniziale',confidence='low')
    seed=branch['seed'];z=seed;native=data['native_depth'];delta=pts-C;depth=delta@r
    rho=np.linalg.norm(delta-depth[:,None]*r,axis=1);basis=transverse_frame(r)
    uv=delta@basis;sector=np.floor((np.arctan2(uv[:,1],uv[:,0])+np.pi)*4/np.pi).astype(int)%8
    # Permit geometric correction around the optical band; keep a strict rear boundary.
    upper=branch['hi']+T
    if branch['boundary'] is not None:upper=min(upper,branch['boundary']-T/4)
    initial=(native>=branch['lo']-T)&(native<=upper)&(op>=.01)
    n=r.copy();good=False;chosen=[];spread=None
    actual=data['visible'].mean(1);optical=actual/max(actual.max(initial=0),1e-12)
    weight=op*(.1+.9*optical)
    for it in range(4):
        if it==0:axial=depth-z
        else:axial=((pts-(C+z*r))@n)/(n@r)
        eligible=initial&(abs(axial)<=max(T,branch['width']+T/2))
        ids=np.flatnonzero(eligible)
        if len(ids)<6:break
        if mode=='euclidean':metric=rho**2+axial**2
        else:metric=(rho/R)**2+(axial/T)**2
        if mode=='euclidean':chosen=ids[np.argsort(metric[ids],kind='stable')[:k]]
        else:
            quota=max(1,k//8);parts=[]
            for s in range(8):
                ii=ids[sector[ids]==s];parts.extend(ii[np.argsort(metric[ii],kind='stable')[:quota]].tolist())
            chosen=np.array(parts,int)
            if len(chosen)<min(k,len(ids)):
                rest=np.setdiff1d(ids,chosen);chosen=np.r_[chosen,rest[np.argsort(metric[rest],kind='stable')[:k-len(chosen)]]]
        w=weight[chosen]/(1+metric[chosen]/max(np.median(metric[chosen]),1e-12))
        centre,n,thickness,lam=fit(pts[chosen],w,cov[chosen] if mode=='ellipsoids' else None,T)
        dot=n@r
        if abs(dot)<.2:break
        zn=float((centre-C)@n/dot);spread=2*thickness/abs(dot)
        if zn<branch['lo']-T or zn>upper or spread>2*T or lam[0]>.4*lam[1]:break
        good=True;change=abs(zn-z);z=zn
        if change<T/20:break
    if not good:z=seed
    action='piano' if good else 'mediana_primo_gruppo'
    # Preserve a previously good estimate when it agrees with the resolved front support.
    if keep_base and branch['lo']-T/2<=base<=min(upper,branch['hi']+T/2) and abs(base-z)<=T:
        z=base;action='iniziale_confermato'
    return float(z),dict(reason=action,seed=seed,spread=spread,support_count=len(chosen),depth=z,
        change_from_seed=float(z-seed),change_from_base=float(z-base),upper=upper,iterations=it+1)
