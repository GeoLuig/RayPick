"""Experimental first supported layer. No E57, dataset or duplication labels."""
from .density import solve as extract
from .pair_policy import decide,diagnostics

def select(data,branch,mode='ellipsoids'):
    base=float(data['base']);T=float(data['T'])
    _,info=extract(data,branch,mode,.65,dict(debug=True,min_points=8,min_sectors=2,min_optical=.02))
    candidates=info.pop('candidates',[])
    flat=[c for c in candidates if c['count']>=12 and c['sectors']>=4 and c['mass']>=.04]
    top=max((c['lateral_score'] for c in flat),default=0)
    good=[c for c in flat if c['lateral_score']>=.65*top and c['visible']>=.02]
    q=dict(T=T,base=base,candidates=candidates)
    alternative,pair_info=decide(q,angle=10,ratio=.65,preserve=1.)
    if good:
        chosen=min(good,key=lambda c:c['z']);z=chosen['z']
        if abs(z-base)<T/2:z=base
        info=dict(chosen,rule='primo_strato_sostenuto')
    else:z=base;info=dict(rule='ripiego_iniziale_supporto_non_risolto')
    info.update(diagnostics(q,z),candidate_count=len(candidates),parallel_pairs=pair_info['pairs'],
                change_from_base=float(z-base),accuracy_certified=False)
    # Feature hypotheses can describe the chosen layer, but never move to a rear layer.
    return float(z),info,float(alternative)
