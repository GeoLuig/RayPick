"""Accelerated R7 surface fits. Method selection and fallback use the frozen R7 reference.

The two central order statistics give the same absolute-residual median as NumPy
for the nonempty float64 vectors fitted here, including NaN propagation. Plane
training is reused for layer detection, and impossible folds are rejected before
regression. The original decision thresholds and IRLS iterations are preserved.
"""
import numpy as np
from rc4_native import fit as native_fit
from dual_r7 import SCALES, _frame, _select


def _median_magnitude(magnitude):
    # Match numpy.median's middle order statistics and NaN propagation for one
    # nonempty 1-D float64 vector. Keep the spatial order of magnitude for IRLS.
    ranked=magnitude.copy()
    upper=len(ranked)//2
    lower=(len(ranked)-1)//2
    ranked.partition((lower, upper, len(ranked)-1))
    if np.isnan(ranked[-1]):
        return ranked[-1]
    return ranked[upper] if lower==upper else (ranked[lower]+ranked[upper])/2


def _regression(A, y, weights, floor):
    solution = native_fit(A, y, weights, floor)
    if solution is not None:
        return solution
    # Coordinate columns have unit patch radius. SVD also guards numerical rank.
    w = weights
    for iteration in range(3):
        sw = np.sqrt(w)
        coef, _, rank, singular = np.linalg.lstsq(A*sw[:, None], y*sw, rcond=1e-8)
        if rank != A.shape[1] or singular[-1] < .0003*singular[0]:
            return None
        residual = y-A@coef
        if iteration < 2:
            magnitude = np.abs(residual)
            mad = _median_magnitude(magnitude)
            w = weights*np.minimum(1, max(floor, 1.75*mad)/np.maximum(magnitude, 1e-15))
    return coef, residual, w


def _fit(A, y, w, radius, T, k, family, held, piece=None, train_out=None, incumbent=None):
    if piece is not None:
        axis, offset, t = piece
        right=np.count_nonzero(t > offset)
        if min(right,len(y)-right) < max(4,len(y)//6):
            return None
    if len(y[~held]) < A.shape[1]+2:
        return None
    fit = _regression(A[~held], y[~held], w[~held], .06*T)
    if train_out is not None:
        train_out.append(fit)
    if fit is None:
        return None
    h = fit[0]
    held_err = np.abs(y[held]-A[held]@h)
    held_w = w[held]
    cv = float((held_err*held_w).sum()/held_w.sum())
    if incumbent is not None:
        penalty = .035*T*(A.shape[1]-3)*np.sqrt(24/k)
        # The omitted full-fit RMS is nonnegative. A fold can win only strictly below the incumbent.
        if (cv+penalty)+.05*T >= incumbent:
            return None
    fit = _regression(A, y, w, .06*T)
    if fit is None:
        return None
    coef, residual, robust = fit
    weight_sum=robust.sum()
    effective = float(weight_sum**2/(robust@robust))
    if effective < max(6., A.shape[1]+1):
        return None
    intercept = float(coef[0])
    slopes = coef[1:3].copy()
    if piece is not None:
        axis, offset, t = piece
        if offset < 0:
            intercept -= offset*coef[3]
            slopes += axis*coef[3]
    incidence = float(1/np.sqrt(1+(slopes@slopes)/radius**2))
    if incidence < .22 or abs(intercept) > min(2*T, .9*radius):
        return None
    # Penalise extra parameters in both the validation score and scale arbitration.
    rms = float(np.sqrt(((residual**2)*robust).sum()/weight_sum))
    confidence_cost = .035*T*(A.shape[1]-3)*np.sqrt(24/k)
    score = cv + .2*rms + confidence_cost
    return dict(offset=intercept, residual_m=rms, validation_m=cv, score_m=score,
                incidence=incidence, effective_support=effective, k=k, family=family,
                normal_ray_frame=(np.r_[-slopes/radius, 1.]*incidence).tolist())


def _scale_fits(xy, y, distance, opacity, visible, T, k, complex_fits, exhaustive, pending=None):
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
    training_fit=[]
    p = _fit(A, y, w, radius, T, k, 'plane', held, train_out=training_fit)
    if p is not None:
        fits['plane'] = p
    if not complex_fits or (not exhaustive and p and p['score_m'] < .055*T):
        return fits
    args = (fits, xy, y, w, visible, T, k, radius, A, held, training_fit)
    if pending is not None:
        pending.append(args)
    else:
        _complex_scale_fits(*args)
    return fits


def _complex_scale_fits(fits, xy, y, w, visible, T, k, radius, A, held, training_fit):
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
                     'piecewise', held, (axis, offset, t), incumbent=fits.get('piecewise', {}).get('score_m'))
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
        coarse = training_fit[0] if training_fit else None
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


def _prepare(a, context, candidates, complex_fits, exhaustive=False, pending=None):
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
                              np.asarray(c['visible']), T, k, complex_fits, exhaustive, pending) for k in SCALES}
        prepared.append((z, by_k))
    return C, r, T, base, prepared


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
