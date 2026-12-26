"""Recover a supported anterior conditional mode when initialization has no fit.
Reuses the multiscale geometric quality of frozen_R6b and the ray-mixture modes. GS-only.
"""
import numpy as np
from runtime_mode_groups import augment
from runtime_groups import prepare
from runtime_quality import quality

def pick(a,context,branch,previous):
 z=float(previous['depth']);T=float(a['T']);g=context['r3'];out=dict(depth=z,changed=False,reason='retain_R15')
 if previous.get('protected',False) or g['shape_stable'] or g['rule']!='stima_iniziale_non_confermata_dalla_forma' or abs(z-g['depth'])>T/2:return out
 cur=quality(a,z)
 if cur['score']<=2*T:return out
 ctx,_=augment(a,context,branch,z);u=prepare(a,branch);choices=[]
 for group in ctx['candidates'][len(context['candidates']):]:
  zz=group['z']
  if zz>=z-T/2:continue
  q=quality(a,zz)
  if q['n']<2 or q['score']>=min(2*T,.5*cur['score']):continue
  w=u['vis']*np.exp(-.5*((u['cond']-zz)/np.maximum(u['sd'],T/4))**2);mass=float(w.sum());eff=mass*mass/max(float(w@w),1e-30)
  if mass<.02 or eff<2:continue
  choices.append(dict(depth=zz,score_T=q['score']/T,plane_range_T=q['plane_range']/T,planes=q['n'],mass=mass,effective=eff))
 if not choices:return out
 chosen=min(choices,key=lambda q:q['score_T'])
 return dict(depth=float(chosen['depth']),changed=True,reason='supported_anterior_mode_for_unconfirmed_initialization',proposal=chosen,previous_score_T=cur['score']/T)
