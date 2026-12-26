"""R6b: same-surface retention and multiscale/visible-support arbitration.
All distances derive from user T. No dataset ID, reference cloud or labels.
"""
import numpy as np
def decide(q):
    T=q['T'];z=q['depths']['r5'];base=q['depths']['base'];r3=q['r3'];b=q['branch'] if 'branch' in q else None
    if q['r5_info']['lock']:return z,'preserve_R5_anterior_lock'
    sc=q['scales'];cur=sc[3];cs=q['candidates'];src=min(cs,key=lambda c:abs(c['z']-z)) if cs else None
    if r3['shape_stable'] and z-base>2*T and sc[1]['n']==3 and sc[1]['score']<T and cur['n']<2 and cur['score']>=.5*sc[1]['score']:
        return base,'require_multiscale_shape_confirmation'
    if (r3['guard']['parallel_overlap'] and src and r3['shape_stable'] and -5*T<z-base<-2*T
        and src['effective']<2 and src['shape_visible']<.1 and cur['score']>2*T
        and cur['n']>=2 and cur['plane_range']>2*T and sc[1]['n']==0):
        return float(base+np.clip(z-base,-T/2,T/2)),'limit_inconsistent_edge_extrapolation'
    if abs(z-base)>1e-8:return z,'retain_R5'
    choices=[]
    for s in (sc[0],sc[2]):
        if abs(s['z']-z)<T/2:continue
        if s['z']>z and (cur['mass']>=.1 or cur['effective']>=2):continue
        if s['n']>=2 and s['score']<.5*cur['score'] and s['mass']>=.02:choices.append(s)
    if choices:return min(choices,key=lambda s:s['score'])['z'],'recover_stable_initialization'
    if r3['guard']['parallel_overlap']:return z,'retain_R5'
    small=sc[0]
    if (2*T<z-small['z']<10*T and cur['score']>2*T and cur['effective']<2 and cur['mass']<.1
        and small['n']>=2 and (small['score']<cur['score'] or small['plane_range']<min(T/2,cur['plane_range']))):
        return small['z'],'reject_unsupported_initial_drift'
    for s in (sc[0],sc[2]):
        if s['z']>z+5*T and cur['mass']<.1 and cur['effective']<2 and s['mass']>=.1 and s['effective']>=4:
            return s['z'],'recover_distributed_visible_support'
    if (b and b['mass']>=.1 and b['boundary'] is not None and 2*T<z-small['z']<10*T
        and cur['mass']<.1 and cur['effective']<3 and cur['score']>2*T and small['n']==3
        and abs(small['z']-b['seed'])<T/2 and small['plane_range']<T):
        return small['z'],'retain_significant_first_group'
    if b and b['next'] is not None and b['mass']<.08 and cur['mass']<.08 and cur['effective']<1.5:
        for s in (sc[0],sc[2]):
            if s['z']>z+5*T and abs(s['z']-b['next'])<T/2 and s['mass']>cur['mass'] and s['effective']>1.5*cur['effective']:
                return s['z'],'replace_disconnected_weak_optical_component'
    return z,'retain_R5'
