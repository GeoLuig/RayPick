"""Visibility identity precedes geometric quality; T is the only metric input."""
import numpy as np

def restrict(a,context,baseline,depth,eligible):
 result=np.array(eligible,bool).copy();z=float(baseline['depth']);T=float(a['T']);r3=context['r3']
 if baseline['protected']:result[1:]=False
 # A first-surface anchor may be slightly in front of a fitted first plane.
 # Do not require an artificially tight symmetric half-T coincidence.
 paired=bool(r3['guard']['parallel_overlap'] and z<=r3['front_depth']+T/2)
 if paired:result &= np.asarray(depth)<=z+2*T
 result[0]=True
 return result

def initialization_evidence(X,depth,kinds,eligible,total_visible,initialization_agreement=True):
 """Recover unsupported initialization; preserve mutually consistent evidence."""
 x=X[0];z=depth[0]
 supported_stable=(initialization_agreement and x[8]<=1e-6 and x[7]>.5 and x[2]>.99 and np.expm1(x[0])<=2 and np.expm1(x[6])<=2)
 if supported_stable:return 0,'preserve_consistent_initialization'
 # A covariance-conditioned depth can lie behind an almost opaque native
 # rendering layer. Reanchor only when three geometric scales agree on a
 # foreground surface and its group residual also improves.
 if x[9]>.95*total_visible and (x[2]<2/3-1e-6 or np.expm1(x[0])>2):
  front=[k for k,y in enumerate(X) if k and eligible[k] and len(y)>33 and depth[k]<z and y[2]>.99 and np.expm1(y[0])<=2 and y[9]<total_visible/2 and np.expm1(y[33])<=2 and y[32]<=x[32] and y[33]<=x[33]]
  if front:return min(front,key=lambda k:X[k,0]),'render_occluded_initialization_recovery'
 # Optical evidence alone is insufficient: the proposed group must also
 # dominate the current group in both median and tail plane residual.
 # This relative comparison adds no precision threshold or project parameter.
 # An initialization behind the dominant visible layer is not rescued by
 # a smooth posterior fit. Use the first optical branch when no plane fits.
 if x[2]<1e-6 and x[10]>total_visible/2:
  front=[k for k,y in enumerate(X) if k and eligible[k] and depth[k]<z and y[9]<total_visible/2 and y[12]>x[12] and y[3]>x[3] and np.expm1(y[19])<=2 and len(y)>33 and y[32]<=x[32] and y[33]<=x[33]]
  if front:return min(front,key=lambda k:(X[k,19],-X[k,12])),'recover_dominant_visible_front'
 if x[2]>=2/3-1e-6 and np.expm1(x[0])<=2:return None,None
 choices=[]
 for k,y in enumerate(X):
  if not k or not eligible[k]:continue
  if y[2]<max(2/3-1e-6,x[2]) or np.expm1(y[0])>2 or y[0]>=x[0]:continue
  if y[12]<=x[12] or y[3]<=x[3] or y[4]<=x[4] or y[9]>total_visible/2:continue
  if x[2]>1e-6 and np.expm1(x[0])<=2 and not(depth[k]<z and y[9]<total_visible/2<x[9]):continue
  choices.append(k)
 if not choices:return None,None
 k=min(choices,key=lambda k:X[k,0]);return k,'dominant_supported_surface_recovery'
