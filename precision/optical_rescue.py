"""Development-only alternate-layer experiment using GS evidence and an R18 proposal.

Pass the same exact full-tree neighbourhoods to both models. If needed, include
the R18 proposal in the shared list before gathering. Neither the production
selector nor the retained historical R6b depth is modified by this module.
"""
import numpy as np
from dual_r7 import pick_dual


def _evidence(a, candidate):
    C,r,T = np.asarray(a['C']),np.asarray(a['r']),float(a['T'])
    z = float(candidate['z'])
    delta = np.asarray(candidate['points'])-C
    cov = np.asarray(candidate['cov'])
    values,axes = np.linalg.eigh(cov)
    inv = (axes/np.maximum(values,1e-24)[:,None,:])@axes.transpose(0,2,1)
    projected = inv@r
    curvature = projected@r
    mu = np.einsum('ij,ij->i',projected,delta)/curvature
    width = np.maximum(T/6,1/np.sqrt(curvature))
    visible = np.asarray(candidate['visible'])
    attenuation = np.exp(-.5*((mu-z)/width)**2)
    weights = visible*attenuation[:,None]
    per_pixel = weights.sum(axis=0)
    w = weights.mean(axis=1)
    return per_pixel, float(w.sum()**2/max(w@w,1e-30))


def rescue(a, context, candidates, r18, branch=None, primary=None):
    primary = primary or pick_dual(a,context,candidates,'compare')
    out = dict(plane=primary['plane'],adaptive=primary['adaptive'],frozen=primary['frozen'],
               used=dict(plane=False,adaptive=False),gate='retain_current_layer')
    T = float(a['T'])
    base = float(context['base']['depth'])
    target = float(r18['depth'] if isinstance(r18,dict) else r18)
    if not np.isfinite(target) or target<=0 or abs(target-base)<=1.25*T:
        return out
    if context['base'].get('rule')=='preserve_R5_anterior_lock' or context.get('r3',{}).get('guard',{}).get('parallel_overlap'):
        out['gate']='retain_protected_front'
        return out
    original = min(candidates,key=lambda c:abs(c['z']-base))
    other = min(candidates,key=lambda c:abs(c['z']-target))
    if abs(other['z']-target)>T/2:
        out['gate']='no_corresponding_shared_neighbourhood'
        return out
    foreground,eff_old=_evidence(a,original)
    support,eff_new=_evidence(a,other)
    out['optical']=dict(original=foreground.tolist(),proposed=support.tolist(),
                        original_effective=eff_old,proposed_effective=eff_new,r18_depth=target,anchor=other['z'])
    corroboration=(support>.025)&(support>1.35*foreground)
    if np.count_nonzero(corroboration)<3 or eff_new<2 or support[0]<.025:
        out['gate']='insufficient_independent_render_support'
        return out
    # A later anchor beyond the end of a visible, substantial first branch
    # requires corroboration on all five pixels and significantly stronger mass.
    if (branch and target>base and branch.get('boundary') is not None and
        target>branch['boundary'] and branch.get('mass',0)>=.10 and
        (not corroboration.all() or support.mean()<2*foreground.mean())):
        out['gate']='occlusion_boundary'
        return out
    # This copy is only the fitting window for the alternate hypothesis. The
    # original historical result remains the fallback and is returned separately.
    other_context=dict(context,base=dict(context['base'],depth=float(other['z'])))
    alternative=pick_dual(a,other_context,candidates,'compare')
    for name in ('plane','adaptive'):
        proposed=alternative[name]
        diag=proposed['diagnostics']
        if (not diag['fallback'] and diag['stability_m']<=.6*T and diag['indicator_m']<=T and
            diag['effective_support']>=8 and abs(proposed['depth']-target)<=T):
            out[name]=dict(proposed,rule='experimental_optically_supported_R18_layer')
            out['used'][name]=True
    out['gate']='supported_R18_layer' if any(out['used'].values()) else 'unstable_alternative_fit'
    return out
