"""GS-only local surface estimation, in the coordinate frame of one fixed ray.

The four neighbourhoods are prefixes of the same full-tree query at each
proposal. All fits represent depth as a function of two transverse coordinates,
so the intercept is the exact ray intersection. The historical answer is kept
separately and is also the conservative fallback.
"""
import numpy as np
from pixel_evidence import rotation

SCALES = (12, 24, 36, 64)
FAMILIES = ('plane', 'quadratic', 'piecewise')


def proposals(a, context, scales):
    base = context['base']
    values = [base['depth'], base.get('previous_depth', base['depth']), float(a['base'])]
    if scales is not None:
        values.extend(scales['depths'])
    values.extend(c['z'] for c in context.get('candidates', []))
    return list(dict.fromkeys(float(z) for z in values if np.isfinite(z) and z > 0))


def gather(scene, a, context, meta=None, scales=None):
    """Read global IDs from the complete scene. Never take a KNN of a click cache."""
    source = (meta or {}).get('source_ids')
    tree = (meta or {}).get('neighbours', scene.tree)
    if source is None:
        source = []
        for p in a['pts']:
            d, ids = tree.query(p, 1)
            if d[0] > max(1e-7, float(a['T'])*1e-4):
                raise ValueError('Recorded geometry does not match the source frame')
            source.append(ids[0])
    source = np.asarray(source, dtype=np.int64)
    order = np.argsort(source, kind='stable')
    lookup = source[order]
    fields = scene.fields
    rot = [fields.index('rot_'+str(i)) for i in range(4)]
    scaling = [fields.index('scale_'+str(i)) for i in range(3)]
    result = []
    for z in proposals(a, context, scales):
        distances, ids = tree.query(a['C']+z*a['r'], 64)
        idx = np.lexsort((ids, distances))
        ids, distances = ids[idx], distances[idx]
        raw = np.asarray(scene.table[ids], dtype=np.float64)
        axes = rotation(raw[:, rot])*np.exp(raw[:, scaling])[:, None, :]
        loc = np.searchsorted(lookup, ids)
        ok = loc < len(lookup)
        ok[ok] &= lookup[loc[ok]] == ids[ok]
        visible = np.zeros((64, a['visible'].shape[1]))
        alpha = np.zeros_like(visible)
        visible[ok] = a['visible'][order[loc[ok]]]
        alpha[ok] = a['alpha'][order[loc[ok]]]
        result.append(dict(z=z, ids=ids, distances=distances, points=raw[:, :3],
                           opacity=1/(1+np.exp(-np.clip(raw[:, fields.index('opacity')], -80, 80))),
                           cov=axes@axes.transpose(0, 2, 1), visible=visible, alpha=alpha))
    return result


def _frame(r):
    axis = np.eye(3)[np.argmin(abs(r))]
    u = np.cross(axis, r)
    u /= np.linalg.norm(u)
    return np.stack((u, np.cross(r, u)), axis=1)


def _regression(A, y, weights, floor):
    # Coordinate columns have unit patch radius. SVD also guards numerical rank.
    w = weights
    for iteration in range(3):
        sw = np.sqrt(w)
        coef, _, rank, singular = np.linalg.lstsq(A*sw[:, None], y*sw, rcond=1e-8)
        if rank != A.shape[1] or singular[-1] < .0003*singular[0]:
            return None
        residual = y-A@coef
        if iteration < 2:
            mad = np.median(np.abs(residual))
            w = weights*np.minimum(1, max(floor, 1.75*mad)/np.maximum(np.abs(residual), 1e-15))
    return coef, residual, w


