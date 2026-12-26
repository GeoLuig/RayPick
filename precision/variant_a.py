"""First fixed curvature adjustment: identical support, spatial validation; GS-only."""
def pick(a,context,geometry,previous):
 z=float(previous['depth']);T=float(a['T']);out=dict(depth=z,changed=False,reason='retain_R15')
 if previous.get('protected',False):out['reason']='preserve_prior_correction';return out
 candidates=[q for q in geometry['candidates'] if q['eligible'] and abs(z-q['original_depth'])<=T/4 and abs(q['plane_depth']-q['original_depth'])<=T/2]
 if not candidates:return out
 q=min(candidates,key=lambda q:(q['cv_ratio'],q['quad_stability_T']))
 delta=q['quad_depth']-q['plane_depth']
 return dict(depth=z+delta,changed=abs(delta)>T*1e-10,reason='spatially_validated_curvature',index=q['index'],delta_T=delta/T,cv_ratio=q['cv_ratio'],stability_T=q['quad_stability_T'])
