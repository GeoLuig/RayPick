"""Crossed A/B/C/D ablation using the same conservative live selector.

A = plane, B = plane with optional quadratic, C = plane with optional pair of
planes, D = full adaptive. Pure-family outputs, if requested, are supplementary.
"""
from dual_r7 import SCALES, _prepare, _select


def pick_ablation(a, context, candidates, include_pure=False):
    data = _prepare(a, context, candidates, True, exhaustive=True)
    result = {}
    for key, families in (('plane', ('plane',)),
                          ('plane_quadratic', ('plane','quadratic')),
                          ('plane_piecewise', ('plane','piecewise')),
                          ('adaptive', ('plane','quadratic','piecewise'))):
        narrowed = [(z, {k:{name:q for name,q in fits.items() if name in families}
                         for k,fits in by_k.items()}) for z,by_k in data[-1]]
        available = (*data[:-1], narrowed)
        for scales in ((12,36,64), SCALES):
            result[key+'_'+str(len(scales))] = _select(available,context,candidates,
                                                      'plane' if key=='plane' else 'adaptive',scales)
    if include_pure:
        for name in ('quadratic','piecewise'):
            for scales in ((12,36,64), SCALES):
                result['pure_'+name+'_'+str(len(scales))] = _select(data,context,candidates,name,scales)
    return result
