"""GS-only union of geometric, optical and multiscale initialisations.
Historical learned choices/weights are never loaded. All results stay on C+d*r.
"""
from pathlib import Path
import sys,numpy as np
sys.path.insert(0,str(Path(__file__).resolve().parent/'runtime_legacy'))
import picker_r13,picker_r14,picker_r15
from variant_f import pick as front_mode
from variant_a import pick as curvature
from initialization_candidates import proposals as initializations
from mode_groups_fast import augment
from groups import prepare,describe,footprint,BASE_NAMES
from groups_fast import proposals
from runtime_quality import quality
from runtime_features import featurize

POINT_NAMES=['geometry','plane_range','valid_planes','kernel_mass','effective','pixel_min','pixel_range','nearest_centre','signed_change','absolute_change','front2','front4','back2','shape_gap','shape_stable','initialization_range']
GEOMETRY_NAMES=['geometry','plane_range','geometry_valid','log_mass','effective','nearest_centre','shape_gap','shape_stable','init_range','before2T','before4T','after2T','pixel_min_mass','pixel_mass_range','sigma_ray','sigma_min','planarity','incidence','front_gap','branch_gap','branch_mass']
GEOMETRY_COLUMNS=[i for i in range(24) if i not in (0,7,8)]
NAMES=GEOMETRY_NAMES+BASE_NAMES[:-1]

def corrected_features(a,context,branch,scales,depth,group_features,guard=None):
 base=float(context['base']['depth'])
 if guard is None:_,guard=initializations(a,context['r3'],context['candidates'],base,scales,False)
 previous=float(context['base'].get('previous_depth',base));seeds=[('candidate',float(z)) for z in depth]
 pp=featurize(a,branch,base,context['r3'],seeds,guard,scales,previous)
 return np.c_[np.array([p['x'] for p in pp])[:,GEOMETRY_COLUMNS],group_features].astype(np.float32)

def suffix(a,context,branch,z,geo,u):
 # Shared read-only auxiliary geometry avoids repeated eigendecompositions.
 picker_r13.prepare=lambda _a,_b:u;picker_r14.prepare=lambda _a,_b:u
 p13=picker_r13.pick(a,context,branch,float(z));p14=picker_r14.pick(a,context,branch,p13)
 previous=dict(depth=p14['depth'],protected=bool(p13['changed'] or p14['changed']))
 p15=picker_r15.pick(a,context,branch,previous);previous=dict(depth=p15['depth'],protected=bool(previous['protected'] or p15['changed']))
 p=front_mode(a,context,branch,previous)
 if not p['changed']:p=curvature(a,context,geo.for_depth(previous['depth']) if hasattr(geo,'for_depth') else geo,previous)
 return dict(depth=float(p['depth']),protected=bool(previous['protected'] or p['changed']),reason=p['reason'])

def build(a,context,branch,scales,geo,prepared=None):
 T=float(a['T']);base=float(context['base']['depth']);u,baseline=prepared if prepared is not None else (prepare(a,branch),None)
 if baseline is None:baseline=suffix(a,context,branch,base,geo,u)
 init,guard=initializations(a,context['r3'],context['candidates'],base,scales,False)
 # The union is independent of a learned choice of the initial seed.
 extended=dict(context,candidates=list(context['candidates']));mode_seen=set()
 for _,z in init:
  augmented,_=augment(a,context,branch,z,prepared=u)
  for g in augmented['candidates'][len(context['candidates']):]:
   key=(tuple(g['source_ids']),round(g['z']/T,7))
   if key not in mode_seen:extended['candidates'].append(g);mode_seen.add(key)
 groups,_,_,_=proposals(a,extended,branch,base,include_features=False,prepared=u)
 raw=[(float(z),kind) for kind,z in init]+[(float(g['z']),'group') for g in groups]
 raw_unique=[]
 for z,kind in raw:
  if not np.isfinite(z) or z<=0 or any(abs(z-v[0])<T*1e-7 for v in raw_unique):continue
  raw_unique.append((z,kind))
 candidates=[dict(z=baseline['depth'],kind='baseline',source=base,protected=baseline['protected'])]
 for z,kind in raw_unique:
  final=baseline if z==base else suffix(a,context,branch,z,geo,u)
  for zz,label in [(z,kind),(final['depth'],kind+'_refined')]:
   if any(abs(zz-c['z'])<T*1e-7 for c in candidates):continue
   candidates.append(dict(z=float(zz),kind=label,source=z,protected=final['protected'] if label.endswith('_refined') else False))
 cs=[]
 for c in extended['candidates']:
  ids=np.array(c['source_ids'],int)
  if len(ids)<3:continue
  normal=np.array(c['normal'],float);normal/=max(np.linalg.norm(normal),1e-20)
  cs.append(dict(z=c['z'],normal=normal,ids=ids,footprint=footprint(u['uv'],ids),visible=float(u['vis'][ids].sum()),kind=0))
 X=[];allowed=[];metadata=[];zs=np.array([c['z'] for c in candidates]);initial_range=float(np.ptp(scales['depths'])/T) if scales is not None else 0
 strict_front=bool(context['r3']['guard']['parallel_overlap'] and abs(baseline['depth']-context['r3']['front_depth'])<T/2)
 for i,c in enumerate(candidates):
  z=c['z'];g=min(cs,key=lambda g:abs(g['z']-z)) if cs else None
  if g is None:
   ids=np.argsort(np.linalg.norm(a['pts']-(a['C']+z*a['r']),axis=1),kind='stable')[:64];dx=a['pts'][ids]-a['pts'][ids].mean(0);_,V=np.linalg.eigh(dx.T@dx);g=dict(z=z,normal=V[:,0],ids=ids,footprint=footprint(u['uv'],ids),visible=float(u['vis'][ids].sum()),kind=0)
  g=dict(g,z=z);desc=describe(a,u,g,cs)[:-1]
  X.append(desc);okay=True
  if i and baseline['protected']:okay=False
  if i and strict_front and z>baseline['depth']+T/1000:okay=False
  if i and guard['front'] is not None and z>guard['front']+4*T:okay=False
  # Within the accepted 2T precision band, a local correction cannot alone
  # bridge the >=6T layer separations tested here. Selection still needs evidence.
  if i and abs(z-baseline['depth'])<=2*T:okay=True
  allowed.append(okay)
  metadata.append(dict(**c,allowed=okay))
 X=corrected_features(a,context,branch,scales,zs,np.asarray(X),guard);assert X.shape[1]==len(NAMES) and np.isfinite(X).all()
 for c,x in zip(metadata,X):c.update(geometry_T=float(np.expm1(x[0])),planes=int(round(3*x[2])),mass=float(np.exp(x[3])),effective=float(np.expm1(x[4])))
 return dict(X=X,depth=zs,allowed=np.array(allowed,bool),baseline=baseline,candidates=metadata)
