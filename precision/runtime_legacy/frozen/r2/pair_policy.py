"""Separate parallel layers; intersect facets independently, never average them."""
import math
import numpy as np

def decide(q,angle=10,ratio=.4,preserve=1.):
    T=q['T'];base=q['base'];candidates=q['candidates']
    flat=[c for c in candidates if c['count']>=12 and c['sectors']>=4 and c['mass']>=.04]
    top=max((c['lateral_score'] for c in flat),default=0)
    strong=[c for c in flat if c['lateral_score']>=ratio*top]
    pairs=[]
    for i,a in enumerate(strong):
        for b in strong[i+1:]:
            a,b=sorted((a,b),key=lambda c:c['z'])
            gap=b['z']-a['z'];dot=abs(np.array(a['normal'])@b['normal'])
            if gap<=max(2*T,2*(a['spread']+b['spread'])) or dot<math.cos(math.radians(angle)):continue
            sa,sb=set(a['source_ids']),set(b['source_ids'])
            if len(sa&sb)/max(1,min(len(sa),len(sb)))>.15 or a['visible']<.02:continue
            pairs.append((min(a['lateral_score'],b['lateral_score']),a,b))
    if not pairs:return base,dict(rule='iniziale_senza_strati_paralleli_distinti',pairs=0)
    best=max(s for s,a,b in pairs)
    _,a,b=min((p for p in pairs if p[0]>=.65*best),key=lambda p:p[1]['z'])
    z=a['z'];gap=b['z']-a['z']
    if abs(z-base)<=min(preserve*T,gap/4):z=base
    return z,dict(rule='primo_strato_parallelo',pairs=len(pairs),front=a['z'],back=b['z'],gap=gap,
                  spread=a['spread'],normal=a['normal'],source_ids=a['source_ids'],sectors=a['sectors'])

def diagnostics(q,z):
    """Feature hypotheses only: they cannot replace the selected first stratum."""
    T=q['T'];facets=[c for c in q['candidates'] if abs(c['z']-z)<=T and c['visible']>=.02]
    normals=[]
    for c in sorted(facets,key=lambda c:-c['lateral_score']):
        if all(abs(np.array(c['normal'])@n)<math.cos(math.radians(25)) for n in normals):normals.append(c['normal'])
    return dict(orientation_families=len(normals),feature_hint='multi_faccetta' if len(normals)>1 else 'singola_o_non_risolta')
