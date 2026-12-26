"""GS-only group proposals and dimensionless comparative evidence.
No E57, dataset name or instance labels enter this module.
"""
import numpy as np
from geometry_fit import fit

BASE_NAMES=['log_support','log_effective','visible','alpha','transmittance','pixel_min','pixel_sd','opacity','log_lateral_T','lateral_centroid_ratio','lateral_balance','log_residual_median','log_residual90','log_scatter0','log_scatter1','log_scatter2','flatness','normal_ray','shape_normal_agreement','log_sigma_min','log_sigma_ray','conditional_mass','conditional_median_gap','conditional_pixel_range','centre_plane_offset','depth_seed','log_depth_seed','front_mass','back_mass','near_mass','support_consensus','front_group_gap','front_group_mass_ratio','front_overlap','back_group_gap','back_group_mass_ratio','back_overlap','log_normal_disagreement','proposal_kind']
NAMES=['candidate_'+s for s in BASE_NAMES]+['baseline_'+s for s in BASE_NAMES]+['delta_'+s for s in BASE_NAMES]+['signed_change_T','abs_change_T','later_group_block']

def median(z,w):
 order=np.argsort(z,kind='stable');ww=np.maximum(w[order],0)
 return float(z[order[np.searchsorted(np.cumsum(ww),.5*ww.sum())]]) if ww.sum()>0 else float(np.median(z))

def prepare(a,branch):
 T=float(a['T']);C,r=a['C'],a['r'];delta=a['pts']-C;depth=delta@r;perp=delta-depth[:,None]*r;up=a['camera_up']-r*(a['camera_up']@r);up/=np.linalg.norm(up);right=np.cross(r,up);uv=np.c_[perp@right,perp@up];vis=a['visible'].mean(1);alpha=a['alpha'].mean(1)
 lam,V=np.linalg.eigh(a['cov']/T**2);lam=np.maximum(lam,1e-16);sig=np.sqrt(lam);normal=V[:,:,0];Pr=((V/lam[:,None,:])@V.transpose(0,2,1))@r;den=Pr@r;cond=np.einsum('ij,ij->i',Pr,delta)/den;sd=T/np.sqrt(den)
 return dict(T=T,C=C,r=r,depth=depth,perp=perp,uv=uv,vis=vis,alpha=alpha,sig=sig,normal=normal,cond=cond,sd=sd,seed=float(branch['seed']) if branch else float(a['base']))

def footprint(uv,ids):
 q=uv[ids];return np.quantile(q,[.05,.95],axis=0)

def overlap(one,two):
 size=np.maximum(0,np.minimum(one[1],two[1])-np.maximum(one[0],two[0]));areas=np.prod(np.maximum(0,one[1]-one[0])),np.prod(np.maximum(0,two[1]-two[0]));return float(np.prod(size)/max(min(areas),1e-20))

def proposals(a,context,branch,baseline,include_features=True,prepared=None):
 aux=prepare(a,branch) if prepared is None else prepared;T=aux['T'];gs=[]
 for c in context['candidates']:
  ids=np.array(c['source_ids'],int)
  if len(ids)<3:continue
  n=np.array(c['normal'],float);n/=max(np.linalg.norm(n),1e-20)
  if abs(n@a['r'])<.2:continue
  z=float(c['z'])
  if not np.isfinite(z) or z<=0:continue
  gs.append(dict(z=z,normal=n,ids=ids,footprint=footprint(aux['uv'],ids),visible=float(aux['vis'][ids].sum())))
 out=[]
 for g in gs:
  ids=g['ids'];z=g['z'];w=aux['vis'][ids]*a['opacity'][ids];n=g['normal'];variants=[(z,n,0)]
  if w.sum()>0:
   mean,nn,thick,lam=fit(a['pts'][ids],w,None,T);dot=nn@a['r']
   if abs(dot)>=.2:
    zp=float((mean-a['C'])@nn/dot)
    if np.isfinite(zp) and zp>0 and abs(zp-z)<=2*T:variants.append((zp,nn,1))
   keep=np.isfinite(aux['cond'][ids])&(abs(aux['cond'][ids]-z)<=2*T)&(aux['cond'][ids]>0)
   if keep.any() and aux['vis'][ids][keep].sum()>0:variants.append((median(aux['cond'][ids][keep],aux['vis'][ids][keep]),n,2))
  for zp,nn,kind in variants:
   if any(abs(zp-q['z'])<T*1e-7 and np.array_equal(ids,q['ids']) for q in out):continue
   out.append(dict(g,z=zp,normal=nn,kind=kind))
 if gs:
  bg=min(gs,key=lambda g:abs(g['z']-baseline));bg=dict(bg,z=float(baseline),kind=3)
 else:
  ids=np.argsort(np.linalg.norm(a['pts']-(a['C']+baseline*a['r']),axis=1),kind='stable')[:64];dx=a['pts'][ids]-a['pts'][ids].mean(0);_,vv=np.linalg.eigh(dx.T@dx);bg=dict(z=float(baseline),normal=vv[:,0],ids=ids,footprint=footprint(aux['uv'],ids),visible=float(aux['vis'][ids].sum()),kind=3)
 out=[bg]+out
 if not include_features:return out,None,None,aux
 bf=describe(a,aux,bg,gs);rows=[];guards=[]
 for g in out:
  f=describe(a,aux,g,gs);dz=(g['z']-baseline)/T
  blocked=any(h['z']<=g['z']-4*T and overlap(g['footprint'],h['footprint'])>=.5 and h['visible']>=g['visible'] and len(h['ids'])>=6 for h in gs)
  rows.append(np.r_[f,bf,np.array(f)-bf,dz,abs(dz),float(blocked)])
  guards.append([dz< -1e-7 and not blocked,dz<=1 and abs(dz)>1e-7 and not blocked])
 X=np.asarray(rows,dtype=np.float32);assert X.shape[1]==len(NAMES) and np.isfinite(X).all()
 return out,X,np.array(guards,bool),aux