def _fit(A, y, w, radius, T, k, family, held, piece=None):
    if len(y[~held]) < A.shape[1]+2:
        return None
    fit = _regression(A[~held], y[~held], w[~held], .06*T)
    if fit is None:
        return None
    h = fit[0]
    held_err = np.abs(y[held]-A[held]@h)
    cv = float(np.average(held_err, weights=w[held]))
    fit = _regression(A, y, w, .06*T)
    if fit is None:
        return None
    coef, residual, robust = fit
    effective = float(robust.sum()**2/(robust@robust))
    if effective < max(6., A.shape[1]+1):
        return None
    intercept = float(coef[0])
    slopes = coef[1:3].copy()
    if piece is not None:
        axis, offset, t = piece
        if np.any([np.count_nonzero((t > offset) == side) < max(4, len(y)//6) for side in (True, False)]):
            return None
        if offset < 0:
            intercept -= offset*coef[3]
            slopes += axis*coef[3]
    incidence = float(1/np.sqrt(1+(slopes@slopes)/radius**2))
    if incidence < .22 or abs(intercept) > min(2*T, .9*radius):
        return None
    # Penalise extra parameters in both the validation score and scale arbitration.
    rms = float(np.sqrt(np.average(residual**2, weights=robust)))
    confidence_cost = .035*T*(A.shape[1]-3)*np.sqrt(24/k)
    score = cv + .2*rms + confidence_cost
    return dict(offset=intercept, residual_m=rms, validation_m=cv, score_m=score,
                incidence=incidence, effective_support=effective, k=k, family=family,
                normal_ray_frame=(np.r_[-slopes/radius, 1.]*incidence).tolist())


def _scale_fits(xy, y, distance, opacity, visible, T, k, complex_fits, exhaustive):
    xy, y = xy[:k], y[:k]
    radius = max(float(np.max(np.linalg.norm(xy, axis=1))), T*1e-5)
    xy = xy/radius
    # Do not extrapolate across an empty half-plane or from a near-linear patch.
    spatial = np.linalg.eigvalsh(np.cov(xy.T, bias=True))
    if spatial[0] <= max(.0004, .015*spatial[1]):
        return {}
    angles = np.sort(np.arctan2(xy[:, 1], xy[:, 0]))
    if np.max(np.diff(np.r_[angles, angles[0]+2*np.pi])) > np.pi+.04:
        return {}
    w = np.maximum(.01, opacity[:k])/(1+(distance[:k]/max(T/8, np.median(distance[:k])))**2)
    w *= 1+np.minimum(1., visible[:k].sum(axis=1))
    held = np.arange(k) % 4 == 2
    A = np.column_stack((np.ones(k), xy))
    fits = {}
    p = _fit(A, y, w, radius, T, k, 'plane', held)
    if p is not None:
        fits['plane'] = p
    if not complex_fits or (not exhaustive and p and p['score_m'] < .055*T):
        return fits
    # Curvature in two transverse dimensions plus a mixed term (six parameters).
    x, v = xy.T
    quadratic = np.column_stack((A, x*x, x*v, v*v))
    q = _fit(quadratic, y, w, radius, T, k, 'quadratic', held)
    if q:
        fits['quadratic'] = q
    # A continuous two-plane surface, with the ray assigned by the signed
    # distance to the shared fold. Axis candidates are estimated on training
    # positions only, without seeing held-out depths.
    _, V = np.linalg.eigh(np.cov(xy[~held].T))
    axes = [V[:, 0], V[:, 1], (V[:, 0]+V[:, 1])/np.sqrt(2), (V[:, 0]-V[:, 1])/np.sqrt(2)]
    directions = [(axis,False) for axis in axes]
    train_coef = np.linalg.lstsq(quadratic[~held], y[~held], rcond=1e-8)[0]
    curvature, directions_q = np.linalg.eigh([[2*train_coef[3],train_coef[4]],
                                              [train_coef[4],2*train_coef[5]]])
    fold_axis = directions_q[:,np.argmax(abs(curvature))]
    directions.extend(((fold_axis,True),(fold_axis,False)))
    for axis, through_ray in directions:
        axis = axis if axis[np.argmax(abs(axis))] >= 0 else -axis
        t = xy@axis
        offset = 0. if through_ray else float(np.median(t[~held]))
        piece = _fit(np.column_stack((A, np.maximum(0, t-offset))), y, w, radius, T, k,
                     'piecewise', held, (axis, offset, t))
        if piece:
            piece['components'] = 2
            piece['partition'] = 'continuous_fold'
            piece['score_m'] += .05*T # searching four split directions
            if piece['score_m'] < fits.get('piecewise', {}).get('score_m', np.inf):
                fits['piecewise'] = piece
    # Parallel or discontinuous layers need an independently supported choice.
    # Fit and compare two planes only when the training residuals contain a
    # resolved gap. Held-out points are assigned using the trained boundary.
    if k >= 24:
        training = ~held
        coarse = _regression(A[training], y[training], w[training], .06*T)
        if coarse is not None:
            residual = y-A@coarse[0]
            ordered = np.sort(residual[training])
            minimum = max(5, len(ordered)//5)
            gaps = np.diff(ordered)
            split = minimum-1+int(np.argmax(gaps[minimum-1:len(ordered)-minimum]))
            if gaps[split] > .4*T:
                boundary = (ordered[split]+ordered[split+1])/2
                sides = residual > boundary
                clouds = []
                for side in (False, True):
                    mask = sides == side
                    if np.count_nonzero(mask & held) < 2:
                        break
                    part = _fit(A[mask], y[mask], w[mask], radius, T, k, 'piecewise', held[mask])
                    if part is None:
                        break
                    clouds.append((part, float(visible[:k][mask].sum())))
                if len(clouds) == 2:
                    ordered_parts = sorted(clouds, key=lambda x:abs(x[0]['offset']))
                    (part, mass), (other, other_mass) = ordered_parts
                    if (abs(part['offset'])+.33*T < abs(other['offset']) and
                            mass > .02 and mass > 1.5*other_mass):
                        part.update(components=2, partition='separated_layers', selected_visible_mass=mass,
                                    competing_visible_mass=other_mass, other_offset=other['offset'])
                        part['score_m'] = .5*(part['score_m']+other['score_m'])+.15*T
                        if part['score_m'] < fits.get('piecewise', {}).get('score_m', np.inf):
                            fits['piecewise'] = part
    return fits


def _aggregate(by_k, allowed, family, T, z):
    fits = [by_k[k][family] for k in allowed if family in by_k[k]]
    if len(fits) < 2 or max(s['k'] for s in fits) < 36:
        return None
    depth = z+float(np.median([s['offset'] for s in fits]))
    spread = float(np.ptp([s['offset'] for s in fits]))
    normals = np.array([s['normal_ray_frame'] for s in fits])
    similarity = float(np.min(normals@normals.T))
    if spread > .8*T or similarity < .78:
        return None
    residual = float(np.median([s['residual_m'] for s in fits]))
    score = float(np.median([s['score_m'] for s in fits]))+.55*spread
    if score > 1.6*T or residual > 1.5*T:
        return None
    return dict(depth=depth, score_m=score, stability_m=spread, residual_m=residual,
                incidence=min(s['incidence'] for s in fits), normal_consistency=similarity,
                effective_support=min(s['effective_support'] for s in fits), scales=fits)


def _prepare(a, context, candidates, complex_fits, exhaustive=False):
    C, r, T = np.asarray(a['C'], float), np.asarray(a['r'], float), float(a['T'])
    if not np.isfinite(T) or T <= 0 or abs(np.linalg.norm(r)-1) > 1e-8:
        raise ValueError('Positive T and a finite unit ray are required')
    base = float(context['base']['depth'])
    axes = _frame(r)
    prepared = []
    for c in candidates:
        z = float(c['z'])
        # Triangle inequality: every fit is capped at 2T from its candidate,
        # while every accepted depth lies within 1.25T of the historical layer.
        # Their closed intervals are disjoint beyond 3.25T, including for any
        # median of the bounded scale intersections.
        if abs(z-base) > 3.25*T:
            continue
        pts = np.asarray(c['points'], float)
        if pts.shape != (64, 3) or len(np.unique(c['ids'])) != 64:
            raise ValueError('Each proposal needs exactly 64 distinct full-cloud centres')
        delta = pts-(C+z*r)
        distance = np.linalg.norm(delta, axis=1)
        if np.any(np.diff(distance) < -max(1e-9, 1e-6*T)):
            raise ValueError('Centres are not sorted by distance to this candidate')
        xy, y = delta@axes, delta@r
        by_k = {k:_scale_fits(xy, y, distance, np.asarray(c['opacity']),
                              np.asarray(c['visible']), T, k, complex_fits, exhaustive) for k in SCALES}
        prepared.append((z, by_k))
    return C, r, T, base, prepared


def _select(data, context, candidates, family, scales):
    C, r, T, base, prepared = data
    options = []
    for z, fits in prepared:
        plane = _aggregate(fits, scales, 'plane', T, z)
        models = FAMILIES if family == 'adaptive' else (family,)
        for model in models:
            usable = scales
            if family == 'adaptive' and model != 'plane':
                usable = tuple(k for k in scales if not fits[k].get('plane') or fits[k]['plane']['score_m'] >= .055*T)
            fit = plane if model == 'plane' else _aggregate(fits, usable, model, T, z)
            if fit is None or abs(fit['depth']-base) > 1.25*T:
                continue
            if model != 'plane' and family == 'adaptive':
                if plane and (fit['score_m'] > .78*plane['score_m'] or plane['score_m']-fit['score_m'] < .08*T):
                    continue
                if plane is None and (fit['score_m'] > .45*T or fit['stability_m'] > .35*T):
                    continue
            penalty = .12*abs(z-base)+.12*abs(fit['depth']-base)
            options.append((fit['score_m']+penalty, model, fit, z))
    options.sort(key=lambda item:item[0])
    collision = bool(options and any(abs(o[2]['depth']-options[0][2]['depth']) > .7*T and
                                     o[0]-options[0][0] < .15*T for o in options[1:]))
    locked = context['base'].get('rule') == 'preserve_R5_anterior_lock'
    ambiguity = collision or bool(context.get('r3', {}).get('layer_ambiguity'))
    rule = 'historical_layer_lock' if locked else 'ambiguous_depth' if ambiguity else 'insufficient_local_support'
    score, model, best, anchor = options[0] if options else (None, 'frozen', None, base)
    fallback = locked or ambiguity or best is None
    depth = base if fallback else best['depth']
    if fallback:
        model = 'frozen'
    else:
        rule = 'stable_'+model+'_intersection'
    indicators = dict(geometry={'plane':'planar','quadratic':'curved','piecewise':'edge','frozen':'unsupported'}[model],
                      candidate_count=len(candidates), evaluated_candidates=len(prepared), anchor_depth=anchor,
                      unreachable_candidates=[float(c['z']) for c in candidates if abs(c['z']-base)>3.25*T],
                      fit_reach_m=2*T, layer_retention_radius_m=1.25*T,
                      requested_scales=list(scales), depth_ambiguity=ambiguity, fallback=fallback)
    for key in ('residual_m','stability_m','incidence','effective_support','normal_consistency','scales'):
        indicators[key] = best[key] if best else ([] if key=='scales' else None)
    hazard = None if best is None else float(max(best['residual_m'],best['stability_m'],best['score_m']))
    warning = ambiguity or best is None or (hazard is not None and hazard > T)
    reasons = []
    if ambiguity: reasons.append('Competing ray depths or overlapping visible layers')
    if best is None: reasons.append('Insufficient well-conditioned multiscale support')
    elif hazard > T: reasons.append('Fit residual or scale disagreement exceeds T')
    if locked: reasons.append('Historical anterior surface lock retained')
    indicators.update(selection_score=score,fit_score=None if best is None else best['score_m'],pre_fallback_depth=None if best is None else best['depth'],indicator_m=hazard, warning=warning, warning_text='. '.join(reasons),
                      internal_precision_m=hazard, reliability_score=None)
    return dict(depth=float(depth),xyz=(C+depth*r).tolist(),model=model,rule=rule,
                diagnostics=indicators,accuracy_certified=False)


def pick_dual(a, context, candidates, mode='compare'):
    if mode not in ('plane','adaptive','compare'):
        raise ValueError('Unsupported fit mode')
    data = _prepare(a, context, candidates, mode != 'plane')
    C, r, T, base, _ = data
    historical = dict(context['base'], xyz=(C+base*r).tolist(), model='historical_R6b', diagnostics={})
    plane = _select(data, context, candidates, 'plane', SCALES)
    adaptive = None if mode=='plane' else _select(data, context, candidates, 'adaptive', SCALES)
    return dict(plane=plane, adaptive=adaptive, frozen=historical, ray=dict(C=C.tolist(),r=r.tolist()),
                disagreement=None if adaptive is None else abs(plane['depth']-adaptive['depth']), T=T)


def pick_ablation(a, context, candidates):
    data = _prepare(a, context, candidates, True, exhaustive=True)
    return {family+'_'+str(len(scales)):_select(data,context,candidates,family,scales)
            for family in (*FAMILIES,'adaptive') for scales in ((12,36,64), SCALES)}
