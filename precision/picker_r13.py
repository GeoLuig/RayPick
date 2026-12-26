"""Experimental correction stage after the preserved R12 picker.

Accepts GS evidence, GS-only context, optical branch and previous ray depth.
No E57, copy labels, dataset names, original-scene comparison or test IDs.
"""
from pathlib import Path
import sys,numpy as np
sys.path.insert(0,str(Path(__file__).resolve().parent/'runtime_legacy'))
from groups import prepare
from counterfactual import propose as counterfactual
from local_consensus import propose as local_consensus

def pick(a,context,branch,previous_depth):
 T=float(a['T'])
 if not np.isfinite(T) or T<=0:raise ValueError('T must be positive')
 if abs(np.linalg.norm(a['r'])-1)>1e-8:raise ValueError('Unit view ray required')
 u=prepare(a,branch);ctx=dict(context,branch=branch);first=counterfactual(a,ctx,float(previous_depth),u['cond'],u['sd']);second=local_consensus(a,ctx,first['depth'],u);z=float(second['depth'])
 assert z<=previous_depth+T*1e-8
 return dict(depth=z,xyz=(a['C']+z*a['r']).tolist(),previous_depth=float(previous_depth),changed=bool(first['changed'] or second['changed']),reason=second['reason'] if second['changed'] else first['reason'],counterfactual=first,local_consensus=second,experimental=True,accuracy_certified=False)
