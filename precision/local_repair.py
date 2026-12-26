"""Repair an inconsistent group within 2T, requiring three valid local scales.

The optical first-surface restrictions are passed in by the main selector.
No dataset labels or reference values are used.
"""
import numpy as np

def choose(X,depth,allowed,T):
 x=X[0]
 if np.expm1(x[33])<=2:return None
 candidates=[]
 for k,y in enumerate(X):
  if not k or not allowed[k] or abs(depth[k]-depth[0])>2*T:continue
  if y[2]<.99 or y[0]>x[0] or np.expm1(y[0])>2:continue
  if np.expm1(y[33])>2 or y[32]>=x[32] or y[33]>=x[33]:continue
  if y[23]<.02 or y[31]<.5 or np.expm1(y[22])<3:continue
  candidates.append(k)
 return min(candidates,key=lambda k:(X[k,33],abs(depth[k]-depth[0]))) if candidates else None
