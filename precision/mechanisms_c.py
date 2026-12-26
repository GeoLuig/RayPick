"""Three GS-only mechanisms; no dataset, copy identity or reference inputs."""
import numpy as np
from geometry_fit import fit
from groups import median

def mass_mean(d,w,lower=.1,upper=.5):
 order=np.argsort(d,kind='stable');end=np.cumsum(w[order]);start=np.r_[0,end[:-1]];total=end[-1]
 take=np.maximum(0,np.minimum(end,upper*total)-np.maximum(start,lower*total));return float(take@d[order]/max(take.sum(),1e-20))

def kernel_support(u,z):
 w=u['vis']*np.exp(-.5*((u['cond']-z)/np.maximum(u['sd'],u['T']/4))**2);mass=float(w.sum());return mass,float(mass*mass/max(w@w,1e-30))

def front_columns(a, f, uv, grid, rho, T):
 ii=np.array(f['source_ids'],int);n=np.array(f['normal']);dot=n@a['r']
 if abs(dot)<.5:return None
 heights=(a['pts']-a['C'])@n/dot
 front=np.flatnonzero((abs(heights-f['z'])<=T)&(rho<=max(float(a['radius'])/T,4))&(a['opacity']>=.01))
 bins={tuple(p) for p in grid[front]}
 if len(bins)<12:return None
 footprint=np.quantile(uv[front],[.05,.95],axis=0)
 if not np.all((footprint[0]<=0)&(footprint[1]>=0)):return None
 return ii,n,heights,front,bins

def compare_columns(f,b,columns,grid,T,gap,normal_dot):
 ii,n,heights,front,bins=columns
 jj=np.array(b['source_ids'],int);bb={tuple(p) for p in grid[jj]}
 overlap=len(bins&bb)/max(min(len(bins),len(bb)),1)
 point_overlap=len(set(ii.tolist())&set(jj.tolist()))/max(min(len(ii),len(jj)),1)
 if overlap<.9 or point_overlap>.1:return None
 common=bins&bb;gaps=[]
 for cell in common:
  left=front[np.all(grid[front]==cell,axis=1)]
  right=jj[np.all(grid[jj]==cell,axis=1)]
  gaps.append((float(np.median(heights[right]))-float(np.median(heights[left])))/T)
 if len(gaps)<12:return None
 percentile=float(np.quantile(abs(np.array(gaps)-gap),.9))
 if percentile>1:return None
 return dict(depth=float(f['z']),mechanism='front_layer_columns',cells=len(common),gap_T=gap,
             normal_dot=normal_dot,overlap=overlap,gap_p90_deviation_T=percentile,
             spread_T=f['spread']/T,visible=f['visible'],score=len(common)/(1+(f['spread']/T)**2))

def front_pair(a,context,z,u):
 T=u['T']
 # Nothing in the subsequent optical test can create a missing front/back pair.
 cs=context['candidates']
 eligible=[(i,f) for i,f in enumerate(cs) if z-9*T<=f['z']<=z-2*T and f['count']>=12 and f['sectors']>=3 and f['visible']>=.02 and f['spread']<=T]
 if not eligible or not any(abs(b['z']-z)<=2*T for b in cs):return None
 weights=u['vis']*np.exp(-.5*((u['cond']-z)/np.maximum(u['sd'],T/4))**2)
 mass=float(weights.sum());eff=float(mass*mass/max(weights@weights,1e-30))
 conditional_consensus=abs(median(u['cond'],weights)-z)<=T/2
 if eff>=3 and (conditional_consensus or u['vis'][abs(u['depth']-z)<=T].sum()>=.5*u['vis'].sum()):return None
 # Within one prepared click the column geometry is independent of the
 # proposed depth. Only eligibility and conditional optical weights use z.
 cache=u.get('_r18_front_columns')
 if cache is None or cache[0] is not a or cache[1] is not cs:
  uv=u['uv']/T
  cache=(a,cs,uv,np.floor(uv/2).astype(int),np.linalg.norm(uv,axis=1),{},{})
  u['_r18_front_columns']=cache
 _,_,uv,grid,rho,front_cache,pair_cache=cache
 accepted=[]
 for fi,f in eligible:
  if fi not in front_cache:front_cache[fi]=front_columns(a,f,uv,grid,rho,T)
  columns=front_cache[fi]
  if columns is None:continue
  n=columns[1]
  for bi,b in enumerate(cs):
   gap=(b['z']-f['z'])/T
   if not 4<=gap<=12 or abs(b['z']-z)>2*T:continue
   key=fi,bi
   if key not in pair_cache:
    normal_dot=float(abs(n@b['normal']))
    pair_cache[key]=None if normal_dot<.99 else compare_columns(f,b,columns,grid,T,gap,normal_dot)
   match=pair_cache[key]
   if match is not None:accepted.append(dict(match,front_index=fi,back_index=bi,current_effective=eff))
 return max(accepted,key=lambda p:p['score']) if accepted else None

