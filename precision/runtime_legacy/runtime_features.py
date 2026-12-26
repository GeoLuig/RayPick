"""GS-only feature extraction, identical to the development pools."""
import numpy as np
from frozen.adaptive_shape import quality

def featurize(a,branch,z,r3,seeds,guard,scales,previous_depth):
 T=float(a['T'])
 from ray_stats import conditional
 cz,sd=conditional(a);visible=a['visible'];vis=visible.mean(1)
 init_range=float(np.ptp(scales['depths'])/T) if scales is not None else 0
 pp=[]
 for j,(kind,v) in enumerate(seeds):
  b={k:a[k] for k in ('C','r','T','pts','opacity')}
  if scales is not None:
   zs=np.r_[scales['depths'],previous_depth]
   near=np.flatnonzero(abs(zs-v)<T*1e-5)
   if len(near):b.update(pts=scales['neighbours'][near[0]],opacity=scales['opacity'][near[0]])
  geo=quality(b,v);factor=np.exp(-.5*((cz-v)/np.maximum(T/4,sd))**2);w=vis*factor;mass=float(w.sum());eff=float(mass**2/max(w@w,1e-30))
  pix=(visible*factor[:,None]).sum(0)
  d=np.linalg.norm(b['pts']-(a['C']+v*a['r']),axis=1);ix=np.argsort(d)[:36];local=b['pts'][ix];delta=local-local.mean(0);scatter=delta.T@delta/max(len(local),1)
  ll,VV=np.linalg.eigh(scatter);sigmaray=float(np.sqrt(max(0,a['r']@scatter@a['r'])));incidence=abs(float(VV[:,0]@a['r']))
  front=guard['front'] if guard['front'] is not None else r3['front_depth']
  x=[int(kind=='current'),np.log1p(geo['score']/T),np.log1p(geo['plane_range']/T),geo['n']/3,
     np.log(max(mass,1e-6)),np.log1p(eff),np.log1p(float(d.min())/T),np.log1p(abs(v-z)/T),np.clip((v-z)/T,-20,20)/20,
     np.log1p(abs(v-r3['shape_depth'])/T),int(r3['shape_stable']),np.log1p(init_range),
     float(vis[a['native_depth']<v-2*T].sum()),float(vis[a['native_depth']<v-4*T].sum()),float(vis[a['native_depth']>v+2*T].sum()),
     float(pix.min()),float(np.ptp(pix)),np.log1p(sigmaray/T),np.log1p(np.sqrt(max(ll[0],0))/T),float(ll[0]/max(ll[1],1e-20)),incidence,
     np.clip((v-front)/T,-20,20)/20,np.log1p(abs(v-branch['seed'])/T) if branch else 0,branch['mass'] if branch else 0]
  pp.append(dict(key=f'c{j}',kind=kind,z=v,x=[float(t) for t in x]))
 return pp
