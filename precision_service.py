"""One local, serialised index and one GS-only evidence packet per captured click."""
from pathlib import Path
from concurrent.futures import ThreadPoolExecutor
import sys,json,time,uuid,datetime,hashlib,zipfile,io,os,threading,tempfile,shutil

ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT/'precision'))
from rc4_backend import install as install_rc4_backend, pca as rc4_pca
install_rc4_backend()
import numpy as np
from rc4_prepare import Scene
from picker_r17_final import pick
from frozen.adaptive_shape import quality
from dual_r7 import gather
from rc4_policy import pick_guarded, anchor_context


def clean(x):
    if isinstance(x,np.ndarray): return x.tolist()
    if isinstance(x,np.generic): return x.item()
    raise TypeError(type(x).__name__)


def code_hash(optimized=True):
    h=hashlib.sha256()
    for folder in (ROOT/'precision', ROOT/'source/frozen_R6b'):
        for p in sorted(folder.rglob('*.py')):
            if p.name in ('limited_ablation.py','optical_rescue.py'):continue  # offline comparisons only
            if p.name=='optimized_r7.py' and not optimized:continue
            h.update(p.relative_to(ROOT).as_posix().encode())
            h.update(p.read_bytes())
    return h.hexdigest()

def runtime_sources():
    paths=('prepare_scene.py','precision_service.py','precision/reference_knn.dll',
           'precision/dual_r7.py','precision/optimized_r7.py','source/frozen_R6b/METHOD_LOCK.json','rc4_policy.py','rc4_fitting.py','rc4_prepare.py')
    return {name:hashlib.sha256((ROOT/name).read_bytes()).hexdigest() for name in (*paths,'rc4_native.py','precision/ray_fit.dll','rc4_backend.py','numerics_rc4/stable_fit.py','numerics_rc4/weighted_pca.dll')}

def reprojection(cap, xyz, depth, C, r, limit_px=.05):
    # for the LRP the limit is that of the bridge (POINT_PX_MAX, 0.5 px: the point falls in the clicked pixel),
    # the same quantity as in the camera check; the legacy modes keep 0.05 px
    xyz=np.asarray(xyz,dtype=np.float64)
    lateral=float(np.linalg.norm(xyz-(C+float(depth)*r)))
    matrices=[np.asarray(cap[k],float).reshape(4,4).T for k in ('P','V','M')]
    clip=matrices[0]@matrices[1]@matrices[2]@np.r_[xyz,1.]
    if not np.isfinite(clip).all() or clip[3] <= 0 or depth <= 0:
        raise ValueError('The selected intersection is behind the camera or nonfinite')
    clicked=np.array([cap['u']*cap['w'],cap['v']*cap['h']])
    pix=(np.array([clip[0],-clip[1]])/clip[3]+1)*np.array([cap['w'],cap['h']])/2
    residual=float(np.linalg.norm(pix-clicked))
    if lateral > max(1e-10,64*np.finfo(float).eps*max(1,np.linalg.norm(C),abs(depth))) or not residual <= limit_px:
        raise ValueError(f'Ray consistency check failed (lateral {lateral:.6g}, pixel residual {residual:.6g})')
    return dict(clicked_pixel=clicked.tolist(),reprojected_pixel=pix.tolist(),residual_px=residual,
                lateral_m=lateral,limit_px=limit_px)


# Checks on the LRP outcome, outside the computation
BOX_QUANTILES=(0.005,0.995)   # robust box of the Gaussian centers (per axis)
BOX_MARGIN=0.5                # enlarged by 0.5 times the box diagonal on each side
BOX_SAMPLE=2_000_000          # maximum number of centers for the quantiles (rows at a fixed step: deterministic result)
BEHIND_SHARE=0.5              # share of the window light stopped by Gaussians with their peak behind the camera
CAMERA_INSIDE_Q=0.5            # «Camera too close» only if a Gaussian has opacity >= 0.5 at the camera point:
                              # q = alpha*exp(-m^2/2), m = Mahalanobis distance (alpha=1: within 1.18 sigma)
NO_POINT={'camera':'Camera too close: move back and try again','surface':'No reliable surface along the ray here: try another view',
          'outside':'Point outside the model: rejected'}


