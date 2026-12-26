"""Single precision setting T; learned payload is a software resource.
No project name, E57/copy labels or lookup of stored click results.
"""
import numpy as np
from candidate_pool_fast import build,suffix,GEOMETRY_COLUMNS
from runtime_features import featurize
from model import predict
from groups import prepare
from surface_identity_v11 import restrict,initialization_evidence
from geometry_models import LazyGeometry
from local_repair import choose as local_repair

def select(a,context,q,payload,scales=None):
 q['allowed']=restrict(a,context,q['baseline'],q['depth'],q['allowed'])
 score=predict(payload['model'],q['X'])
 agreement=scales is None or np.max(abs(scales['depths']-q['depth'][0]))/float(a['T'])<=1e-6
 forced,rule=initialization_evidence(q['X'],q['depth'],[c['kind'] for c in q['candidates']],q['allowed'],float(a['visible'].mean(1).sum()),agreement)
 k=int(np.argmax(np.where(q['allowed'],score,-np.inf)));margin=float(score[k]-score[0])
 if forced is not None:k=forced;rule=rule
 elif score[k]<payload['minimum'] or margin<=payload['margin']:k=0;rule='retain_geometric_baseline'
 else:rule='learned_same_surface_selection'
 if k==0 and not q['baseline']['protected']:
  repair=local_repair(q['X'],q['depth'],q['allowed'],float(a['T']))
  if repair is not None:k=repair;rule='local_supported_group_repair'
 return dict(depth=float(q['depth'][k]),candidate=k,margin=margin,score=float(score[k]),baseline_score=float(score[0]),rule=rule)

def pick(a,context,branch,scales,geometry,payload):
 if not np.isfinite(float(a['T'])) or float(a['T'])<=0:raise ValueError('Positive T required')
 if not np.isclose(np.linalg.norm(a['r']),1,atol=1e-8):raise ValueError('Unit ray required')
 if geometry is None:geometry=LazyGeometry(a,context)
 u=prepare(a,branch);base=suffix(a,context,branch,context['base']['depth'],geometry,u)
 reason='preserve_confirmed_geometric_correction' if base['protected'] else None
 if not reason and context['r3']['shape_stable'] and (scales is None or np.max(abs(scales['depths']-base['depth']))/float(a['T'])<=1e-6):
  pp=featurize(a,branch,context['base']['depth'],context['r3'],[('current',base['depth'])],dict(front=None),scales,context['base'].get('previous_depth',context['base']['depth']))
  X=np.array([pp[0]['x']],np.float32)[:,GEOMETRY_COLUMNS];_,reason=initialization_evidence(X,np.array([base['depth']]),['baseline'],[True],float(a['visible'].mean(1).sum()))
 if reason:
  return dict(depth=base['depth'],xyz=(a['C']+base['depth']*a['r']).tolist(),candidate=0,rule=reason,exact_early_exit=True,experimental=True,accuracy_certified=False)
 pool=build(a,context,branch,scales,geometry,prepared=(u,base));out=select(a,context,pool,payload,scales)
 k=out['candidate']
 if k and not pool['candidates'][k]['kind'].endswith('_refined'):
  out['raw_depth']=out['depth'];out['depth']=suffix(a,context,branch,out['depth'],geometry,u)['depth']
 return dict(out,xyz=(a['C']+out['depth']*a['r']).tolist(),experimental=True,accuracy_certified=False)
