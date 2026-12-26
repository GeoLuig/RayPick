"""Validate stored coordinates using distributed reference samples and the full GS index."""
import struct
from pathlib import Path
import numpy as np


def validate(scene, metadata, tolerance=0.):
    path = Path(metadata["cache"])
    with path.open("rb") as stream:
        magic, count = struct.unpack("<QQ", stream.read(16))
    if magic != 0x3244495246535753 or count != metadata["count"] or not count:
        raise ValueError("Reference index identity mismatch")
    ref = np.memmap(path, mode="r", dtype="<f8", offset=16, shape=(count, 3))
    forward = assess(scene, ref, tolerance=tolerance)
    if forward["status"] != "UNVERIFIED":
        return forward
    # A survey may cover substantially more than the reconstructed object.
    # Test the opposite direction using the same policy and actual stored frame.
    from geometry import Tree
    from types import SimpleNamespace
    sample = scene.table[np.linspace(0,len(scene.table)-1,min(8192,len(scene.table)),dtype=int),:3]
    sample = sample + scene.prepared.frame["origin"]
    tree = Tree(path)
    try:
        inverse = SimpleNamespace(tree=tree, prepared=SimpleNamespace(
            frame=dict(origin=[0,0,0],source_bounds=forward["reference_bounds"])))
        reverse = assess(inverse,sample, tolerance=tolerance)
    finally:
        tree.close()
    forward["reverse"] = reverse
    if reverse["status"]=="COMPATIBLE":
        forward.update(status="COMPATIBLE",reason="Distributed Gaussian samples agree with the surveyed reference geometry.")
    if forward["status"]=="UNVERIFIED" and reverse["status"]=="UNVERIFIED":
        # In a large scene that is only partly covered (laser wider than the GS,
        # sparse Gaussians far away) the test by regions does not reach the required support even if the two systems
        # agree. Extra physical test, with no tuned thresholds: we estimate the shift that would bring the closest half
        # of the GS centers nearer to the E57 (translation-only ICP, pairs cut at the median) and compare it with the
        # median offset of the pairs, i.e. with how much the two surfaces already differ. If no shift brings the
        # clouds closer by more than their offset, the systems agree; otherwise we report how far the E57 is shifted.
        try:
            tree = Tree(path)
            try:
                offset = residual_offset(tree, sample)
            finally:
                tree.close()
            forward["offset_check"] = offset
            if offset["agrees"]:
                forward.update(status="COMPATIBLE", reason=offset["reason"])
            else:
                forward["reason"] = offset["reason"]
        except Exception as exc:  # the extra test must never make the check fail
            forward["offset_check"] = dict(error=str(exc))
    if forward["status"]=="UNVERIFIED" and reverse["status"]=="UNVERIFIED":
        # Consistently proportional extents, distributions and grossly wrong distances
        # in both directions provide stronger scale evidence than box size alone.
        sample_ref=ref[np.linspace(0,len(ref)-1,min(8192,len(ref)),dtype=int)]
        measures=lambda a: np.ptp(np.percentile(a,[5,95],axis=0),axis=0)
        gs_span=measures(sample)
        if np.all(gs_span>0):
            ratios=measures(sample_ref)/gs_span
            forward["robust_axis_scale_ratios"]=ratios.tolist()
            factor=float(np.median(ratios))
            if (factor>1.3 or 0<factor<1/1.3) and np.ptp(ratios)<.08*factor and all(
                side.get("supported_region_fraction",1)<.1 for side in (forward,reverse)):
                forward.update(status="INCOMPATIBLE",reason="Scale differs consistently across three axes and distributed geometry disagrees in both directions.")
    return forward


def nearest(tree, points):
    """Nearest E57 point (coordinates and distance) for each point, with the same DLL as the index."""
    import ctypes as ct
    from geometry import lib, XYZ
    out = np.empty((len(points), 3)); dist = np.empty(len(points))
    p, d2, ix = (XYZ*1)(), (ct.c_double*1)(), (ct.c_uint32*1)()
    for i, q in enumerate(points):
        if lib.ri_knn(tree.handle, float(q[0]), float(q[1]), float(q[2]), p, d2, ix, 1) != 1:
            raise ValueError("Reference query failed")
        out[i] = (p[0].x, p[0].y, p[0].z); dist[i] = d2[0] ** .5
    return out, dist