def dominant_shape(a,context,z,u):
 T=u['T'];r3=context['r3'];ii=np.array(r3['shape'].get('ids',[]),int)
 if not r3['shape_stable'] or abs(z-r3['shape_depth'])>T/20 or len(ii)<6:return None
 v=u['vis'][ii];main=ii[np.argmax(v)];share=float(v.max()/max(v.sum(),1e-20));rho=float(np.linalg.norm(u['uv'][main])/T);shift=float(abs(u['cond'][main]-u['depth'][main])/T)
 if share<.75 or rho<8 or shift<4:return None
 planes=[];spreads=[]
 for ids in [ii,ii[ii!=main]]:
  weights=u['vis'][ids]*a['opacity'][ids]
  if weights.sum()<=0:return None
  centre,n,sd,ev=fit(a['pts'][ids],weights,None,T);dot=n@a['r']
  if abs(dot)<.5 or ev[0]>.35*ev[1]:return None
  planes.append(float((centre-a['C'])@n/dot));spreads.append(float(sd/abs(dot)/T))
 proposal=float(np.mean(planes));change=(z-proposal)/T
 if not .5<=change<=4 or abs(planes[0]-planes[1])>T/2 or max(spreads)>1:return None
 return dict(depth=proposal,mechanism='dominant_off_ray_shape',dominant_index=int(main),share=share,lateral_T=rho,shape_offset_T=shift,planes=planes,spread_T=spreads)

def early_moment(a,context,branch,z,u):
 T=u['T'];r3=context['r3'];mass,eff=kernel_support(u,z)
 if r3['shape_stable'] or branch is None or branch['mass']>=.1 or branch['boundary'] is None or mass>=.05 or eff>=3:return None
 means=[];widths=[]
 for k in range(5):
  w=a['visible'][:,k]
  if w.sum()<.9:return None
  means.append(mass_mean(u['depth'],w))
  order=np.argsort(u['depth'],kind='stable');end=np.cumsum(w[order]);start=np.r_[0,end[:-1]];take=np.maximum(0,np.minimum(end,.5*w.sum())-np.maximum(start,.1*w.sum()));used=u['depth'][order][take>0];widths.append(float((used.max()-used.min())/T))
 proposal=float(np.median(means));change=(z-proposal)/T
 if not 2<=change<=8 or max(means)-min(means)>T/2 or max(widths)>8:return None
 support=[g for g in context['candidates'] if g['count']>=12 and g['sectors']>=3 and g['spread']<=1.5*T and abs(g['z']-proposal)<=2*T]
 if not support:return None
 return dict(depth=proposal,mechanism='early_visible_trimmed_moment',pixel_depths=means,pixel_range_T=(max(means)-min(means))/T,current_mass=mass,current_effective=eff,band_width_T=widths,geometric_group_count=len(support))

def propose(a,context,branch,previous,u):
 z=float(previous['depth'])
 if previous.get('changed',False):return dict(depth=z,changed=False,reason='preserve_R13_correction',proposals=[])
 proposals=[]
 for name,fn in [('pair',lambda:front_pair(a,context,z,u)),('shape',lambda:dominant_shape(a,context,z,u)),('optical',lambda:early_moment(a,context,branch,z,u))]:
  p=fn()
  if p is not None:proposals.append(p)
 if not proposals:return dict(depth=z,changed=False,reason='retain_R13',proposals=[])
 return dict(depth=proposals[0]['depth'],changed=True,reason=proposals[0]['mechanism'],proposals=proposals)
