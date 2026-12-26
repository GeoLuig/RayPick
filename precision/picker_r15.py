"""Three GS-only mechanisms; no dataset, copy identity or reference inputs."""
import numpy as np
from geometry_fit import fit
from groups import median

def mass_mean(d,w,lower=.1,upper=.5):
 order=np.argsort(d,kind='stable');end=np.cumsum(w[order]);start=np.r_[0,end[:-1]];total=end[-1]
 take=np.maximum(0,np.minimum(end,upper*total)-np.maximum(start,lower*total));return float(take@d[order]/max(take.sum(),1e-20))

def kernel_support(u,z):
 w=u['vis']*np.exp(-.5*((u['cond']-z)/np.maximum(u['sd'],u['T']/4))**2);mass=float(w.sum());return mass,float(mass*mass/max(w@w,1e-30))

def front_pair(a,context,z,u):
 T=u['T'];R=float(a['radius']);uv=u['uv']/T;grid=np.floor(uv/2).astype(int);rho=np.linalg.norm(uv,axis=1);cs=context['candidates'];mass,eff=kernel_support(u,z)
 weights=u['vis']*np.exp(-.5*((u['cond']-z)/np.maximum(u['sd'],T/4))**2)
 conditional_consensus=abs(median(u['cond'],weights)-z)<=T/2
 # The optical consensus is recorded, not an unconditional veto.
 optical_consensus=bool(eff>=3 and (conditional_consensus or u['vis'][abs(u['depth']-z)<=T].sum()>=.5*u['vis'].sum()))
 accepted=[]
 for fi,f in enumerate(cs):
  if not z-9*T<=f['z']<=z-2*T or f['count']<12 or f['sectors']<3 or f['visible']<.02 or f['spread']>T:continue
  ii=np.array(f['source_ids'],int);n=np.array(f['normal']);dot=n@a['r']
  if abs(dot)<.5:continue
  heights=(a['pts']-a['C'])@n/dot;front=np.flatnonzero((abs(heights-f['z'])<=T)&(rho<=max(R/T,4))&(a['opacity']>=.01));bins={tuple(p) for p in grid[front]}
  if len(bins)<12:continue
  footprint=np.quantile(uv[front],[.05,.95],axis=0)
  if not np.all((footprint[0]<=0)&(footprint[1]>=0)):continue
  for bi,b in enumerate(cs):
   gap=(b['z']-f['z'])/T
   if not 4<=gap<=12 or abs(b['z']-z)>2*T or abs(n@b['normal'])<np.cos(np.deg2rad(2)):continue
   jj=np.array(b['source_ids'],int);bb={tuple(p) for p in grid[jj]};overlap=len(bins&bb)/max(min(len(bins),len(bb)),1);point_overlap=len(set(ii.tolist())&set(jj.tolist()))/max(min(len(ii),len(jj)),1)
   if overlap<.9 or point_overlap>.1:continue
   common=bins&bb;gaps=[]
   for cell in common:
    left=front[np.all(grid[front]==cell,axis=1)];right=jj[np.all(grid[jj]==cell,axis=1)]
    gaps.append((float(np.median(heights[right]))-float(np.median(heights[left])))/T)
   deviations=abs(np.array(gaps)-gap)
   if len(gaps)<12 or np.quantile(deviations,.9)>.5:continue
   accepted.append(dict(depth=float(f['z']),mechanism='front_layer_columns',front_index=fi,back_index=bi,cells=len(common),gap_T=gap,normal_dot=float(abs(n@b['normal'])),overlap=overlap,gap_p90_deviation_T=float(np.quantile(deviations,.9)),spread_T=f['spread']/T,visible=f['visible'],current_effective=eff,optical_consensus=optical_consensus,score=len(common)/(1+(f['spread']/T)**2)))
 return max(accepted,key=lambda p:p['score']) if accepted else None


def pick(a,context,branch,previous):
 z=float(previous['depth']);out=dict(depth=z,xyz=(a['C']+z*a['r']).tolist(),changed=False,reason='retain_R14',proposal=None)
 if previous.get('protected',False):out['reason']='preserve_prior_correction';return out
 T=float(a['T']);g=context['r3']
 if g['shape_stable'] or g['rule']!='strato_anteriore_con_impronta_comune' or abs(z-g['depth'])>T/2:return out
 from groups import prepare
 u=prepare(a,branch);p=front_pair(a,context,z,u)
 if p is not None:out.update(depth=p['depth'],xyz=(a['C']+p['depth']*a['r']).tolist(),changed=True,reason='precise_front_pair_over_optical_agreement',proposal=p)
 return out
