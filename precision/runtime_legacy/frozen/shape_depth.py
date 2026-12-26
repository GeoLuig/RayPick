"""Estimate ray depth from individual Gaussian shapes, preserving separate facets."""
import numpy as np

def weighted_median(z,w):
    ix=np.argsort(z,kind='stable');return float(z[ix[np.searchsorted(np.cumsum(w[ix]),w.sum()/2)]])

def solve(a,kind='conditional',front_ratio=.65):
    C,r,pts,cov=[a[k] for k in ('C','r','pts','cov')];T=float(a['T']);base=float(a['base']);R=float(a['radius'])
    weight=a['visible'].mean(1);ids=np.flatnonzero(weight>1e-7)
    if len(ids)<4:return base,dict(rule='insufficient_render_support',support=len(ids))
    sig=cov[ids];delta=pts[ids]-C;lam,V=np.linalg.eigh(sig);n=V[:,:,0];dot=n@r
    flat=np.maximum(0,1-lam[:,0]/np.maximum(lam[:,1],1e-30))
    if kind=='surfel':
        z=np.einsum('ij,ij->i',delta,n)/np.where(abs(dot)>.15,dot,1);sd=np.sqrt(np.maximum(lam[:,0],0))/np.maximum(abs(dot),.15)
        support=abs(dot)>.2
    else:
        eig=np.maximum(lam,1e-20);P=(V/eig[:,None,:])@V.transpose(0,2,1);Pr=P@r;den=Pr@r
        z=np.einsum('ij,ij->i',Pr,delta)/den;sd=1/np.sqrt(den);support=np.ones(len(ids),bool)
    w=weight[ids]*flat/(1+(sd/T)**2)
    mask=support&(flat>.5)&(abs(z-base)<=max(8*T,2*R))&(w>1e-7)
    z,w,ids,sd=z[mask],w[mask],ids[mask],sd[mask]
    if len(z)<4 or w.sum()<.01:return base,dict(rule='insufficient_oriented_support',support=len(z))
    h=np.clip(sd,T/4,T);lo=max(1e-6,float(z.min()-T));hi=float(z.max()+T)
    grid=np.arange(lo,hi+T/8,T/8)
    density=np.exp(-.5*((grid[:,None]-z)/h)**2)@(w/h)
    peak=np.flatnonzero((density>=np.r_[-1,density[:-1]])&(density>=np.r_[density[1:],-1]))
    peaks=[i for i in peak if density[i]>=front_ratio*density.max()]
    seed=float(grid[min(peaks)])
    # A KDE grid is anchored at min(z)-T. Samples exactly on the T boundary
    # must not appear/disappear when coordinates and T are uniformly rescaled.
    keep=abs((z-seed)/T)<=1+1e-9
    if keep.sum()<3:return base,dict(rule='unresolved_mode',support=int(keep.sum()))
    zz=weighted_median(z[keep],w[keep]);mad=weighted_median(abs(z[keep]-zz),w[keep]);mass=float(weight[ids[keep]].sum())
    # Independent footprint consistency remains a diagnostic; it is not an accuracy promise.
    per_pixel=[]
    for col in range(a['visible'].shape[1]):
        ww=w[keep]*a['visible'][ids[keep],col]/np.maximum(weight[ids[keep]],1e-30)
        if ww.sum()>.005:per_pixel.append(weighted_median(z[keep],ww))
    return zz,dict(rule='first_shape_mode',support=int(keep.sum()),mass=mass,spread=2*1.4826*mad,
           pixel_range=max(per_pixel)-min(per_pixel) if per_pixel else None,mode_count=len(peaks),
           change_from_base=zz-base,ids=ids[keep].tolist())
