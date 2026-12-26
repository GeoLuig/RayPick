"""Reject a geometric rear displacement whose support vanishes optically.
GS-only. T is the sole user precision parameter. No reference/copy labels.
"""
import numpy as np
from frozen.basis import basis

def subset(a,keep):
 n=len(a['pts']);return {k:(v[keep] if isinstance(v,np.ndarray) and v.ndim and len(v)==n else v) for k,v in a.items() if not k.startswith('_')}

def propose(a,context,current,conditional,conditional_sd):
 T=float(a['T']);base=float(a['base']);v=a['visible'].mean(1);d=(a['pts']-a['C'])@a['r'];r3=context['r3'];out=dict(changed=False,depth=float(current),reason='retain_current')
 if r3['rule']!='strato_anteriore_con_impronta_comune' or abs(current-r3['depth'])>T/2:return out
 gap=(current-base)/T
 if not 2<=gap<=8:return out
 front=float(v[d<current-T].sum()/max(v.sum(),1e-20));sd=np.maximum(conditional_sd,T/2)
 oldmass=float(v@np.exp(-.5*((conditional-current)/sd)**2));newmass=float(v@np.exp(-.5*((conditional-base)/sd)**2))
 out.update(gap_T=gap,front_visible_fraction=front,current_mass=oldmass,candidate_mass=newmass)
 if front<.8 or newmass<=oldmass:return out
 visible=v>=1e-7;order=np.argsort(-v,kind='stable');k=np.searchsorted(np.cumsum(v[order]),.99*v.sum())+1;dominant=np.zeros(len(v),bool);dominant[order[:k]]=True;checks=[]
 for keep in [visible,dominant]:
  b=subset(a,keep);r,cs,_=basis(b,context.get('branch'));checks.append(dict(depth=r['depth'],rule=r['rule'],support=int(keep.sum())))
 out['checks']=checks
 # A return to the existing initial point is allowed only when both optical
 # subsets erase the rear geometric layer and independently return to that point.
 if all(c['rule']=='stima_iniziale_non_confermata_dalla_forma' and abs(c['depth']-base)<T/20 for c in checks):out.update(changed=True,depth=base,reason='unsupported_geometric_rear_displacement')
 return out
