"""Prepare R18 from one native capture and a GS tree. Never reads reference data."""
from pathlib import Path
import sys,time
import numpy as np
sys.path.insert(0,str(Path(__file__).resolve().parent/'precision'/'runtime_legacy'))
from geometry import Tree
from pixel_evidence import evidence,Duplicated,rotation
from initial_seed import baseline
from frozen.r2.optical import branch,transverse_frame
from baseline_context import baseline_context
from historical_context import historical_context

def read_ply(path):
    fields=[];count=None
    with Path(path).open('rb') as f:
        if f.readline().strip()!=b'ply':raise ValueError('Invalid PLY')
        if f.readline().strip()!=b'format binary_little_endian 1.0':raise ValueError('R18 requires a binary little-endian Gaussian PLY')
        for _ in range(10000):
            line=f.readline()
            if not line:raise ValueError('Incomplete PLY header')
            s=line.decode('ascii').strip()
            if s=='end_header':break
            if s.startswith('element vertex '):count=int(s.split()[-1])
            if s.startswith('property '):
                parts=s.split()
                if len(parts)!=3 or parts[1]!='float':raise ValueError('R18 requires decoded float Gaussian properties')
                fields.append(parts[2])
        else:raise ValueError('Oversized PLY header')
        offset=f.tell()
    required=['x','y','z','opacity']+['scale_'+str(i) for i in range(3)]+['rot_'+str(i) for i in range(4)]
    if not count or count<64 or fields[:3]!=['x','y','z'] or any(k not in fields for k in required):raise ValueError('Gaussian XYZ, scales, rotations and opacity are required (at least 64 centres)')
    if Path(path).stat().st_size!=offset+4*count*len(fields):raise ValueError('PLY layout does not match float Gaussian data')
    return np.memmap(path,mode='r',dtype='<f4',offset=offset,shape=(count,len(fields))),fields

class ClickNeighbours:
    """Memoize only identical full-scene queries within the current click."""
    def __init__(self, tree):
        self.tree=tree
        self.cache={}
        self.hits=0
        self.search_ms=0.

    def query(self, point, k=1):
        coordinates=np.asarray(point, dtype=np.float64)
        key=(coordinates.tobytes(), k)
        if key in self.cache:
            self.hits+=1
        else:
            start=time.perf_counter()
            distances,ids=self.tree.query(coordinates,k)
            self.search_ms+=1000*(time.perf_counter()-start)
            self.cache[key]=(distances.copy(),ids.copy())
        distances,ids=self.cache[key]
        return distances.copy(),ids.copy()