def residual_offset(tree, sample, iterations=100):
    """Transformation that would bring the GS centers (distributed sample, system of the file) closer to the E57.

    Similarity ICP (shift, rotation, scale; Umeyama): at each step, for the half of the samples closest to the E57
    (cut at the median: it excludes sparse Gaussians and areas not surveyed), we estimate the similarity that brings
    the centers onto the nearest E57 points. At the end: m = median shift that the estimated transformation gives to
    the samples, s = median GS-E57 offset with the transformation applied (how much the surfaces differ in any case).
    Agreement if the ICP converges within the steps and m <= s: no shift, rotation or change of scale brings the clouds
    closer by more than their own offset. With translation only, m = |t|, which does not see rotations and scales.
    No tuned threshold: two quantities measured on the scene are compared.
    """
    pts = np.asarray(sample, dtype=float)
    c = pts.mean(axis=0)
    x = pts - c
    R, k, t = np.eye(3), 1., np.zeros(3)
    move = lambda: c + k * (x @ R.T) + t
    _, d0 = nearest(tree, pts)
    s0 = float(np.median(d0))
    steps, converged = 0, False
    for steps in range(1, iterations + 1):
        cur = move()
        q, d = nearest(tree, cur)
        keep = d <= np.median(d)
        a, b = x[keep], q[keep] - c
        ma, mb = a.mean(axis=0), b.mean(axis=0)
        a0, b0 = a - ma, b - mb
        U, S, Vt = np.linalg.svd(b0.T @ a0 / len(a))
        D = np.diag([1., 1., np.sign(np.linalg.det(U) * np.linalg.det(Vt)) or 1.])
        R = U @ D @ Vt
        k = float(np.trace(np.diag(S) @ D) / max((a0 ** 2).sum() / len(a), 1e-300))
        t = mb - k * (R @ ma)
        change = float(np.median(np.linalg.norm(move() - cur, axis=1)))
        if change <= 1e-3 * max(float(np.median(d)), 1e-9):
            converged = True
            break
    moved = move()
    _, d = nearest(tree, moved)
    s = float(np.median(d))
    m = float(np.median(np.linalg.norm(moved - pts, axis=1)))
    norm = float(np.linalg.norm(t))
    angle = float(np.degrees(np.arccos(np.clip((np.trace(R) - 1) / 2, -1, 1))))
    # agreement only if the ICP stopped by itself: a wrong system can reach the step limit when the part of the
    # deformation found so far is still small compared with the offset
    agrees = converged and m <= s
    fmt = lambda v: f"{v:.3g}"
    if agrees:
        reason = (f"Same coordinate frame: no shift, rotation or scale brings the clouds closer (best fit moves the "
                  f"samples by {fmt(m)} units, within the median GS-E57 gap of {fmt(s)} units). Partial coverage of the "
                  f"survey or of the model.")
    else:
        axis = "XYZ"[int(np.argmax(np.abs(t)))]
        reason = (f"E57 offset by {fmt(norm)} units from the GS (dx {fmt(t[0])}, dy {fmt(t[1])}, dz {fmt(t[2])}; mostly "
                  f"along {axis}; rotation {fmt(angle)} deg, scale {k:.4f}); best fit moves the samples by {fmt(m)} "
                  f"units; median GS-E57 gap {fmt(s0)} units before, {fmt(s)} after"
                  + ("." if converged else f"; fit not converged in {steps} steps."))
    return dict(agrees=bool(agrees), shift=t.tolist(), shift_norm=norm, rotation_deg=angle, scale=k,
                displacement_median=m, gap_median_before=s0, gap_median_after=s,
                iterations=steps, converged=converged, samples=len(pts), reason=reason)


# ---------------------------------------------------------------- GS-laser offset
# GS-laser offset, information only: point-to-plane ICP with the E57 index of the app (DLL ri_knn).
# Parameters: 30 000 opaque and small centers,
# generator default_rng(7), 8 neighbors for the normal, cut at the median, |dt| < 1e-5 (at most 60 steps), 400
# resamplings for the interval.
REG_METHOD = "gs-laser-translation-1 (30000 opaque small Gaussian centres, point-to-plane ICP, median cut)"


