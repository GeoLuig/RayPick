"""No RGB, texture, camera image, reference, baseline or object-specific thresholds."""
import numpy as np

def effective(w):return float(w.sum()**2/max(w@w,1e-30))
def decide(candidates):
    feasible=sorted((c for c in candidates if c['eligible']),key=lambda c:-c['score'])
    if not feasible:return dict(status='insufficient',depth=None,candidates=candidates)
    if len(feasible)>1 and feasible[1]['score']>=.8*feasible[0]['score']:
        return dict(status='ambiguous',depth=None,candidates=candidates)
    return dict(status='accepted',depth=feasible[0]['depth'],candidates=candidates)

def density(g,opacity):
    t,s,q=g['t'],g['sig'],g['q']
    if not len(t):return decide([])
    radius=s*np.sqrt(9-q);low=np.maximum(0,t-radius);high=t+radius
    amp=np.exp(-q/2)*(g['alpha'] if opacity else 1)
    # Include each centre, both support ends and sub-sigma interior samples.
    grid=np.unique(np.maximum(0,np.r_[((t[:,None]+radius[:,None]*np.linspace(-1,1,17)).ravel()),low,high,np.nextafter(high,np.inf),np.maximum(0,np.nextafter(low,-np.inf))]))
    profile=np.zeros(len(grid))
    for z,width,a,l,h in zip(t,s,amp,low,high):
        i,j=grid.searchsorted(l),grid.searchsorted(h,'right')
        profile[i:j]+=a*np.exp(-.5*((grid[i:j]-z)/width)**2)
    peaks=np.flatnonzero((profile>=np.r_[0,profile[:-1]])&(profile>np.r_[profile[1:],0])&(profile>0)&(grid>0))
    candidates=[]
    for idx in peaks:
        z=grid[idx];active=(low<=z)&(z<=high);off=(t[active]-z)/s[active]
        w=amp[active]*np.exp(-.5*off**2);ne=effective(w)
        coherence=float(np.average(np.exp(-off**2/2),weights=w))
        central=float(np.average(np.exp(-q[active]/2),weights=w))
        candidates.append(dict(depth=float(z),strength=float(profile[idx]),n=int(active.sum()),effective=ne,coherence=coherence,central=central,score=coherence*central*(1-np.exp(-ne/3)),eligible=bool(ne>=3 and coherence>=.5)))
    return decide(candidates)

def surfaces(g,C,r):
    mu,s,normal=g['mu'],g['s'],g['normal'];dot=normal@r
    eligible=(s[:,0]<=.5*s[:,1])&(abs(dot)>=.2)
    counts=dict(ray_hits=len(eligible),eligible_gaussians=int(eligible.sum()),small_seed_groups=0,degenerate_fits=0,nonpositive_depth=0)
    def result(cs):return dict(**decide(cs),diagnostics=counts)
    ii=np.flatnonzero(eligible)
    if not len(ii):return result([])
    M,S,N=mu[ii],s[ii],normal[ii]
    t=np.einsum('ij,ij->i',N,M-C)/dot[ii];length=S[:,0]/abs(dot[ii])
    usable=(t>0)&(abs(t-g['t'][ii])<=3*g['sig'][ii])
    remaining=usable.copy();candidates=[]
    # Start with most sheet-like seed, independent of opacity, depth and number of neighbours.
    for j in np.argsort(S[:,0]/S[:,1],kind='stable'):
        if not remaining[j]:continue
        aligned=abs(N@N[j])>=np.cos(np.pi/6)
        near=abs(t-t[j])<=2*(length+length[j])
        tangent=abs((M-M[j])@N[j])<=2*(S[:,0]+S[j,0])
        local=np.linalg.norm(M-M[j],axis=1)<=3*(S[:,2]+S[j,2])
        group=np.flatnonzero(remaining&aligned&near&tangent&local)
        if len(group)<3:counts['small_seed_groups']+=1;remaining[j]=False;continue
        remaining[group]=False
        base=np.exp(-g['q'][ii[group]]/2);w=base.copy()
        pts=M[group];thick=S[group,0]
        for _ in range(3):
            Q=np.average(pts,axis=0,weights=w);delta=pts-Q
            eig,V=np.linalg.eigh((delta*w[:,None]).T@delta/w.sum())
            n=V[:,0];res=abs(delta@n);w=base/np.maximum(1,res/np.maximum(thick,1e-12))
        incidence=abs(n@r)
        if incidence<.2 or eig[1]<1e-18:counts['degenerate_fits']+=1;continue
        z=float(n@(Q-C)/(n@r));agreement=float(np.average(abs(N[group]@n),weights=w))
        ne=effective(w);rms=float(np.sqrt(np.average(res**2,weights=w)))
        xy=(pts-(C+z*r))@V[:,1:];ang=np.sort(np.arctan2(xy[:,1],xy[:,0]))
        surrounded=bool(np.max(np.diff(np.r_[ang,ang[0]+2*np.pi]))<=np.pi+1e-10)
        flat=float(max(0,eig[0])/eig[1])
        if z<=0:counts['nonpositive_depth']+=1;continue
        valid=ne>=3 and surrounded and agreement>=.866 and flat<=.25 and abs(z-t[j])<=2*(np.median(length[group])+length[j])
        candidates.append(dict(normal=n.tolist(),Q=Q.tolist(),extent=float(np.max(np.linalg.norm(pts-Q,axis=1)+S[group,2])),thickness=float(np.median(thick)),depth=z,n=len(group),effective=ne,coherence=agreement,incidence=float(incidence),rms=rms,flat=flat,surrounded=surrounded,score=(1-np.exp(-ne/3))*agreement*incidence/(1+flat+rms/max(np.median(thick),1e-12)),depth_gate=bool(abs(z-t[j])<=2*(np.median(length[group])+length[j])),eligible=bool(valid)))
    return result(candidates)
