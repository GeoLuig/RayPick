import numpy as np

from functools import lru_cache

from types import FunctionType


def quantile(values, weights, fraction=.5):
    keep = np.isfinite(values) & np.isfinite(weights) & (weights > 0)
    if not keep.any():
        raise ValueError('Missing support')
    v, w = values[keep], weights[keep]
    order = np.argsort(v, kind='stable')
    cw = np.cumsum(w[order])
    return float(v[order[np.searchsorted(cw, fraction*cw[-1])]])

def surface(tree, table, C, r, seed, k):
    """Huber-reweighted PCA plane, with a depth median for ill-conditioned intersections."""
    d, ix = tree.query(C + r*seed, k)
    pts = np.asarray(table[ix, :3], dtype=float)
    dep = (pts-C)@r
    width = max(.005, np.median(d))
    w0 = 1/(1+(d/width)**2)
    w = w0
    for _ in range(4):
        q = np.average(pts, axis=0, weights=w)
        x = pts-q
        vals, vec = np.linalg.eigh((x*w[:,None]).T@x/w.sum())
        n = vec[:,0]
        err = np.abs(x@n)
        w = w0 * np.minimum(1, max(.002, 1.5*np.median(err))/np.maximum(err,1e-12))
    z = quantile(dep, w)
    if abs(n@r) >= .18 and vals[0] <= .35*vals[1]:
        t = float((q-C)@n/(r@n))
        if abs(t-seed) <= min(.20, 1.5*d[-1]):
            z = t
    return float(np.clip(z, seed-.15, seed+.15))

def fit_layer(tree, table, C, r, t):
    d, ix = tree.query(C+t*r, 64)
    pts = np.asarray(table[ix,:3],dtype=float)
    w0 = 1 / (1+(d / max(np.median(d),.005))**2)
    w = w0
    for _ in range(4):
        q=np.average(pts,axis=0,weights=w)
        x=pts-q
        vals,V=np.linalg.eigh((x*w[:,None]).T@x/w.sum())
        n=V[:,0]
        rms=np.sqrt(max(0,vals[0]))
        err=abs(x@n)
        w=w0*np.minimum(1,max(.003,1.5*np.median(err))/np.maximum(err,1e-12))
    dot=n@r
    plane=t if abs(dot)<.15 else float((q-C)@n/dot)
    quality=(max(0,1-np.sqrt(max(0,vals[0])/max(vals[1],1e-12))) *
             min(1,abs(dot)/.4) / (1+rms/.03) / (1+d[15]/.15))
    if abs(plane-t) > min(.20,max(.025,d[-1])):
        return t,0.
    return plane,quality

def pick(tree, table, origin, direction, centre, profile):
    C=np.asarray(origin,dtype=float)
    r=np.asarray(direction,dtype=float)
    r=r/np.linalg.norm(r)
    seed=float((np.asarray(centre)-C)@r)
    groups=profile['analysis']['groups']
    strong=next((g for g in groups if not g['weak']),None)
    group=strong or (max(groups,key=lambda g:g['rise']) if groups else None)
    visible_seed=group['median'] if group else seed
    visible,_=fit_layer(tree,table,C,r,visible_seed)
    local=surface(tree,table,C,r,seed,36)
    radius=float(tree.query(centre,10)[0][-1])
    mass=sum(j['rise'] for j in profile['analysis']['jumps'] if abs(j['z']-local)<=.05)
    conflict=abs(visible-local)>.50
    use_local=conflict and radius<=.20 and mass>=.02
    depth=local if use_local else visible
    return dict(xyz=(C+depth*r).tolist(),depth_m=depth,shift_m=depth-seed,
                alternative_gap_m=abs(visible-local),large_depth_shift=abs(depth-seed)>.50,
                branch='plane_centre_36' if use_local else 'plane_first',
                strong_group=strong is not None,radius10_m=radius,local_opacity_rise=mass)

def evaluate_warning(xyz, nearest30):
    pts=np.asarray(nearest30,dtype=float)
    if pts.shape!=(30,3) or not np.isfinite(pts).all():
        raise ValueError('Expected the 30 nearest Gaussian centres in XYZ')
    center=pts.mean(axis=0)
    values,vectors=np.linalg.eigh(np.cov(pts.T,bias=True))
    thickness=float(np.sqrt(max(0,values[0])))
    distance=abs(float((np.asarray(xyz)-center)@vectors[:,0]))
    return dict(sigma_final_m=thickness,distance_plane_m=distance,alarm=max(thickness,distance)>.04)

