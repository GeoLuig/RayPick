import time
import numpy as np
from spatial import BVH
from g2_instrumented import surfaces
clock=lambda:time.perf_counter_ns()/1e6
OFF=[(-1,0),(1,0),(0,-1),(0,1),(-1,-1),(-1,1),(1,-1),(1,1)]
OFF+= [(2*x,2*y) for x,y in OFF]
def rays(C,r,cam):
    mat=lambda k:np.array(cam[k]).reshape(4,4).T
    pv=mat('projection')@mat('view')@mat('model');inv=np.linalg.inv(pv)
    p=pv@np.r_[C+r,1];q=p[:3]/p[3]
    out=[]
    for dx,dy in OFF:
        w=inv@np.r_[q+[2*dx/cam['width'],-2*dy/cam['height'],0],1];d=w[:3]/w[3]-C
        out.append(d/np.linalg.norm(d))
    return out

def select(central,neighbors,C,r):
    layers=[]
    for c in central:
        if not c['eligible']:continue
        n=np.array(c['normal']);z=c['depth'];matches=[];occluded=0
        for i,(d,cs) in enumerate(neighbors):
            hit=abs(n@d)
            if hit<.2:continue
            pred=z*(n@r)/(n@d);xy=np.linalg.norm(pred*d-z*r)
            opts=[];front=False
            for b in cs:
                if not b['eligible']:continue
                nb=np.array(b['normal']);agree=abs(nb@n);diff=b['depth']-pred
                tol=(c['thickness']+b['thickness']+c['rms']+b['rms'])/hit+xy*.25
                if diff < -2*tol:front=True
                if agree<.866 or abs(diff)>2*tol or xy>c['extent']+b['extent']:continue
                residual=diff*(n@d)/(n@r)
                opts.append((abs(diff)/max(tol,1e-12)+1-agree,residual))
            if front:occluded+=1
            if opts:
                cost,res=min(opts);matches.append((i,res,float(np.exp(-cost))))
        offsets=[OFF[i] for i,_,_ in matches]
        # Independent angular directions rather than a raw count, favour nearby evidence.
        directions={(int(np.sign(x)),int(np.sign(y))) for x,y in offsets}
        vals=[v for _,v,_ in matches];D=float(np.quantile(vals,.9)-np.quantile(vals,.1)) if len(vals)>=2 else None
        quality=float(np.median([q for _,_,q in matches])) if matches else 0
        coverage=len(directions)/min(len(neighbors),8)
        risk=occluded/len(neighbors)
        score=c['score']*quality*(.65+.35*coverage)/(1+risk)
        layers.append(dict(z=z,D=D,support=offsets,residuals=vals,occlusion=risk,score=score,plausible=len(directions)>=2 and quality>=.4,rms=c['rms']))
    good=sorted([l for l in layers if l['plausible']],key=lambda q:-q['score'])
    status='INSUFFICIENT';chosen=None
    if good:
        leader=good[0]
        # Never let a continuous background outvote a locally plausible nearer detail.
        contested=len(good)>1 or any(q['z']<leader['z'] for q in layers)
        if contested or (leader['occlusion']>=.5 and len(layers)>1):status='AMBIGUOUS'
        else:status='SELECTED';chosen=leader
    return status,chosen,layers
def diagnose(status,chosen,layers):
    if status=='INSUFFICIENT':return 'gray'
    if status=='AMBIGUOUS':return 'red'
    if len(layers)>1 or chosen['occlusion']>0 or chosen['D'] is None or chosen['D']>.02:return 'yellow'
    return 'green'
def bundle(index,C,r,cam,count=16):
    start=clock();dirs=rays(C,r,cam);q=index.query(C,r);base=surfaces(q,C,r);center_ms=clock()-start
    neighbors=[];query_ms=fit_ms=0;out={}
    for i,d in enumerate(dirs[:count]):
        a=clock();q=index.query(C,d);b=clock();cs=surfaces(q,C,d)['candidates'];e=clock()
        neighbors.append((d,cs));query_ms+=b-a;fit_ms+=e-b
        if i+1 in [4,8,16]:
            a=clock();status,chosen,layers=select(base['candidates'],neighbors,C,r);b=clock()
            color=diagnose(status,chosen,layers);z=chosen['z'] if chosen else None
            separations=np.diff(sorted(l['z'] for l in layers)).tolist()
            diag=clock()-b
            out[{4:'A',8:'B',16:'C'}[i+1]]=dict(status=status,z=z,xyz=(C+z*r).tolist() if z else None,color=color,layers=layers,separations=separations,footprint_at_layers=[[float(np.linalg.norm(l['z']*(d-r))) for d,_ in neighbors] for l in layers],ms=dict(center=center_ms,neighbor_query=query_ms,neighbor_fit=fit_ms,select=b-a,diagnostic=diag,total=center_ms+query_ms+fit_ms+b-a+diag))
    return base,out

def project_ring(index,project_C,r,camera,origin):
    """Legacy geometry runs locally, while API consumers work in project XYZ."""
    shift=np.asarray(origin,float)
    base,results=bundle(index,np.asarray(project_C,float)-shift,np.asarray(r,float),camera,8)
    result=results['B']
    if result.get('xyz') is not None:result['xyz']=(np.asarray(result['xyz'])+shift).tolist()
    for plane in base['candidates']:plane['Q']=(np.asarray(plane['Q'])+shift).tolist()
    return dict(**result,centralDiagnostics=base.get('diagnostics'),planes=base['candidates'],
                g2=base['status'],g2Depth=base['depth'])