def model_box(table):
    """Robust box (local system of the scene): quantiles of the centers, enlarged by BOX_MARGIN diagonals."""
    n=int(table.shape[0]);step=max(1,-(-n//BOX_SAMPLE))
    xyz=np.asarray(table[::step,:3],np.float64)
    lo,hi=np.quantile(xyz,BOX_QUANTILES,axis=0)
    diag=float(np.linalg.norm(hi-lo));m=BOX_MARGIN*diag
    return dict(lo=(lo-m).tolist(),hi=(hi+m).tolist(),core_lo=lo.tolist(),core_hi=hi.tolist(),diagonal=diag,
                quantiles=list(BOX_QUANTILES),margin_diagonals=BOX_MARGIN,rows_used=int(len(xyz)),step=step)


def outside_box(box,xyz):
    """None if the (local) point is in the enlarged box; otherwise how far it is outside, in diagonals of the robust box."""
    x=np.asarray(xyz,np.float64);lo=np.asarray(box['lo']);hi=np.asarray(box['hi'])
    out=np.maximum(lo-x,0)+np.maximum(x-hi,0)
    if not np.any(out>0):return None
    return float(np.linalg.norm(out))/max(box['diagonal'],1e-300)


def behind_share(picker,cap):
    """Share of the light, in the LRP window, stopped by Gaussians with their peak behind the camera (Z <= 0).
    Same Gaussians and same DLL as the picker (lrp_layers.events), only to explain a click without a point."""
    import math
    import lrp_layers
    from nuovo_picker.bridge import camera_from_capture
    cam,(u,v),_=camera_from_capture(cap)
    K=np.array([cam['fx'],cam['fy'],cam['cx'],cam['cy']],float)
    t14=lrp_layers.table_for_capture(picker,cam,u,v,1e-3)
    if not len(t14):return 0.0,0
    ev=lrp_layers.events(lrp_layers.gaussian_array(t14),cam['R'],cam['t'],K,1e-3,np.array([u,v],float),int(math.ceil(3*lrp_layers.SW)))
    w=ev['w'];tot=float(w.sum())
    return (float(w[ev['Z']<=0].sum())/tot if tot>0 else 0.0),int(len(w))


def camera_inside(table,C,chunk=1_000_000):
    """Highest opacity that a Gaussian has at the camera point C (local system of the table).
    q = alpha*exp(-m^2/2), m = |R^T (C - center) / scale| (Mahalanobis distance). Candidate Gaussians: center within 3 times
    the maximum scale from C. Returns q_max and the data of the Gaussian that gives it (row, m, alpha, maximum scale, distance)."""
    C=np.asarray(C,np.float64);best=dict(q_max=0.0,row=None,m=None,alpha=None,scale_max=None,distance=None,candidates=0)
    for a in range(0,len(table),chunk):
        t=np.asarray(table[a:a+chunk],np.float64)
        xyz=t[:,0:3];ls=t[:,4:7];smax=np.exp(ls.max(1));d=np.linalg.norm(xyz-C,axis=1)
        k=np.where(d<3.0*smax)[0]
        if not len(k):continue
        best['candidates']+=int(len(k))
        q=t[k,7:11];q=q/np.maximum(np.linalg.norm(q,axis=1,keepdims=True),1e-12);w,x,y,z=q.T
        R=np.stack([1-2*(y*y+z*z),2*(x*y-w*z),2*(x*z+w*y),2*(x*y+w*z),1-2*(x*x+z*z),2*(y*z-w*x),2*(x*z-w*y),2*(y*z+w*x),1-2*(x*x+y*y)],1).reshape(-1,3,3)
        loc=np.einsum('nji,nj->ni',R,C-xyz[k])/np.exp(ls[k])
        m=np.linalg.norm(loc,axis=1);alpha=1/(1+np.exp(-t[k,3]));qq=alpha*np.exp(-0.5*m*m)
        j=int(np.argmax(qq))
        if qq[j]>best['q_max']:
            best.update(q_max=float(qq[j]),row=int(a+k[j]),m=float(m[j]),alpha=float(alpha[j]),scale_max=float(smax[k[j]]),distance=float(d[k[j]]))
    return best


class NoPoint(ValueError):
    """The LRP gives no point: the text is the line shown, the reason and the details go into the
    session (text after ' | ', JSON)."""
    def __init__(self,reason,detail=None):
        self.reason=reason;self.detail=dict(detail or {},reason=reason)
        super().__init__(NO_POINT[reason]+' | '+json.dumps(self.detail,allow_nan=False,default=float))


def save_candidates(path, candidates):
    np.savez_compressed(path,**{k:np.asarray([c[k] for c in candidates]) for k in candidates[0]})

def atomic_json(path,data):
    tmp=None
    try:
        with tempfile.NamedTemporaryFile(mode='w',encoding='utf8',dir=path.parent,prefix='.update-',delete=False) as handle:
            tmp=Path(handle.name)
            json.dump(data,handle,default=clean,indent=2,allow_nan=False)
            handle.flush();os.fsync(handle.fileno())
        os.replace(tmp,path)
    finally:
        if tmp is not None:tmp.unlink(missing_ok=True)

def _free(folder):
    try:
        Path(folder).mkdir(parents=True,exist_ok=True);return shutil.disk_usage(folder).free
    except OSError:return -1

class PrecisionService:
 def scene_cache_roots(self,path):
    """Cache folders of a scene: (folders to search, folder to build in, reason, description).
    The search starts next to the PLY (<PLY folder>\\_gspicker_cache\\GaussianGeometryRC52), then the declared folder
    (R7_GS_CACHE_ROOT, if set), next to the app (cache\\GaussianGeometryRC52) and the user profile (read only).
    The cache is built next to the PLY if the folder is not an archive and not on the system disk, is writable and has the
    space (2 times the PLY + 2 GB of reserve); otherwise next to the app. Full rules in cache_locations.py."""
    import cache_locations as cl
    src=Path(path).resolve(strict=True)
    read=cl.read_roots(src,'GaussianGeometryRC52',explicit=self.explicit_root)
    read=[r for r in read if r not in self.fallback_roots]+[r for r in self.fallback_roots if r not in read]
    write,note=cl.choose(src,'GaussianGeometryRC52',2*src.stat().st_size,explicit=self.explicit_root)
    return read,write,note,(lambda root:cl.where(root,src))
 def __init__(self,resolve,cache_root=None,record_root=None,fallback_roots=()):
    self.resolve=resolve
    # cache_root is only one more declared folder (R7_GS_CACHE_ROOT, for tests); the real folders are chosen for
    # each scene in scene_cache_roots. fallback_roots = user profile (read only).
    self.explicit_root=Path(cache_root) if cache_root else None
    self.cache_root=self.explicit_root
    self.fallback_roots=[Path(r) for r in fallback_roots]
    self.record_root=Path(record_root or os.environ.get('R7_RECORD_ROOT',ROOT/'recordings'))
    self.scene=None;self.key=None;self.path=None;self.stamp=None;self.recorded={}
    self.lock=threading.RLock()
    self.state_lock=threading.Lock()
    # deferred LRP layers (token -> picker result of the click), requested later with /pick-layers
    self._deferred={}
    self.record_lock=threading.RLock()
    self.executor=ThreadPoolExecutor(max_workers=1,thread_name_prefix='GS-index')
    self.states={};self.jobs={}
    model=(ROOT/'precision/picker_model.json').read_bytes()
    self.payload=json.loads(model)
    self.version='R7-RC5.3'
    self.fingerprint=hashlib.sha256(model).hexdigest()
    self.code_fingerprint=code_hash()
    self.runtime_fingerprints=runtime_sources()
    for case in self.record_root.glob('*/*/case.json'):
        token=case.parent.name
        if len(token)!=32 or any(c not in '0123456789abcdef' for c in token):continue
        try:
            info=json.loads(case.read_text(encoding='utf8'))
            required=['failed_capture.json'] if not info.get('input') else [
                info['input'],info['context'],'result.json','capture.json','source_ids.npz']
            required.extend(info[k] for k in ('scales','neighbors') if info.get(k))
            if all(Path(name).name==name and (case.parent/name).stat().st_size>0 for name in required):
                self.recorded[token]=case.parent
        except (KeyError,OSError,ValueError):continue

 def close(self):
    self.executor.shutdown(wait=True)
    with self.lock:
        if self.scene: self.scene.close()
        self.scene=None

 def _state(self,key,**fields):
    with self.state_lock:self.states.setdefault(key,{}).update(fields)

 def progress(self,key):
    with self.state_lock:
        result=dict(self.states.get(key,dict(status='idle',phase='Waiting for Gaussian scene')))
    started=result.pop('started',None)
    if 'elapsed_ms' not in result:result['elapsed_ms']=(time.perf_counter()-started)*1000 if started else 0
    return dict(result,source_sha256=key)

 def start(self,key):
    with self.state_lock:
        job=self.jobs.get(key)
        if not job or (job.done() and self.states.get(key,{}).get('status')!='ready'):
            self.jobs[key]=self.executor.submit(self.ensure,key)
    return self.progress(key)

 def ensure(self,key):
    with self.lock:
        tic=time.perf_counter()
        try:
            path=Path(self.resolve(key))
            from prepare_scene import open_scene,signature
            with path.open('rb') as original:
                stamp=(str(path),*signature(original))
            if self.scene and self.key==key and stamp==self.stamp:return False
            if self.scene:
                self.scene.close();self.scene=None
                self._state(self.key,status='idle',phase='Index available on disk')
            self._state(key,status='building',phase='Checking Gaussian geometry and spatial index',started=tic,elapsed_ms=None,error=None)
            with self.state_lock:self.states[key].pop('elapsed_ms',None)
            def progress(phase,completed,total):
                self._state(key,phase=phase,completed=completed,total=total)
            read,write,note,describe=self.scene_cache_roots(path)
            prepared=open_scene(path,write,ROOT/'precision',expected_sha256=key,progress=progress,read_roots=read,write_note=note,describe=describe)
            self.scene=Scene(path,prepared)
            self.key,self.path,self.stamp=key,path,stamp
            # the LRP index is built with the scene, not at the first click
            self._state(key,phase='Preparing Light-Return Picker index')
            from nuovo_picker.bridge import NuovoPicker
            self._nuovo_picker=NuovoPicker(self.scene.table,self.scene.fields);self._nuovo_key=(key,stamp)
            self.box=model_box(self.scene.table)
            self.scene.build_ms=1000*(time.perf_counter()-tic)
            self._state(key,status='ready',phase='Gaussian spatial index ready',frame=prepared.frame,
                        completed=1,total=1,elapsed_ms=self.scene.build_ms,
                        cache=prepared.metrics.get('cache','built'),cache_entry=prepared.metrics.get('entry'),
                        cache_found_by=prepared.metrics.get('found_by'),cache_where=describe(prepared.metrics.get('cache_root') or ''),
                        cache_note=prepared.metrics.get('write_note') or note,cache_verify_s=(prepared.metrics.get('phases') or {}).get('cache_verify_s'),
                        clean=getattr(prepared,'clean',None),model_box=self.box)
            return True
        except Exception as exc:
            self._state(key,status='failed',phase='Gaussian scene preparation failed',error=str(exc),elapsed_ms=1000*(time.perf_counter()-tic))
            raise

 def frame(self,key):
    with self.lock:
        self.ensure(key)
        p=self.scene.prepared
        render=Path(p.render_path) if p.render_path is not None else self.path
        return p.frame, render, self.path

 def infer(self,q,progress=None):
    with self.lock:
        token=rc4_pca.active.set(q.get('mode','r18')!='r18')
        try:return self._infer(q,progress)
        finally:rc4_pca.active.reset(token)

 def _nuovo(self,q,key,cold,tic):
    """LRP: only camera, pixel and Gaussians; no GPU evidence needed."""
    from nuovo_picker.bridge import NuovoPicker, result_for_viewer, VERSION as NUOVO_VERSION, FILES as NUOVO_FILES, POINT_PX_MAX
    cap=q['capture'];T=float(q['T']);frame=self.scene.prepared.frame
    if 'frame' in cap and cap['frame'] and not np.array_equal(cap['frame']['origin'],frame['origin']):
        raise ValueError('The captured local origin differs from the active scene')
    if getattr(self,'_nuovo_key',None)!=(key,self.stamp):
        self._nuovo_picker=NuovoPicker(self.scene.table,self.scene.fields);self._nuovo_key=(key,self.stamp)
    t=time.perf_counter()
    res=self._nuovo_picker.pick(cap,T=T)
    if res.get('status')!='OK':
        # no point, with the reason (the picker has already finished; here only the outcome is explained)
        try:share,events=behind_share(self._nuovo_picker,cap)
        except Exception as exc:share,events=None,str(exc)
        # the «camera» message only with the camera inside an opaque Gaussian (geometric criterion); the share of light
        # behind the camera is recorded but does not decide (it can be 0.97-0.98 even where the LRP gives the point)
        try:inside=camera_inside(self.scene.table,np.asarray(cap['record']['C'],float))
        except Exception as exc:inside=dict(q_max=None,error=str(exc))
        q=inside.get('q_max')
        why='camera' if q is not None and q>=CAMERA_INSIDE_Q else 'surface'
        raise NoPoint(why,dict(picker_status=str(res.get('status')),message_rule='camera_inside_q>=%g'%CAMERA_INSIDE_Q,
                               camera_inside=inside,behind_share=share,events=events))
    result=result_for_viewer(res,cap,T)
    C=np.asarray(cap['record']['C'],float);r=np.asarray(cap['record']['r'],float);r/=np.linalg.norm(r)
    box=getattr(self,'box',None)
    off=outside_box(box,result['xyz']) if box else None
    if off is not None:
        # point outside the robust box of the model: rejected (the computed point stays in the reason)
        raise NoPoint('outside',dict(rejected_local_xyz=list(map(float,result['xyz'])),
                                     rejected_project_xyz=(np.asarray(result['xyz'])+frame['origin']).tolist(),
                                     depth=float(result['depth']),beyond_box_diagonals=off,box=box))
    result['reprojection']=reprojection(cap,result['xyz'],result['depth'],C,r,limit_px=POINT_PX_MAX)
    result['project_xyz']=(np.asarray(result['xyz'])+frame['origin']).tolist()
    alt=result['diagnostics'].get('alternative_xyz')
    result['diagnostics']['alternative_project_xyz']=(np.asarray(alt)+frame['origin']).tolist() if alt else None
    out=dict(nuovo=result,ray=dict(C=C.tolist(),r=r.tolist(),project_C=(C+frame['origin']).tolist()),disagreement=None)
    out.update(result)
    out.update(version=self.version,mode='nuovo',numeric_engine=NUOVO_VERSION,frame=frame,T=T,acceptable=2*T,source_sha256=key,
               nuovo_files_sha256=NUOVO_FILES,
               timing=dict(index_build_ms=self.scene.build_ms if cold else 0,nuovo_index_ms=self._nuovo_picker.build_ms,
                           picker_ms=1000*(time.perf_counter()-t),select_ms=res.get('select_ms'),fit_ms=res.get('fit_ms'),
                           total_ms=1000*(time.perf_counter()-tic)))
    # hypotheses along the ray and VB variant, computed NEXT TO the frozen picker (module lrp_layers.py, outside
    # nuovo_picker/). The main result above does not change; total_ms is still the time of the picker alone. An error
    # in this computation must never make the click fail.
    lrp=q.get('lrp') or {}
    # with threshold (a) the hypotheses are needed only if the click has the ambiguity warning: other clicks skip the cost
    wanted=lrp.get('layers') and (bool(result['diagnostics'].get('warning')) or not lrp.get('only_on_warning'))
    if (wanted or lrp.get('vb')) and lrp.get('defer'):
        # the LRP result returns at once; the layers (and the experimental field size_px) are requested later with
        # /pick-layers, on the same picker result and the same selected Gaussians: identical result, but the next click
        # does not wait for it
        token=uuid.uuid4().hex
        self._deferred[token]=dict(res=res,C=C,r=r,frame=frame,lrp=lrp,wanted=bool(wanted),key=(key,self.stamp),created=time.time())
        while len(self._deferred)>64:self._deferred.pop(next(iter(self._deferred)))
        out['lrp_layers_deferred']=dict(token=token)
        return out
    if wanted or lrp.get('vb'):
        t2=time.perf_counter()
        out['lrp_layers']=self._layers(res,C,r,frame,lrp,wanted)
        out['timing']['layers_ms']=1000*(time.perf_counter()-t2)
    return out

 def _layers(self,res,C,r,frame,lrp,wanted):
    try:
        import lrp_layers
        layers=lrp_layers.layers_for_pick(self._nuovo_picker,res,vb=bool(lrp.get('vb')),context=int(lrp.get('context') or 0) if wanted else 0)
        origin=np.asarray(frame['origin'],float)
        for h in layers.get('hypotheses',[]):
            # same formula as the main point: on the captured ray, then project origin
            h['xyz']=(np.asarray((C+float(h['depth'])*r).tolist())+origin).tolist()
            if 'vb_depth' in h:h['vb_xyz']=(np.asarray((C+float(h['vb_depth'])*r).tolist())+origin).tolist()
        ctx=layers.get('context')
        if ctx:ctx['xyz']=(np.asarray(ctx['xyz'],float)+origin).tolist()
        layers['files_sha256']=dict(lrp_layers=hashlib.sha256((ROOT/'lrp_layers.py').read_bytes()).hexdigest())
    except Exception as exc:
        layers=dict(status='FAILED',error=str(exc),hypotheses=[])
    return layers

 def layers(self,q):
    """LRP layers of a click already measured (token given by /pick with lrp.defer)."""
    with self.lock:
        job=self._deferred.pop(str(q.get('token')),None)
        if job is None:raise ValueError('LRP layers of this click are no longer available (token unknown or already used)')
        if job['key']!=(self.key,self.stamp) or getattr(self,'_nuovo_key',None)!=job['key']:
            raise ValueError('The scene changed before the LRP layers were computed')
        t2=time.perf_counter()
        layers=self._layers(job['res'],job['C'],job['r'],job['frame'],job['lrp'],job['wanted'])
        return dict(lrp_layers=layers,timing=dict(layers_ms=1000*(time.perf_counter()-t2),waited_ms=1000*(time.time()-job['created'])))

 def _infer(self,q,progress=None):
    tic=time.perf_counter();key=q['scene'];cold=self.ensure(key)
    mode=q.get('mode','r18')
    if mode=='nuovo':return self._nuovo(q,key,cold,tic)
    if mode not in ('compare','plane','adaptive','r18'):raise ValueError('Unknown picker mode')
    cap=q['capture'];T=float(q['T']);frame=self.scene.prepared.frame
    if 'frame' in cap and not np.array_equal(cap['frame']['origin'],frame['origin']):
        raise ValueError('The captured local origin differs from the active scene')
    if np.any(frame['origin']) and 'frame' not in cap:
        raise ValueError('The shifted scene requires an explicit capture frame')
    a,ctx,branch,scales,meta=self.scene.prepare(cap,T,historical=mode!='r18')
    checked={}
    def project_method(method):
        key_xyz=(tuple(method['xyz']),method['depth'])
        if key_xyz not in checked:
            checked[key_xyz]=(reprojection(cap,method['xyz'],method['depth'],a['C'],a['r']),
                              (np.asarray(method['xyz'])+frame['origin']).tolist())
        method['reprojection'],method['project_xyz']=checked[key_xyz]
    def publish_plane(partial):
        project_method(partial['plane'])
        progress('plane', dict(plane=partial['plane'],frame=frame,T=T,ray=partial['ray'],
                      timing=dict(total_ms=1000*(time.perf_counter()-tic))))
    t=time.perf_counter();candidates=[];gather_ms=0.
    if mode=='r18':
        result=pick(a,ctx,branch,scales,None,self.payload)
        geom=quality(a,result['depth'])
        result.update(model='R18',diagnostics=dict(geometry='R18',residual_m=None,incidence=None,stability_m=None,
                      effective_support=None,scales=[],candidate_count=None,indicator_m=float(geom['score']),
             warning=bool(geom['score']>2*T and (geom['n']<2 or abs(result['depth']-float(a['centre_depth']))>2*T)),warning_text='Historical geometric instability at the operational depth',interpretation='Uncalibrated geometric indicator'))
        out=dict(r18=result,ray=dict(C=a['C'].tolist(),r=a['r'].tolist()),disagreement=None)
    else:
        anchor_tic=time.perf_counter()
        fit_context,anchor=anchor_context(a,ctx,branch,self.payload)
        anchor_ms=1000*(time.perf_counter()-anchor_tic)
        if progress is not None and q.get('publish_anchor'):
            project_method(anchor)
            progress('anchor',dict(anchor,frame=frame,T=T,ray=dict(C=a['C'].tolist(),r=a['r'].tolist()),
                                  timing=dict(total_ms=1000*(time.perf_counter()-tic))))
        gather_tic=time.perf_counter()
        candidates=gather(self.scene,a,fit_context,meta,scales)
        if q.get('record'):
            # Preserve original, pre-sigmoid opacity and the complete source
            # rotation/scale tuple even for neighbours outside the optical pool.
            ids=np.stack([c['ids'] for c in candidates])
            raw=np.asarray(self.scene.table[ids],float)
            for i,candidate in enumerate(candidates):
                candidate['source_geometry']=raw[i]
        gather_ms=1000*(time.perf_counter()-gather_tic)
        out=pick_guarded(a,ctx,fit_context,anchor,candidates,mode,audit=bool(q.get("record")),
                         progress=publish_plane if progress is not None and mode=='compare' else None)
        result=out['adaptive' if mode=='adaptive' else 'plane']
    infer_ms=1000*(time.perf_counter()-t)
    for name in ('plane','adaptive','frozen','r18','r18_anchor'):
        method=out.get(name)
        if method is not None:project_method(method)
    out['ray']['project_C']=(a['C']+frame['origin']).tolist()
    out.update(result)
    engine='historical_R18' if mode=='r18' else 'guarded_RC4_pca'
    out.update(version=self.version,mode=mode,numeric_engine=engine,frame=frame,T=T,acceptable=2*T,source_sha256=key,
               model_sha256=self.fingerprint,code_sha256=self.code_fingerprint,runtime_sha256=self.runtime_fingerprints,
               timing=dict(index_build_ms=self.scene.build_ms if cold else 0,prepare_ms=meta['prepare_ms'],
                           gather_ms=gather_ms,operational_anchor_ms=infer_ms if mode=='r18' else anchor_ms,
                           neighbour_query_ms=meta['neighbours'].search_ms,
                           neighbour_unique=len(meta['neighbours'].cache),neighbour_reused=meta['neighbours'].hits,
                           picker_ms=infer_ms-gather_ms,total_ms=1000*(time.perf_counter()-tic)))
    if q.get('record'):
        token=uuid.uuid4().hex
        final=self.record_root/datetime.date.today().isoformat()/token
        folder=final.with_name('.pending-'+token)
        folder.mkdir(parents=True)
        np.savez_compressed(folder/'input.npz',**{k:v for k,v in a.items() if not k.startswith('_')})
        if scales:np.savez_compressed(folder/'scales.npz',**scales)
        np.savez_compressed(folder/'source_ids.npz',ids=meta['source_ids'])
        if candidates:save_candidates(folder/'neighbors.npz',candidates)
        case=dict(schema='PrecisionPickerReplay',version=4,numeric_engine=engine,created_utc=datetime.datetime.now(datetime.timezone.utc).isoformat(),
                  source_sha256=key,source_name=self.path.name,input='input.npz',context='context.json',mode=mode,
                  scales='scales.npz' if scales else None,neighbors='neighbors.npz' if candidates else None,branch=branch,
                  expected_depth=result['depth'],picker_version=self.version,model_sha256=self.fingerprint,T=T,
                  source_geometry_fields=self.scene.fields if candidates else [],
                  runtime_sha256=self.runtime_fingerprints,frame=frame)
        for name,data in [('capture.json',cap),('context.json',ctx),('result.json',out),('case.json',case)]:
            atomic_json(folder/name,data)
        with self.record_lock:
            os.replace(folder,final);self.recorded[token]=final
        out['record_token']=token;out['record_folder']=str(final)
    return out
 def profile(self,q):
    """Data of the diagnostic charts along the ray, on request.
    Presentation only: rebuilds the camera from the click capture (bridge.camera_from_capture, a pure function) and uses the
    Gaussians selected as in the frozen picker and the same DLL (lrp_profile.py). It does NOT call NuovoPicker.pick: the LRP
    is not computed or recorded and no file is written; it also works for clicks made with the LRP switched off."""
    from nuovo_picker.bridge import NuovoPicker
    import lrp_profile
    with self.lock:
        key=q['scene'];self.ensure(key)
        cap=q['capture'];frame=self.scene.prepared.frame
        if 'frame' in cap and cap['frame'] and not np.array_equal(cap['frame']['origin'],frame['origin']):
            raise ValueError('The captured local origin differs from the active scene')
        if getattr(self,'_nuovo_key',None)!=(key,self.stamp):
            self._nuovo_picker=NuovoPicker(self.scene.table,self.scene.fields);self._nuovo_key=(key,self.stamp)
        cam,u,v=lrp_profile.camera(cap)
        out=dict(version=lrp_profile.VERSION,
                 files_sha256=dict(lrp_profile=hashlib.sha256((ROOT/'lrp_profile.py').read_bytes()).hexdigest()))
        want=q.get('want') or ['pixel','window']
        if 'pixel' in want:out['pixel']=lrp_profile.pixel_profile(self._nuovo_picker,cam,u,v)
        if 'window' in want:out['window']=lrp_profile.window_evidence(self._nuovo_picker,cam,u,v)
        if 'baselines' in want:  # charts of Median depth and Max-contribution (compositing order)
            import ray_baselines
            out['baselines']=ray_baselines.chart(self._nuovo_picker,cap)
        return out
 def baselines(self,q):
    """Median depth and Max-contribution Gaussian, standard baseline pickers on the click ray.
    Computed NEXT TO the frozen picker (ray_baselines.py: same Gaussians, frozen DLL, events kernel on the clicked pixel
    only); does NOT call NuovoPicker.pick and writes no files. The capture comes from the click record, so the live
    computation matches the Replay one and the offline one (metodi_raggio_sessione.py)."""
    from nuovo_picker.bridge import NuovoPicker
    import ray_baselines
    with self.lock:
        key=q['scene'];self.ensure(key)
        cap=q['capture'];frame=self.scene.prepared.frame
        if 'frame' in cap and cap['frame'] and not np.array_equal(cap['frame']['origin'],frame['origin']):
            raise ValueError('The captured local origin differs from the active scene')
        if getattr(self,'_nuovo_key',None)!=(key,self.stamp):
            self._nuovo_picker=NuovoPicker(self.scene.table,self.scene.fields);self._nuovo_key=(key,self.stamp)
        out=ray_baselines.compute(self._nuovo_picker,cap)
        out['common']['files_sha256']=dict(ray_baselines=hashlib.sha256((ROOT/'ray_baselines.py').read_bytes()).hexdigest())
        return out

 def added(self,q):
    """Added methods (picking_methods/methods.json), after all the others, from the same click capture."""
    from nuovo_picker.bridge import NuovoPicker
    import picking_methods
    with self.lock:
        key=q['scene'];self.ensure(key)
        cap=q['capture'];frame=self.scene.prepared.frame
        if 'frame' in cap and cap['frame'] and not np.array_equal(cap['frame']['origin'],frame['origin']):
            raise ValueError('The captured local origin differs from the active scene')
        if getattr(self,'_nuovo_key',None)!=(key,self.stamp):
            self._nuovo_picker=NuovoPicker(self.scene.table,self.scene.fields);self._nuovo_key=(key,self.stamp)
        return picking_methods.compute(self._nuovo_picker,cap,q.get('T') or 0.,q.get('keys'))

 def commit(self,q):
  with self.record_lock:return self._commit(q)
 def _commit(self,q):
  folder=self.recorded.get(q.get('token'))
  if folder is None:raise ValueError('Unknown recording token')
  atomic_json(folder/'measurement.json',q['measurement'])
  return dict(saved=True,folder=str(folder))
 def failure(self,q):
  token=uuid.uuid4().hex;final=self.record_root/datetime.date.today().isoformat()/token
  folder=final.with_name('.pending-'+token);folder.mkdir(parents=True)
  data=dict(schema='PrecisionPickerFailedCapture',version=1,picker_version=self.version,code_sha256=self.code_fingerprint,model_sha256=self.fingerprint,created_utc=datetime.datetime.now(datetime.timezone.utc).isoformat(),error=q.get('error'),input=None)
  atomic_json(folder/'case.json',data);atomic_json(folder/'failed_capture.json',q)
  with self.record_lock:
   os.replace(folder,final);self.recorded[token]=final
  return dict(record_token=token,record_folder=str(final),failed=True)
 def export(self,tokens):
  with self.record_lock:return self._export(tokens)
 def _export(self,tokens):
  if not isinstance(tokens,list) or len(tokens)>10000:raise ValueError('Invalid recording list')
  mem=io.BytesIO()
  with zipfile.ZipFile(mem,'w',zipfile.ZIP_DEFLATED,compresslevel=6) as z:
   manifest=[];states={}
   for token in tokens:
    folder=self.recorded.get(token)
    if folder is None:raise ValueError('A requested recording is unavailable in this session')
    states[token]=('failed' if (folder/'failed_capture.json').is_file() else
                   'measurement_committed' if (folder/'measurement.json').is_file() else 'captured_comparison_pending')
    for p in sorted(x for x in folder.iterdir() if x.is_file() and not x.name.startswith('.')):
     data=p.read_bytes();name='points/'+token+'/'+p.name;z.writestr(name,data);manifest.append(dict(path=name,bytes=len(data),sha256=hashlib.sha256(data).hexdigest()))
   z.writestr('manifest.json',json.dumps(dict(schema='PrecisionPickerRecordings',version=2,picker=self.version,count=len(tokens),states=states,model_sha256=self.fingerprint,files=manifest),indent=2))
   z.writestr('README.txt','Recorded clicks for replay with the matching R18-R7 application. Inputs contain GS evidence only. measurement.json may include optional E57 comparisons performed after selection. Keep the original PLY/E57 separately for new views.\n')
  return mem.getvalue()


