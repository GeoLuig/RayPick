"""GS-only surface candidates. No E57, names, accuracy labels or camera IDs.

Use Gaussian orientation to propose facets, then refit centre geometry with
compact transverse support. Covariance is not added to centre scatter here.
Known anterior locks remain fixed; a supported front forbids a candidate more
than 4T behind it. These are research rules, not an accuracy certification.
"""
import numpy as np
from frozen.r2.picker import fit

def refit(a,c,visible_weight):
 C,r,pts,op=a['C'],a['r'],a['pts'],a['opacity'];T=float(a['T']);R=float(a['radius'])
 delta=pts-C;depth=delta@r;rho=np.linalg.norm(delta-depth[:,None]*r,axis=1)
 z=float(c['z']);n=np.array(c['normal']);initial=z
 render=a['visible'].mean(1);render=render/max(float(render.max()),1e-20)
 in_source=np.array(c['source_ids'],int)
 if len(in_source)<8:return None
 radial=np.sort(rho[in_source]);h=np.clip(radial[min(63,len(radial)-1)],T/2,2*R)
 for iteration in range(5):
  dot=n@r
  if abs(dot)<.35:return None
  residual=(pts-(C+z*r))@n/dot
  ids=np.flatnonzero((rho<2.5*h)&(abs(residual)<2*T)&(op>.01))
  if len(ids)<8:return None
  weight=op[ids]*np.exp(-.5*(rho[ids]/h)**2)*(1-(residual[ids]/(2*T))**2)**2
  if visible_weight:weight*=.2+.8*render[ids]
  if weight.sum()<=1e-12:return None
  centre,n,sd,lam=fit(pts[ids],weight,None,T);dot=n@r
  if abs(dot)<.35 or lam[0]>.5*max(lam[1],1e-20):return None
  value=float((centre-C)@n/dot)
  if abs(value-initial)>2*T:return None
  change=abs(value-z);z=value
  if change<T/30:break
 return dict(z=z,spread=2*sd/abs(dot),effective=float(weight.sum()**2/max(weight@weight,1e-20)),
             incidence=abs(float(dot)),iterations=iteration+1)

def proposals(a,r3,cs,z,scales,locked):
 T=float(a['T']);seeds=[('current',float(z))]
 if locked:return seeds,dict(front=None,locked=True)
 if scales is not None:seeds.extend((f'init{int(k)}T',float(v)) for k,v in zip(scales['levels'],scales['depths']))
 seeds.extend([('shape',r3['shape_depth']),('front',r3['front_depth'])])
 credible=[c for c in cs if c['count']>=12 and c['sectors']>=4 and c.get('shape_visible',0)>=.08 and c.get('effective',0)>=4 and c['visible']>=.15]
 front=min((c['z'] for c in credible),default=None)
 # Retain multiple depth modes instead of averaging distinct layers.
 ordered=sorted(cs,key=lambda c:-(c['visible']*min(c['sectors'],4)/(1+(c['spread']/T)**2)))
 selected=[]
 for c in sorted(credible,key=lambda c:c['z'])[:1]+ordered:
  if c['count']<8 or c['sectors']<2 or c['visible']<.02:continue
  if any(abs(c['z']-p['z'])<T/3 for p in selected):continue
  selected.append(c)
  if len(selected)==6:break
 for i,c in enumerate(selected):
  seeds.append((f'facet{i}',c['z']))
  for visible in (False,True):
   p=refit(a,c,visible)
   if p:seeds.append(('visible_refit' if visible else 'centres_refit',p['z']))
 # A consensus only within one T-wide local mode, never over separate layers.
 fit_seeds=[v for kind,v in seeds if kind.endswith('refit')]
 for anchor in [z,r3['front_depth'],r3['shape_depth']]:
  local=[v for v in fit_seeds if abs(v-anchor)<T]
  if len(local)>=3 and np.ptp(local)<T:seeds.append(('local_consensus',float(np.median(local))))
 result=[]
 for kind,v in seeds:
  if not np.isfinite(v) or v<=0 or any(abs(v-p[1])<T/1000 for p in result):continue
  if kind!='current' and front is not None and v>front+4*T:continue
  result.append((kind,float(v)))
 return result,dict(front=front,locked=False)
