"""Experimental R9: one per-click cache plus conservative front-layer recovery.

Inputs contain GS evidence and a user tolerance only. No reference cloud,
dataset identity, replica label or simulated layer spacing enters the picker.
"""
from pathlib import Path
from functools import lru_cache
from time import perf_counter
import json
import numpy as np
from baseline_context import baseline_context
from runtime_fast_picker import pick as pick_r8
from front_pairs import candidates

@lru_cache(maxsize=1)
def policy():return json.loads((Path(__file__).parent/'front_policy.json').read_text())

def select(ps,p):
 accepted=[]
 for c in ps:
  if c['current_score_T']<=p['retention_score_T'] and c['current_shape_mass']>=p['retention_mass']:continue
  if (c['central_mass']>=p['minimum'] and c['central_mass']>=p['ratio']*c['back_central_mass']
      and c['overlap']>=p['overlap'] and c['spread']<=p['spread'] and c['gap']>=p['gap']
      and c['normal_dot']>=p['normal_dot'] and c['sectors']>=3 and c['count']>=12
      and c['visible']>=p['visibility_ratio']*c['back_visible']):
   accepted.append(c)
 return max(accepted,key=lambda c:c['central_mass']*c['overlap']/(1+c['spread']**2)) if accepted else None

def pick(evidence,branch,scale_provider):
 tic=perf_counter()
 # A new private mapping invalidates all per-ray caches, even if the caller
 # reuses or updates the arrays between clicks. Never reuse cached geometry.
 a={k:evidence[k] for k in evidence if not k.startswith('_r9_')}
 ctx=baseline_context(a,branch,scale_provider)
 result=pick_r8(a,branch,scale_provider,_context=ctx)
 ps=candidates(a,ctx[2],result['depth']);chosen=select(ps,policy())
 out=dict(result,r8_depth=result['depth'],layer_corrected=chosen is not None,
          layer_pair_count=len(ps),accuracy_certified=False)
 if chosen is not None:
  out.update(depth=chosen['z'],xyz=(a['C']+chosen['z']*a['r']).tolist(),kind='visible_front_pair',rule='supported_front_retaining_stable_current',
    layer_evidence={k:chosen[k] for k in ['gap','overlap','normal_dot','central_mass','back_central_mass','spread','current_score_T','current_shape_mass']})
 out['compute_ms']=1000*(perf_counter()-tic)
 return out
