"""Choose the first laterally sustained geometric layer; fit facets separately."""
import numpy as np
from .optical import transverse_frame
from .picker import fit

def solve(data,branch,mode='ellipsoids',ratio=.65,config=None):
    cfg=config or {};minimum=cfg.get('min_points',12)
    C,r,pts,cov,op=[data[s] for s in ('C','r','pts','cov','opacity')]
    T=float(data['T']);base=float(data['base']);R=float(data['radius']);limit=max(6*T,2*R)
    delta=pts-C;depth=delta@r;uv=delta@transverse_frame(r);rho=np.linalg.norm(uv,axis=1)
    mask=(rho<=2*R)&(abs(depth-base)<=limit+2*R)&(op>=.01)
    points=pts[mask];sigma=cov[mask];opacity=op[mask];xy=uv[mask];radial=rho[mask]
    alpha=data['alpha'][mask];visible=data['visible'][mask]
    if len(points)<minimum:return base,dict(reason='base_supporto_scarso',candidate_count=0)
    sector=np.floor((np.arctan2(xy[:,1],xy[:,0])+np.pi)*4/np.pi).astype(int)%8
    spatial=opacity/(1+(radial/R)**2)
    normals=[]
    targets=[C+base*r]
    if branch:targets.append(C+branch['seed']*r)
    for X in targets:
        dd=np.linalg.norm(points-X,axis=1)
        for k in (32,64,128):
            ii=np.argsort(dd,kind='stable')[:min(k,len(points))]
            _,n,_,_=fit(points[ii],opacity[ii],None,T);normals.append(n)
    if mode in ('ellipsoids','orientation'):
        for i in np.argsort(-visible.mean(1),kind='stable')[:12]:
            lam,V=np.linalg.eigh(sigma[i])
            if lam[0]<.5*lam[1]:normals.append(V[:,0])
    unique=[]
    for n in normals:
        if abs(n@r)>=.2 and not any(abs(n@m)>.995 for m in unique):unique.append(n)
    candidates=[];memo={}
    for n0 in unique:
        z0=(points-C)@n0/(n0@r)
        close=abs(z0-base)<=limit
        if close.sum()<minimum:continue
        grid=np.arange(max(1e-6,base-limit),base+limit,T/4)
        density=np.exp(-.5*((grid[:,None]-z0[close])/(T/2))**2)@spatial[close]
        peaks=np.flatnonzero((density>=np.r_[-1,density[:-1]])&(density>=np.r_[density[1:],-1]))
        peaks=sorted(peaks,key=lambda i:-density[i])[:6]
        for p in peaks:
            z=float(grid[p]);n=n0.copy();item=None
            for iteration in range(3):
                dd=(points-C)@n/(n@r)-z;ids=np.flatnonzero(abs(dd)<T)
                if len(ids)<minimum:break
                metric=radial**2+dd**2 if mode=='euclidean' else (radial/R)**2+(dd/T)**2
                if mode=='euclidean':ii=ids[np.argsort(metric[ids],kind='stable')[:64]]
                else:
                    chosen=[]
                    for s in range(8):
                        ss=ids[sector[ids]==s];chosen.extend(ss[np.argsort(metric[ss],kind='stable')[:8]].tolist())
                    ii=np.array(chosen,int)
                if len(ii)<minimum:break
                key=(tuple(ii.tolist()),mode)
                if key not in memo:memo[key]=fit(points[ii],spatial[ii],sigma[ii] if mode=='ellipsoids' else None,T)
                centre,n,thick,lam=memo[key];dot=n@r
                if abs(dot)<.2 or lam[0]>.3*lam[1]:break
                zn=float((centre-C)@n/dot);spread=2*thick/abs(dot)
                if abs(zn-base)>limit or spread>1.5*T:break
                residual=abs((points-(C+zn*r))@n/dot);inliers=residual<T
                support=np.array([np.sum(opacity[inliers&(sector==s)]) for s in range(8)])
                coverage=int(np.count_nonzero(support>=1.))
                lateral=float(np.minimum(support,8.).sum())
                vis=float(visible[inliers].mean(1).sum());mass=float(1-np.prod(1-alpha[inliers,0]))
                if coverage<cfg.get('min_sectors',4) or mass<cfg.get('min_optical',.04):break
                score=lateral/(1+(spread/T)**2)
                if cfg.get('visibility_weight'):score*=np.sqrt(max(vis,1e-5))
                item=dict(z=zn,spread=spread,lateral_score=score,sectors=coverage,count=int(inliers.sum()),
                     visible=vis,mass=mass,normal=n.tolist(),source_ids=np.flatnonzero(mask)[inliers].tolist())
                if abs(zn-z)<T/20:break
                z=zn
            if item:candidates.append(item)
    if not candidates:return base,dict(reason='base_strato_non_risolto',candidate_count=0)
    top=max(c['lateral_score'] for c in candidates)
    good=[c for c in candidates if c['lateral_score']>=ratio*top and c['visible']>=.02]
    if not good:return base,dict(reason='base_visibilita_incerta',candidate_count=len(candidates))
    good.sort(key=lambda c:c['z']);selected=good[0];z=selected['z']
    if abs(z-base)<T/2:z=base
    second=next((c for c in good if c['z']>selected['z']+2*T),None)
    info=dict(selected,reason='strato_laterale',candidate_count=len(candidates),top_score=top,
              second_depth=second['z'] if second else None,change_from_base=float(z-base))
    if cfg.get('debug'):info['candidates']=candidates
    return float(z),info
