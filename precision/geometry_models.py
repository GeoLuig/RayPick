"""Fixed-support plane/quadratic comparison. GS-only, metric scale normalized by T."""
import numpy as np

def frame(r,up):
 v=up-r*(up@r);v/=np.linalg.norm(v);u=np.cross(v,r);return np.stack([u,v],axis=1)

def robust(A,h,w,ids):
 if len(ids)<max(12,3*A.shape[1]):return None
 B=A[ids];y=h[ids];base=w[ids];ww=base.copy();coef=None
 for _ in range(3):
  M=B*np.sqrt(ww[:,None]);c,_,rank,s=np.linalg.lstsq(M,y*np.sqrt(ww),rcond=None)
  if rank<A.shape[1] or s[0]>100*s[-1]:return None
  e=abs(B@c-y);scale=max(.125,1.4826*np.median(e));ww=base*np.minimum(1,1.5*scale/np.maximum(e,1e-15));coef=c
 return coef

def compare(a,group):
 ids=np.array(group['source_ids'],int);T=float(a['T']);z=float(group['z']);P=(a['pts'][ids]-(a['C']+z*a['r']))/T
 xy=P@frame(a['r'],a['camera_up']);h=P@a['r'];radius=max(float(np.quantile(np.linalg.norm(xy,axis=1),.8)),1.)
 uv=xy/radius;u,v=uv.T;sector=np.floor((np.arctan2(v,u)+np.pi)*4/np.pi).astype(int)%8
 w=a['opacity'][ids]/(1+np.sum(xy*xy,axis=1)/(float(a['radius'])/T)**2)
 plane=np.column_stack([np.ones(len(ids)),u,v]);quad=np.column_stack([plane,u*u,u*v,v*v]);allids=np.arange(len(ids))
 out=dict(original_depth=z,n=len(ids),sectors=int(len(np.unique(sector))),eligible=False,reason='insufficient_support')
 if len(ids)<24 or len(np.unique(sector))<6:return out
 # Both signs in each transverse axis prevent extrapolation from one side.
 footprint=np.quantile(uv,[.05,.95],axis=0)
 if not np.all((footprint[0]<=0)&(footprint[1]>=0)):out['reason']='outside_footprint';return out
 p=robust(plane,h,w,allids);q=robust(quad,h,w,allids)
 if p is None or q is None:out['reason']='conditioning';return out
 out.update(plane_depth=float(z+T*p[0]),quad_depth=float(z+T*q[0]),delta_T=float(q[0]-p[0]),plane_residual_T=float(np.median(abs(plane@p-h))),quad_residual_T=float(np.median(abs(quad@q-h))),radius_T=radius)
 qs=[];ps=[];lossP=[];lossQ=[]
 for k in range(4):
  valid=np.flatnonzero(sector%4==k);train=np.flatnonzero(sector%4!=k)
  if len(valid)<3:out['reason']='fold_support';return out
  pp=robust(plane,h,w,train);qq=robust(quad,h,w,train)
  if pp is None or qq is None:out['reason']='fold_conditioning';return out
  ps.append(float(pp[0]));qs.append(float(qq[0]));lossP.append(float(np.median(abs(plane[valid]@pp-h[valid]))));lossQ.append(float(np.median(abs(quad[valid]@qq-h[valid]))))
 improvement=float(np.mean(lossP)-np.mean(lossQ));ratio=float(np.mean(lossQ)/max(np.mean(lossP),1e-15));stability=float(np.ptp(qs+[float(q[0])]))
 out.update(cv_plane_T=float(np.mean(lossP)),cv_quad_T=float(np.mean(lossQ)),cv_ratio=ratio,cv_improvement_T=improvement,quad_stability_T=stability,plane_stability_T=float(np.ptp(ps+[float(p[0])])),fold_quad=qs,fold_plane=ps,quad_coefficients=q.tolist(),plane_coefficients=p.tolist())
 accepted=ratio<=.8 and all(b<=a for a,b in zip(lossP,lossQ)) and stability<=.5 and abs(out['delta_T'])<=1
 out.update(eligible=bool(accepted),reason='accepted' if accepted else 'no_stable_cv_advantage')
 return out

def candidates(a,context):
 result=[];seen=set()
 for k,c in enumerate(context['candidates']):
  key=tuple(sorted(c['source_ids']))
  if key in seen:continue
  seen.add(key);q=compare(a,c);q.update(index=k,visible=c['visible'],spread_T=c['spread']/float(a['T']),normal=c['normal']);result.append(q)
 return result

class LazyGeometry:
 """Identical curvature fits, evaluated once only for eligible depths."""
 def __init__(self,a,context):
  self.a=a;self.groups=[];self.cache={};seen=set()
  for k,c in enumerate(context['candidates']):
   key=tuple(sorted(c['source_ids']))
   if key in seen:continue
   seen.add(key);self.groups.append((k,c))
 def for_depth(self,z):
  out=[]
  for k,c in self.groups:
   if abs(z-c['z'])>float(self.a['T'])/4:continue
   if k not in self.cache:
    q=compare(self.a,c);q.update(index=k,visible=c['visible'],spread_T=c['spread']/float(self.a['T']),normal=c['normal']);self.cache[k]=q
   out.append(self.cache[k])
  return dict(candidates=out)
