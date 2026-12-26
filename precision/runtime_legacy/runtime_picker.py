"""Ray-constrained visible-surface refinement. Only user setting: T in metres.

The fitted score is a fixed development artifact, not a precision certificate.
No reference cloud, labels, dataset name or ID is accepted by pick().
"""
from pathlib import Path
from functools import lru_cache
from time import perf_counter
import json
import numpy as np
from baseline_context import baseline_context
from surface_candidates import proposals
from surface_guard import allowed
from runtime_features import featurize
from score_model import sigmoid

@lru_cache(maxsize=1)
def parameters():
 d=Path(__file__).resolve().parent
 return json.loads((d/'fitted_score.json').read_text()),json.loads((d/'selector.json').read_text())

def score_fast(model,X):
 X=np.asarray(X)[:,model['columns']];out=[]
 for x in X:
  value=model['intercept']
  for tree in model['trees']:
   node=tree
   while 'value' not in node:node=node['left'] if x[node['feature']]<=node['threshold'] else node['right']
   value+=model['rate']*node['value']
  out.append(value)
 return sigmoid(np.array(out))

def pick(a,branch,scale_provider):
 tic=perf_counter();base,r3,cs,scales=baseline_context(a,branch,scale_provider);base_ms=1000*(perf_counter()-tic)
 z=base['depth'];T=float(a['T']);tic=perf_counter()
 if base['rule']=='preserve_R5_anterior_lock':
  return dict(depth=z,xyz=(a['C']+z*a['r']).tolist(),baseline_depth=z,kind='current',rule='preserve_anterior_lock',
              T=T,accuracy_certified=False,base_ms=base_ms,refinement_ms=1000*(perf_counter()-tic))
 seeds,guard=proposals(a,r3,cs,z,scales,False)
 keep,identity=allowed(a,r3,z,[v for _,v in seeds])
 features=featurize(a,branch,z,r3,seeds,guard,scales,base['previous_depth'])
 model,selector=parameters();scores=score_fast(model,np.array([p['x'] for p in features]));masked=np.where(keep,scores,-np.inf)
 best=int(np.argmax(masked))
 if best and (scores[best]<selector['minimum'] or scores[best]-scores[0]<selector['margin']):best=0
 chosen=features[best];value=chosen['z']
 return dict(depth=value,xyz=(a['C']+value*a['r']).tolist(),baseline_depth=z,kind=chosen['kind'],
  rule='same_visible_surface_refinement' if best else 'retain_R6b',T=T,accuracy_certified=False,
  internal_score=float(scores[best]),baseline_internal_score=float(scores[0]),surface_identity=identity,
  base_ms=base_ms,refinement_ms=1000*(perf_counter()-tic))