def registration_sample(table, fields, origin, n=30000, seed=7):
    """Centers of opaque (sigmoid of the opacity > 0.5) and small (exp of the largest scale <= median) Gaussians, n chosen
    with default_rng(seed), in the system of the file (local table + origin). Returns (P, rng): the same generator is
    used later for the resampling."""
    f = {k: i for i, k in enumerate(fields)}
    op = 1.0 / (1.0 + np.exp(-np.asarray(table[:, f["opacity"]], np.float64)))
    sc = np.asarray(table[:, [f["scale_0"], f["scale_1"], f["scale_2"]]])
    smax = np.exp(sc.max(axis=1).astype(np.float64))
    good = np.flatnonzero((op > 0.5) & (smax <= np.median(smax)))
    rng = np.random.default_rng(seed)
    idx = np.sort(rng.choice(good, min(n, len(good)), replace=False))
    P = np.asarray(table[idx, :3], np.float64) + np.asarray(origin, np.float64)
    return P, rng


def _knn(tree, pts, k=8):
    """For each point: distance to the nearest E57 point, that point and the k neighbors (coordinates), with the index DLL."""
    import ctypes as ct
    from geometry import lib, XYZ
    n = len(pts)
    nb = np.empty((n, k, 3))
    near = np.empty((n, 3))
    dist = np.empty(n)
    p, d2, ix = (XYZ * k)(), (ct.c_double * k)(), (ct.c_uint32 * k)()
    view = np.frombuffer(p, dtype=np.float64).reshape(k, 3)
    dv = np.frombuffer(d2, dtype=np.float64)
    h = tree.handle
    for i in range(n):
        q = pts[i]
        if lib.ri_knn(h, float(q[0]), float(q[1]), float(q[2]), p, d2, ix, k) != k:
            raise ValueError("Reference query failed")
        nb[i] = view
        j = int(np.argmin(dv))
        near[i] = view[j]
        dist[i] = dv[j] ** .5
    return dist, near, nb


def registration(tree, P, rng, T=None, max_iter=60, tol=1e-5, boots=400):
    """Translation t (GS -> laser) that minimizes the point-to-plane offset n.(p + t - q) on the closest half of the pairs;
    median point-to-plane offset before and after; 95% interval of |t| (resampling of the pairs); singular values of the
    normals (on a facade seen from one side only, the component along the normal cannot be told apart from a shift of the
    centers towards the viewer). Information only: it changes nothing."""
    import time
    tic = time.perf_counter()

    def pairs(Pm):
        d, Q, nb = _knn(tree, Pm)
        c = nb - nb.mean(1, keepdims=True)
        w, v = np.linalg.eigh(np.einsum("nki,nkj->nij", c, c))
        return d, Q, v[:, :, 0]
    t = np.zeros(3)
    d, Q, N = pairs(P)
    s0 = float(np.median(np.abs(((P - Q) * N).sum(1))))
    d_before = float(np.median(d))
    hist = []
    for it in range(max_iter):
        if it:
            d, Q, N = pairs(P + t)
        keep = d <= np.median(d)
        A = N[keep]
        b = ((Q[keep] - P[keep]) * N[keep]).sum(1)
        t_new = np.linalg.lstsq(A, b, rcond=None)[0]
        hist.append(float(np.linalg.norm(t_new - t)))
        t = t_new
        if hist[-1] < tol:
            break
    d, Q, N = pairs(P + t)
    keep = d <= np.median(d)
    A = N[keep]
    b = ((Q[keep] - P[keep]) * N[keep]).sum(1)
    s1 = float(np.median(np.abs(b - A @ t)))
    bt = []
    for _ in range(boots):
        i = rng.integers(0, len(b), len(b))
        bt.append(np.linalg.lstsq(A[i], b[i], rcond=None)[0])
    bt = np.array(bt)
    bn = np.linalg.norm(bt, axis=1)
    norm = float(np.linalg.norm(t))
    out = dict(method=REG_METHOD, samples=int(len(P)), shift=t.tolist(), shift_norm=norm,
               shift_norm_ci95=[float(np.percentile(bn, 2.5)), float(np.percentile(bn, 97.5))],
               point_plane_gap_before=s0, point_plane_gap_after=s1, nearest_median_before=d_before,
               nearest_median_after=float(np.median(d)), iterations=len(hist), converged=bool(hist and hist[-1] < tol),
               normals_singular_values=(np.linalg.svd(A, compute_uv=False) / np.sqrt(len(A))).tolist(),
               seconds=round(time.perf_counter() - tic, 1))
    if T:
        out.update(registration_text(out, T))
    return out


