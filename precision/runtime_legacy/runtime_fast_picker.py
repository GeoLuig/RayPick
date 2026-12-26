"""Exact early exit using a proven upper bound of the fixed score model.

If no possible model score can exceed the current one by the required margin,
no refinement can be selected. This avoids candidate fitting without changing
the decision criterion. It is not a new heuristic or a new accuracy threshold.
"""
from functools import lru_cache
from time import perf_counter
import numpy as np
from baseline_context import baseline_context
from surface_candidates import proposals
from surface_guard import allowed
from runtime_features import featurize
from runtime_picker import parameters,score_fast
from score_model import sigmoid

@lru_cache(maxsize=1)
def score_bound():
 model,_=parameters()
 def maximum(node):return node['value'] if 'value' in node else max(maximum(node['left']),maximum(node['right']))
 return float(sigmoid(model['intercept']+model['rate']*sum(maximum(tree) for tree in model['trees'])))

def pick(a,branch,scale_provider,_context=None):
 tic=perf_counter();base,r3,cs,scales=baseline_context(a,branch,scale_provider) if _context is None else _context;base_ms=1000*(perf_counter()-tic)
 tic=perf_counter();z=base['depth'];T=float(a['T'])
 def output(value,kind,reason,score=None,early=False):
  return dict(depth=value,xyz=(a['C']+value*a['r']).tolist(),baseline_depth=z,kind=kind,rule=reason,
      T=T,accuracy_certified=False,internal_score=score,exact_early_exit=early,
      base_ms=base_ms,refinement_ms=1000*(perf_counter()-tic))
 if base['rule']=='preserve_R5_anterior_lock':return output(z,'current','preserve_anterior_lock',early=True)
 credible=[c for c in cs if c['count']>=12 and c['sectors']>=4 and c.get('shape_visible',0)>=.08 and c.get('effective',0)>=4 and c['visible']>=.15]
 guard=dict(front=min((c['z'] for c in credible),default=None),locked=False)
 model,selector=parameters()
 current=featurize(a,branch,z,r3,[('current',z)],guard,scales,base['previous_depth'])[0]
 current_score=float(score_fast(model,[current['x']])[0])
 if current_score+selector['margin']>score_bound()+1e-12:
  return output(z,'current','retain_R6b_exact_score_bound',current_score,True)
 seeds,guard=proposals(a,r3,cs,z,scales,False)
 keep,_=allowed(a,r3,z,[v for _,v in seeds])
 alternatives=featurize(a,branch,z,r3,seeds[1:],guard,scales,base['previous_depth']) if len(seeds)>1 else []
 features=[current]+alternatives;scores=np.r_[current_score,score_fast(model,[p['x'] for p in alternatives])] if alternatives else np.array([current_score])
 best=int(np.argmax(np.where(keep,scores,-np.inf)))
 if best and (scores[best]<selector['minimum'] or scores[best]-scores[0]<selector['margin']):best=0
 chosen=features[best]
 return output(chosen['z'],chosen['kind'],'same_visible_surface_refinement' if best else 'retain_R6b',float(scores[best]))
