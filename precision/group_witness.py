"""A proposed group correction needs plural, enclosing, stable support.
Uses only its GS group and the ray. No E57, dataset or copy labels.
"""
import numpy as np
from geometry_fit import fit
from groups import prepare,median

def check(a,ids,z,group_depth,aux=None):
 aux=prepare(a,None) if aux is None else aux;ids=np.asarray(ids,int);T=float(a['T']);v=aux['vis'][ids];mass=v.sum();largest=float(v.max(initial=0)/max(mass,1e-20));report=dict(max_visible_share=largest,support=len(ids))
 if mass<=0 or largest>.5:return False,dict(report,reason='single_Gaussian_dominates')
 uv=aux['uv'][ids];angle=np.sort(np.arctan2(uv[:,1],uv[:,0]));gap=float(np.diff(np.r_[angle,angle[0]+2*np.pi]).max());inside=gap<=np.pi+1e-10 or np.linalg.norm(uv,axis=1).min()<T*1e-8;report['ray_in_hull']=bool(inside)
 if not inside:return False,dict(report,reason='ray_outside_support_hull')
 def estimates(ii):
  w=aux['vis'][ii]*a['opacity'][ii]
  if len(ii)<3 or w.sum()<=0:return []
  c,n,sd,ev=fit(a['pts'][ii],w,None,T);dot=n@a['r'];out=[]
  if abs(dot)>=.2:out.append(float((c-a['C'])@n/dot))
  keep=(abs(aux['cond'][ii]-group_depth)<=2*T)&(aux['cond'][ii]>0)
  if keep.any() and aux['vis'][ii][keep].sum()>0:out.append(median(aux['cond'][ii][keep],aux['vis'][ii][keep]))
  return out
 zz=estimates(ids)
 for k in np.argsort(v,kind='stable')[-min(8,len(ids)):]:zz.extend(estimates(np.delete(ids,k)))
 if not zz or not np.isfinite(zz).all():return False,dict(report,reason='unstable_fit')
 deviation=float(np.max(abs(np.array(zz)-z))/T);report.update(max_perturbation_T=deviation,checks=len(zz))
 return deviation<=2,dict(report,reason='supported' if deviation<=2 else 'estimators_disagree')