def registration_text(reg, T):
    """Ratio to T and readable text, with no thresholds."""
    r = reg["shift_norm"] / T
    f = lambda v: f"{v:.3g}"
    return dict(T=float(T), shift_over_T=r,
                text=(f"GS-laser offset {f(reg['shift_norm'])} units = {r:.2f} T: verdicts within {r:.2f} T of the limit may "
                      f"depend on the registration (point-to-plane gap {f(reg['point_plane_gap_before'])} -> "
                      f"{f(reg['point_plane_gap_after'])} units after the shift; information only, nothing is moved)"))


def assess(scene, reference, tolerance=0.):
    frame = scene.prepared.frame
    origin = np.asarray(frame["origin"])
    gs = np.asarray(frame["source_bounds"])
    bounds = np.stack([reference.min(axis=0), reference.max(axis=0)])
    span = gs[1] - gs[0]
    rs = bounds[1] - bounds[0]
    separation = np.maximum(gs[0]-bounds[1], bounds[0]-gs[1])
    overlap = np.maximum(0, np.minimum(gs[1],bounds[1])-np.maximum(gs[0],bounds[0]))
    detail = dict(gs_bounds=gs.tolist(), reference_bounds=bounds.tolist(),
                  overlap_lengths=overlap.tolist(), centre_difference=(bounds.mean(0)-gs.mean(0)).tolist())
    def result(status, reason):
        return dict(detail, status=status, reason=reason)
    scale = max(np.linalg.norm(span),np.linalg.norm(rs))
    if np.linalg.norm(np.maximum(separation,0)) > .05*scale:
        return result("INCOMPATIBLE","Coordinate ranges are spatially separated.")
    points = reference[np.linspace(0,len(reference)-1,min(8192,len(reference)),dtype=int)]
    lo, hi = np.quantile(points,[.05,.95],axis=0)
    width = np.linalg.norm(hi-lo)
    if width <= 0 or len(points)<64:
        return result("UNVERIFIED","Insufficient spatial extent or sample count.")
    cells = np.clip(((points-lo)/np.maximum(hi-lo,width*.01)*4).astype(int),0,3)
    # Account for GS/scanner surface dispersion up to the declared project
    # tolerance, with an independent cap relative to the sampled object.
    resolution = min(max(0., float(tolerance)),width*.005)
    detail.update(project_tolerance=float(tolerance),bounded_tolerance=resolution)
    regions = []
    distances = []
    for cell in np.unique(cells,axis=0):
        group = points[np.all(cells==cell,axis=1)]
        if len(group)<8:
            continue
        group = group[np.linspace(0,len(group)-1,min(16,len(group)),dtype=int)]
        knn = np.array([scene.tree.query(p-origin,8)[0] for p in group])
        nearest = knn[:,0]
        # The eighth-neighbour radius includes point-to-surface separation.
        # Bound the allowance independently by the physical size of this region.
        allowance = np.minimum(.003*width,np.maximum(width*1e-6, .7*knn[:,-1]))
        regions.append(float(np.mean(nearest<=np.hypot(allowance,resolution))))
        distances.extend(nearest)
    if not regions:
        return result("UNVERIFIED","Insufficient populated reference regions.")
    support = float(np.mean(np.asarray(regions)>=.75))
    dim = np.linalg.svd(points-points.mean(0),compute_uv=False)
    detail.update(regions=len(regions),supported_region_fraction=support,
                  reference_nn_quantiles=np.quantile(distances,[.5,.9,.95]).tolist())
    if len(regions)>=6 and support>=.85 and dim[-1]>.012*dim[0]:
        return result("COMPATIBLE","Distributed geometry agrees in the stored coordinate frame.")
    return result("UNVERIFIED","Distributed geometry gives insufficient evidence of a common coordinate frame.")
