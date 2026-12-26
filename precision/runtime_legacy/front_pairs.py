"""Unanchored, geometry-and-visibility layer pairs; no synthetic identities."""
import numpy as np

def candidates(a,cs,current):
 T=float(a['T']);R=float(a['radius']);C,r=a['C'],a['r'];delta=a['pts']-C;depth=delta@r;perp=delta-depth[:,None]*r
 # Camera frame, when present, rotates with the input model. Geometry-derived
 # fallback uses the strongest non-collinear visible contributor.
 up=np.array(a['camera_up']) if 'camera_up' in a else perp[np.argmax(a['visible'].mean(1)*np.linalg.norm(perp,axis=1))]
 up=up-r*(up@r)
 if np.linalg.norm(up)<1e-12:return []
 up/=np.linalg.norm(up);right=np.cross(r,up);uv=np.c_[perp@right,perp@up];grid=np.floor(uv/max(R/2,T)).astype(int)
 cs=[c for c in cs if c['count']>=8 and c['sectors']>=2 and c['mass']>=.02]
 if len(cs)<2:return []
 stats=[]
 for c in cs:
  ids=np.array(c['source_ids'],int);points=set(ids.tolist());bins={tuple(v) for v in grid[ids]}
  central=float(a['visible'][ids,0].sum());stats.append((points,bins,central))
 result=[]
 for i,front in enumerate(cs):
  if front['z']>=current-T:continue
  for j,back in enumerate(cs):
   gap=(back['z']-front['z'])/T
   if not 3<=gap<=30 or abs(back['z']-current)>1.5*T:continue
   dot=abs(float(np.array(front['normal'])@back['normal']))
   if dot<np.cos(np.radians(25)):continue
   p,b,central=stats[i];p2,b2,central2=stats[j];overlap=len(b&b2)/max(1,min(len(b),len(b2)));point_overlap=len(p&p2)/max(1,min(len(p),len(p2)))
   if overlap<.35 or point_overlap>.25 or min(len(b),len(b2))<4:continue
   result.append(dict(z=front['z'],gap=gap,normal_dot=dot,overlap=overlap,point_overlap=point_overlap,
      central_mass=central,back_central_mass=central2,visible=front['visible'],back_visible=back['visible'],
      spread=front['spread']/T,sectors=front['sectors'],count=front['count'],lateral=front['lateral_score'],back_lateral=back['lateral_score'],source_ids=front['source_ids']))
 if result:
  from frozen.adaptive_shape import quality
  try:
   from ray_stats import conditional
   cz,sd=conditional(a)
  except ImportError:
   lam,V=np.linalg.eigh(a['cov']);Pr=((V/np.maximum(lam,1e-20)[:,None,:])@V.transpose(0,2,1))@r;den=Pr@r
   cz=np.einsum('ij,ij->i',Pr,delta)/den;sd=1/np.sqrt(den)
  visible=a['visible'][:,0];w=visible*np.exp(-.5*((cz-current)/np.maximum(T/4,sd))**2)
  score=quality(a,current)['score']/T;mass=float(w.sum());effective=float(mass*mass/max(w@w,1e-30))
  for c in result:
   c.update(current_score_T=score,current_shape_mass=mass,current_effective=effective,
     front_shape_mass=float((visible*np.exp(-.5*((cz-c['z'])/np.maximum(T/4,sd))**2)).sum()))
 return result