def describe(a,aux,g,groups):
 ids=g['ids'];T=aux['T'];z=g['z'];n=g['normal'];vis=aux['vis'];v=vis[ids];w=a['opacity'][ids]*(.05+.95*v/max(v.max(initial=0),1e-12));w/=max(w.sum(),1e-20);dx=a['pts'][ids]-(a['C']+z*a['r']);normal_dot=max(abs(n@a['r']),.05);res=abs(dx@n)/normal_dot/T;mean=np.einsum('i,ij->j',w,dx);centered=dx-mean;sc=np.einsum('i,ij,ik->jk',w,centered,centered)/T**2;ev=np.maximum(np.linalg.eigvalsh(sc),0);sg=np.sqrt(ev);uv=aux['uv'][ids];rad=np.sqrt(np.einsum('i,ij,ij->',w,uv,uv));cent=np.einsum('i,ij->j',w,uv);box=g['footprint'];balance=float(np.all((box[0]<=0)&(box[1]>=0)));pixels=a['visible'][ids].sum(0);alphas=a['alpha'][ids].sum(0);mass=v.sum();eff=mass**2/max(v@v,1e-20);agreement=np.einsum('ij,j->i',aux['normal'][ids],n);cond=aux['cond'][ids];sd=aux['sd'][ids];k=np.exp(-.5*((cond-z)/np.maximum(sd,T/4))**2);cm=float(v@k);cmmedian=median(cond,v) if mass else z;pm=[median(cond,a['visible'][ids,j]) for j in range(5) if a['visible'][ids,j].sum()>0];pd=(max(pm)-min(pm))/T if len(pm)>1 else 0
 dep=aux['depth'];other=[h for h in groups if abs(h['z']-z)>T/2];front=[h for h in other if h['z']<z];back=[h for h in other if h['z']>z];ff=min(front,key=lambda h:z-h['z']) if front else None;bb=min(back,key=lambda h:h['z']-z) if back else None
 stats=[]
 for h in [ff,bb]:stats.extend([np.log1p(min(abs(z-h['z'])/T,1e4)) if h else np.log1p(1e4),float(h['visible']/(mass+h['visible']+1e-12)) if h else 0,overlap(g['footprint'],h['footprint']) if h else 0])
 normvar=np.average([1-abs(n@h['normal']) for h in groups if abs(h['z']-z)<=T]) if any(abs(h['z']-z)<=T for h in groups) else 0
 out=[np.log1p(len(ids)),np.log1p(eff),mass,float(aux['alpha'][ids].sum()),float(pixels[0]/max(alphas[0],1e-12)),float(pixels.min()),float(pixels.std()),float(w@a['opacity'][ids]),np.log1p(rad/T),float(np.linalg.norm(cent)/max(rad,T/100)),balance,np.log1p(np.median(res)),np.log1p(np.quantile(res,.9)),*np.log1p(sg),float(sg[0]/max(sg[1],1e-12)),normal_dot,float(w@abs(agreement)),float(w@np.log1p(aux['sig'][ids,0])),float(w@np.log1p(np.sqrt(np.einsum('i,nij,j->n',a['r'],a['cov'][ids],a['r']))/T)),cm,np.arcsinh((cmmedian-z)/T),np.log1p(pd),np.arcsinh(float(mean@n)/normal_dot/T),np.arcsinh((z-aux['seed'])/T),np.log1p(abs(z-aux['seed'])/T),float(vis[dep<z-T].sum()),float(vis[dep>z+T].sum()),float(vis[abs(dep-z)<=T].sum()),np.log1p(sum(abs(h['z']-z)<=T/2 for h in groups)),*stats,float(normvar),float(g['kind'])]
 assert len(out)==len(BASE_NAMES),(len(out),len(BASE_NAMES));return np.array(out)
