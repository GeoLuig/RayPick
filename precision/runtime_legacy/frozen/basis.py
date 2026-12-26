"""Research API: user supplies T only; all metric bands derive from T.

Evidence: C, unit r, GS centres/covariances/opacities, native pixel contributions,
and the T-normalized initial estimate. E57 and dataset identifiers are not accepted.
"""
import numpy as np
from .r2.density import solve as extract
from .r2.pair_policy import diagnostics
from .shape_depth import solve as shape_solve
from .strata_guard_fast import detect
from .adaptive_shape import quality

def basis(evidence,branch=None):
    a=evidence;T=float(a['T']);base=float(a['base'])
    if not np.isfinite(T) or T<=0:raise ValueError('T must be positive and expressed in metres')
    _,detail=extract(a,branch,'ellipsoids',.65,dict(debug=True,min_points=8,min_sectors=2,min_optical=.02))
    candidates=detail.get('candidates',[])
    flat=[c for c in candidates if c['count']>=12 and c['sectors']>=4 and c['mass']>=.04]
    top=max((c['lateral_score'] for c in flat),default=0)
    good=[c for c in flat if c['lateral_score']>=.65*top and c['visible']>=.02]
    if good:
        first=min(good,key=lambda c:c['z']);front=first['z']
        if abs(front-base)<T/2:front=base
    else:first=None;front=base
    shape,sh=shape_solve(a)
    stable=sh['rule']=='first_shape_mode' and sh['support']>=6 and sh['mass']>=.15 and sh['spread']<=T and sh.get('pixel_range',10*T)<=T
    guard=detect(a,candidates,front)
    if guard['parallel_overlap']:z=front;rule='strato_anteriore_con_impronta_comune'
    elif stable:z=shape;rule='forma_coerente_sul_raggio'
    else:z=base;rule='stima_iniziale_non_confermata_dalla_forma'
    q=quality(a,z);families=diagnostics(dict(candidates=candidates,T=T,base=base),z)
    ambiguity=bool(first and z>front+2*T and first['visible']>=.05)
    # Exploratory geometry-based indication, not a calibrated accuracy guarantee.
    warning=bool(ambiguity or q['score']>2*T)
    result = dict(depth=float(z),xyz=(a['C']+z*a['r']).tolist(),T=T,acceptable=2*T,separation=5*T,
                rule=rule,warning=warning,layer_ambiguity=ambiguity,geometric_indicator_m=q['score'],
                shape_stable=stable,shape_depth=shape,front_depth=float(front),shape=sh,guard=guard,
                **families,accuracy_certified=False)

    return result,candidates,q
