"""Audit an update using independent ray-shape support and local geometry.

The first-layer guard returns an actual patch and verifies that it contributes
at the ray intersection, instead of treating a dense parallel plane as evidence.
"""
import numpy as np
from frozen.strata_guard_fast import detect

def decide(a,h,mode='audited'):
    T=float(a['T']);base=float(a['base']);r3=h['r3'];z=r3['depth'];cs=h['candidates'];qb=h['base_quality'];qs=h['shape_quality'];reasons=[]
    source=min(cs,key=lambda c:abs(c['z']-z)) if cs else None
    if mode!='layer_only' and source is not None and abs(z-base)>1e-10:
        q=source['quality']
        if r3['guard']['parallel_overlap']:
            if qb['n']>=2 and q['n']>=2 and q['score']>2*max(qb['score'],T/2):
                z=base;reasons.append('reject_extrapolated_patch')
            elif abs(z-base)<=2*T and source['effective']<2 and ((q['n']==0 and qb['n']==0) or (z>base and qb['score']<2*T)):
                z=base+np.clip(z-base,-T/2,T/2);reasons.append('limit_unsupported_small_update')
        elif r3['shape_stable'] and qb['n']>=2 and qs['n']>=2 and qs['score']>qb['score'] and abs(z-base)>2*T:
            z=base;reasons.append('reject_shape_without_geometric_confirmation')
    branch=h['branch'];lock=None
    if mode!='audit_only' and branch and branch['boundary'] is not None and z>branch['boundary']+T/4:
        top=max((c['lateral_score'] for c in cs),default=0)
        first=[c for c in cs if c['count']>=12 and c['sectors']>=4 and c['visible']>=.1 and c['shape_visible']>=.1 and c['effective']>=2
               and c['pixel_min']>=.02 and c['lateral_score']>=.25*top and branch['lo']-T<=c['z']<=min(branch['hi']+T,branch['boundary']) and c['z']<z-2*T]
        first.sort(key=lambda c:-(c['lateral_score']*c['shape_visible']/(1+(c['spread']/T)**2)))
        for c in first:
            guard=detect(a,cs,c['z'])
            if guard['parallel_overlap'] or (r3['guard']['parallel_overlap'] and source is not None and c['shape_visible']>2*source['shape_visible'] and z-c['z']>2*T):
                z=c['z'];lock=dict(front=z,back_gap=guard['gap'],effective=c['effective'],shape_visible=c['shape_visible']);reasons.append('visible_supported_anterior_patch')
                shape=r3['shape_depth']
                if r3['shape_stable'] and abs(shape-z)<=T and shape<=branch['boundary']:z=shape;reasons.append('shape_same_anterior_patch')
                break
    return float(z),dict(rule=reasons or ['retain_previous_consensus'],lock=lock)
