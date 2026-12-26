"""GS-only decision on a shared operational depth and shared nested surface fits."""
import time
import numpy as np
from picker_r17_final import pick as operational_pick
from frozen.adaptive_shape import quality
from rc4_fitting import _prepare, _complex_scale_fits
from dual_r7 import _select, SCALES


def anchor_context(a, context, branch, payload):
    operational = context['operational_context']
    saved = context['operational_scales']
    scales = None if saved is None else {k:np.asarray(v) for k,v in saved.items()}
    anchor = operational_pick(a, operational, branch, scales, None, payload)
    base = dict(context['base'], depth=anchor['depth'])
    proposals = list(context['candidates']) + [dict(z=context['base']['depth'])]
    return dict(base=base, r3=context['r3'], candidates=proposals), anchor


def visible_vote(a, old, proposed):
    """Compare the two intersections against the same five pixel contribution lists."""
    observed = np.asarray(a['native_depth'])
    T = float(a['T'])
    region = (observed >= min(old,proposed)-2*T) & (observed <= max(old,proposed)+2*T)
    weights = np.asarray(a['visible'])[region]
    delta = np.abs(observed[region]-old) - np.abs(observed[region]-proposed)
    mass = np.sum(weights,axis=0)
    gains = np.divide(delta@weights, mass, out=np.zeros_like(mass), where=mass>0)
    usable = mass >= .05
    return dict(mass=mass.tolist(), gain_T=(gains/T).tolist(),
                agreement=bool(usable[0] and gains[0]>0 and np.count_nonzero(usable[1:] & (gains[1:]>0))>=3))


def pick_guarded(a, context, fit_context, anchor, candidates, mode='compare', scales=SCALES, audit=False, progress=None):
    if mode not in ('compare','plane','adaptive'):raise ValueError('Unknown R7 mode')
    calculation_start=time.perf_counter()
    pending = []
    data = _prepare(a,fit_context,candidates,mode!='plane',pending=pending)
    C,r,T,z,prepared = data
    shared_fit_ms=1000*(time.perf_counter()-calculation_start)
    before = float(context['base']['depth'])
    frozen = dict(context['base'],xyz=(C+before*r).tolist(),model='historical_R6b',diagnostics={})
    g=quality(a,z)
    old_warning=bool(g['score']>2*T and (g['n']<2 or abs(z-float(a['centre_depth']))>2*T))
    result = dict(frozen=frozen,ray=dict(C=C.tolist(),r=r.tolist()),T=T,adaptive=None,
                  r18_anchor=dict(anchor,warning=old_warning))
    optical_votes={}
    adaptive_fit_ms = 0.
    for family in (('plane',) if mode=='plane' else ('plane','adaptive')):
        if family == 'adaptive':
            extra_start = time.perf_counter()
            for args in pending:
                _complex_scale_fits(*args)
            adaptive_fit_ms = 1000*(time.perf_counter()-extra_start)
        selection_start=time.perf_counter()
        choice = _select(data,fit_context,candidates,family,scales)
        d = choice['diagnostics']
        proposed = choice['depth']
        if proposed not in optical_votes:
            optical_votes[proposed]=visible_vote(a,z,proposed)
        votes = optical_votes[proposed]
        d.update(proposed_depth=proposed, proposed_model=choice['model'], proposed_rule=choice['rule'],
                 reference_depth=z, historical_frozen_depth=before, operational_rule=anchor['rule'],
                 proposed_shift_T=(proposed-z)/T, optical_vote=votes, proposal_warning=d['warning'],
                 active_scales=list(scales),precision_scope='Local surface proposal',operational_warning=old_warning)
        reason = None
        if d['fallback']: reason='Local fits give insufficient or ambiguous support'
        elif len(d['scales']) != len(scales): reason='The proposed surface lacks support at one or more scales'
        elif d['effective_support']<8 or d['normal_consistency']<.90: reason='Weak support or inconsistent surface normals'
        elif abs(proposed-z) <= max(d['stability_m'],d['residual_m']): reason='Proposed displacement is within the local fit dispersion'
        elif not votes['agreement']: reason='The centre and adjacent optical samples do not corroborate this change'
        if reason is not None:
            choice.update(depth=z, xyz=(C+z*r).tolist(), model='operational_R18',rule='retain_operational_R18')
            d.update(decision_reason=reason, fallback=True,warning=old_warning,
                     warning_text='Historical geometric instability at the retained R18 depth' if old_warning else '',
                     geometry='historical R18',indicator_m=float(g['score']),internal_precision_m=float(g['score']),
                     precision_scope='Retained R18 depth')
        else:d['decision_reason']='Local surface change is supported across scales and optical samples'
        d['experimental_warning']=bool(d['warning'])
        d['warning']=old_warning
        d['warning_text']='Historical geometric instability at the operational depth' if old_warning else ''
        d['warning_policy']='Historical R18 optical-depth warning'
        d['shared_fit_ms']=shared_fit_ms
        d['method_selection_ms']=1000*(time.perf_counter()-selection_start)
        result[family]=choice
        if family == 'plane' and progress is not None:
            progress(result)
    result['fit_timing'] = dict(plane_preparation_and_fit_ms=shared_fit_ms,adaptive_extra_fit_ms=adaptive_fit_ms,
                                plane_selection_ms=result['plane']['diagnostics']['method_selection_ms'],
                                adaptive_selection_ms=result['adaptive']['diagnostics']['method_selection_ms'] if result['adaptive'] else None)
    result['disagreement']=None if result['adaptive'] is None else abs(result['adaptive']['depth']-result['plane']['depth'])
    if audit:result['fit_trials']=[dict(candidate_depth=depth,by_scale=by_scale) for depth,by_scale in prepared]
    return result