POLICY=dict(alarm_m=.04,max_change_m=.20,agreement_m=.02,minimum_rise=.02,
            optical_support_m=.03,max_final_score_m=.03,minimum_relative_score_drop=.5,
            rule='Compare robust depth fits with 12 and 36 centres. Require agreement, nearby positive opacity and lower final geometric score. Choose nearest qualified proposal to original depth. Failure retains original.',
            primary='local_layers',sensitivity='single_refit',
            transfer_warning='choose scalar threshold using first 120 clicks of one source building only, among .020,.025,...,.050. Require zero false positives on good (<2 cm) source clicks, then maximize flagged severe (>5 cm), then flagged outside (>=2 cm); break ties by smaller threshold. Apply to other building series 2+3; no retuning.',
            second_site='transfer fixed 4 cm geometric threshold; outcome tolerance 5 cm, secondary severe threshold 10 cm',
            folds='Series 1 is development. Evaluate series 2 and 3 separately. Only series 1 and 2 exist for the second site. Same camera poses and related clicks; archive already analysed.')

def score(tree,table,C,r,t):
    xyz=C+t*r
    _,ix=tree.query(xyz,30)
    d=evaluate_warning(xyz,table[ix,:3])
    return max(d['sigma_final_m'],d['distance_plane_m'])

def predict(tree,table,cap):
    rec=cap['record']
    C=np.array(rec['C']);r=np.array(rec['r'])
    r/=np.linalg.norm(r)
    centre=np.array(rec['results']['Centres']['xyz'])
    profile=cap['profile']
    p=pick(tree,table,C,r,centre,profile)
    t=p['depth_m']
    old=score(tree,table,C,r,t)
    result=dict(id=cap['job']['id'],dataset=cap['job']['dataset'],anchor=cap['job']['anchor'],
                C=C.tolist(),r=r.tolist(),original=t,score=old,single_refit=t,local_layers=t,
                final_score=old,proposals=0)
    if old<=POLICY['alarm_m']:
        return result
    g=profile['analysis']['groups']
    jumps=profile['analysis']['jumps']
    seeds=[t, float((centre-C)@r)]
    seeds.extend(float(q['median']) for q in g if q['rise']>=POLICY['minimum_rise'])
    valid=[]
    for seed in dict.fromkeys(seeds):
        if abs(seed-t)>POLICY['max_change_m']:
            continue
        a,b=(surface(tree,table,C,r,seed,k) for k in (12,36))
        z=(a+b)/2
        if seed==t:
            result['single_refit']=b
        if abs(a-b)>POLICY['agreement_m'] or abs(z-t)>POLICY['max_change_m'] or z<=0:
            continue
        rise=sum(j['rise'] for j in jumps if abs(j['z']-z)<=POLICY['optical_support_m'])
        if rise<POLICY['minimum_rise']:
            continue
        new=score(tree,table,C,r,z)
        if new<=min(POLICY['max_final_score_m'],old*(1-POLICY['minimum_relative_score_drop'])):
            valid.append((abs(z-t),new,z))
    if valid:
        _,result['final_score'],result['local_layers']=min(valid)
    result['proposals']=len(valid)
    return result

def inject(fn,**values):
    return FunctionType(fn.__code__,dict(fn.__globals__,**values),fn.__name__,fn.__defaults__,fn.__closure__)

def fit_factory(iterations):
    if type(iterations) is not int or iterations<1:
        raise ValueError('The number of iterations must be a positive integer')
    def fit(pts, d, floor):
        width=max(.005,np.median(d))
        w0=1/(1+(d/width)**2)
        w=w0
        for _ in range(iterations):
            q=np.average(pts,axis=0,weights=w)
            x=pts-q
            vals,vec=np.linalg.eigh((x*w[:,None]).T@x/w.sum())
            n=vec[:,0]
            err=np.abs(x@n)
            w=w0*np.minimum(1,max(floor,1.5*np.median(err))/np.maximum(err,1e-12))
        return q,vals,n,w
    return fit