class Scene:
    def __init__(self,path,prepared=None):
        tic=time.perf_counter()
        self.prepared=prepared
        if prepared is None:
            self.table,self.fields=read_ply(path);self.tree=Tree(self.table[:,:3])
        else:
            self.table,self.fields,self.tree=prepared.table,prepared.fields,prepared.tree
        self.build_ms=1000*(time.perf_counter()-tic)
    def close(self):
        if self.prepared is None:self.tree.close()
        else:self.prepared.close()
    def prepare(self,cap,T,historical=True):
        if not np.isfinite(T) or T<=0:raise ValueError('T must be positive')
        tic=time.perf_counter();table,fields=self.table,self.fields
        queries_index=ClickNeighbours(self.tree)
        geom=Duplicated(queries_index,table,[0,0,0],1)
        C=np.asarray(cap['record']['C'],float);r=np.asarray(cap['record']['r'],float);r/=np.linalg.norm(r)
        if C.shape!=(3,) or r.shape!=(3,) or not np.isfinite(C).all() or not np.isfinite(r).all():raise ValueError('Invalid ray')
        b=branch(cap['profile'],T);base=baseline(geom,geom,cap,T,.02)
        if any(p['events'] for p in cap['pixels']):_,_,pixels,rpts,_,_,match=evidence(cap,geom,table,fields)
        else:raise ValueError('No rendered Gaussian contributes to this click')
        if match['unmatched']:raise ValueError('Rendered Gaussian coordinates could not be matched; measurement withheld')
        R=min(12*T,max(4*T,float(geom.query(C+base*r,64)[0][-1])));seed=b['seed'] if b else base;frame=transverse_frame(r);queries=[]
        for z in (seed,base):
            centre=C+z*r;queries.append(centre)
            for ring in (R,2*R):
                for angle in np.arange(8)*np.pi/4:queries.append(centre+ring*(np.cos(angle)*frame[:,0]+np.sin(angle)*frame[:,1]))
        mv=np.asarray(cap['V']).reshape(4,4).T@np.asarray(cap['M']).reshape(4,4).T
        if b and len(rpts):
            nd=-(rpts@mv[2,:3]+mv[2,3])/cap['pixels'][0]['cos'];p=pixels[0];ri=np.asarray(p['ids'],int);aa=np.asarray(p['alpha']);keep=(nd[ri]>=b['lo']-T/2)&(nd[ri]<=b['hi']+T/2)
            queries.extend(rpts[i] for i in ri[keep][np.argsort(-aa[keep],kind='stable')[:4]])
        found=np.unique(np.concatenate([geom.query(X,64)[1] for X in queries]+[np.asarray(match['source_indices'],int)]))
        raw=np.asarray(table[found],float);pts=raw[:,:3];rot=rotation(raw[:,[fields.index('rot_'+str(i)) for i in range(4)]])
        sizes=np.exp(raw[:,[fields.index('scale_'+str(i)) for i in range(3)]]);rs=rot*sizes[:,None,:];cov=rs@rs.transpose(0,2,1)
        op=1/(1+np.exp(-np.clip(raw[:,fields.index('opacity')],-80,80)));alpha=np.zeros((len(pts),5));visible=alpha.copy();pos={int(g):i for i,g in enumerate(found)}
        for k,p in enumerate(pixels):
            order=np.argsort(-np.asarray(p['order']),kind='stable');aa=np.asarray(p['alpha'])[order];weights=aa*np.r_[1.,np.cumprod(1-aa)[:-1]] if len(aa) else aa
            for ix,av,wv in zip(np.asarray(p['ids'],int)[order],aa,weights):
                i=pos[match['source_indices'][ix]];alpha[i,k]=av;visible[i,k]=wv
        native=-(pts@mv[2,:3]+mv[2,3])/cap['pixels'][0]['cos'];centre=np.asarray(cap['record']['results']['Centres']['xyz'])
        a=dict(C=C,r=r,pts=pts,cov=cov,opacity=op,alpha=alpha,visible=visible,native_depth=native,base=np.array(base),centre=centre,centre_depth=np.array((centre-C)@r),T=np.array(T),radius=np.array(R),camera_up=mv[1,:3]/np.linalg.norm(mv[1,:3]))
        stored={}
        def provider(r5):
            if float(r5) in stored:return stored[float(r5)]
            zs=np.asarray([baseline(geom,geom,cap,T,.05),base,baseline(geom,geom,cap,T,.01)]);z4=np.r_[zs,r5];ix=np.asarray([geom.query(C+z*r,64)[1] for z in z4]);raw=np.asarray(table[ix.ravel()],float)
            s=dict(levels=np.array([4.,10.,20.]),depths=zs,neighbours=raw[:,:3].reshape(4,64,3),opacity=(1/(1+np.exp(-np.clip(raw[:,fields.index('opacity')],-80,80)))).reshape(4,64),proposals=z4);stored[float(r5)]=s;return s
        context_fn=historical_context if historical else baseline_context
        baseinfo,r3,cs,selected_scales=context_fn(a,b,provider);context=dict(base=baseinfo,r3=r3,candidates=cs)
        if historical:
            op,r3_op,cs_op,op_scales=baseline_context(a,b,provider)
            context['operational_context']=dict(base=op,r3=r3_op,candidates=cs_op)
            context['operational_scales']=op_scales
        return a,context,b,selected_scales,dict(source_ids=found,match=match,neighbours=queries_index,
                                               prepare_ms=1000*(time.perf_counter()-tic))