class Ray:
    """Cache geometry for ONE click and one iteration count; an independent call is also supported."""
    def __init__(self, tree, table, cap, iterations):
        self.tree,self.table,self.cap=tree,table,cap
        fit=fit_factory(iterations)

        @lru_cache(None)
        def fitted(seed,k,renormalized):
            r=self.inner_r if renormalized else self.r
            d,ix=tree.query(self.C+seed*r,k)
            pts=np.asarray(table[ix,:3],dtype=float)
            q,vals,n,w=fit(pts,d,.003 if k==64 else .002)
            dot=float(n@r)
            dep=(pts-self.C)@r
            plane=float((q-self.C)@n/dot) if abs(dot)>=.15 else seed
            med=quantile(dep,w) if k!=64 else seed
            return vals,dot,plane,med,float(d[-1])

        rec=cap['record']
        self.C=np.asarray(rec['C'],dtype=float)
        direction=np.asarray(rec['r'],dtype=float)
        self.r=direction/np.linalg.norm(direction)
        self.inner_r=self.r/np.linalg.norm(self.r)
        self.fitted=fitted
        self.scores={}
        self.picks={}
        self.results={}

    def solve(self, correction_m, plane_m):
        key=(correction_m,plane_m)
        if key in self.results:
            return self.results[key]
        def layer(tree,tab,C,r,seed):
            _,_,z,_,radius=self.fitted(seed,64,True)
            return (seed if abs(z-seed)>min(plane_m,max(.025,radius)) else z),0.
        def surface_at(seed,k,inner):
            vals,dot,plane,med,radius=self.fitted(seed,k,inner)
            z=med
            if abs(dot)>=.18 and vals[0]<=.35*vals[1] and abs(plane-seed)<=min(plane_m,1.5*radius):
                z=plane
            # Keep the historical 15 cm clip at H=20 cm; scale it only in the plane variant.
            clip=.75*plane_m
            return float(np.clip(z,seed-clip,seed+clip))
        def start(tree,tab,C,r,centre,profile):
            if plane_m not in self.picks:
                picker=inject(pick,fit_layer=layer,surface=lambda tr,ta,o,v,s,k:surface_at(s,k,True))
                self.picks[plane_m]=picker(tree,tab,C,r,centre,profile)
            return self.picks[plane_m]
        def quality(tree,tab,C,r,t):
            if t not in self.scores:
                self.scores[t]=score(tree,tab,C,r,t)
            return self.scores[t]
        predictor=inject(predict,pick=start,score=quality,
                         surface=lambda tr,ta,o,v,s,k:surface_at(s,k,False),
                         POLICY=dict(POLICY,max_change_m=correction_m))
        out=predictor(self.tree,self.table,self.cap)
        self.results[key]=float(out['local_layers'])
        return self.results[key]

class Scaled:
    def __init__(self,tree,table,scale):self.tree,self.table,self.scale=tree,table,scale
    def query(self,X,k=1):
        d,ix=self.tree.query(np.array(X)/self.scale,k);return d*self.scale,ix
    def __getitem__(self,key):
        ids,col=key;assert isinstance(col,slice) and col.start is None and col.stop==3
        return np.asarray(self.table[ids,col],float)*self.scale

def baseline(tree,tab,cap,T,reference_t=.01):
    # Ray.solve reads these small inputs; native per-pixel fragment arrays,
    # screenshots and camera matrices do not participate in this initializer.
    factor=reference_t/T
    rec=cap['record'];analysis=cap['profile']['analysis']
    a=dict(job=cap['job'],record=dict(C=rec['C'],r=rec['r'],results=dict(Centres=dict(rec['results']['Centres']))),
           profile=dict(analysis=dict(jumps=[dict(x) for x in analysis['jumps']],groups=[dict(x) for x in analysis['groups']])))
    a['record']['C']=(np.array(a['record']['C'])*factor).tolist()
    a['record']['results']['Centres']['xyz']=(np.array(a['record']['results']['Centres']['xyz'])*factor).tolist()
    for q in a['profile']['analysis']['groups']:
        for k in ('start','end','z','median','width','dispersion'):q[k]*=factor
    for q in a['profile']['analysis']['jumps']:q['z']*=factor
    geom=Scaled(tree,tab,factor)
    return Ray(geom,geom,a,4).solve(.2,.2)/factor
