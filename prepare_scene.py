"""Portable Windows GS scene preparation. Source coordinates = local coordinates + origin.

Only this trusted per-user cache may contain serialized native indices. The scene
contains original-row Gaussian geometry and unmodified scalar attributes, never E57.
"""
import contextlib
import ctypes as ct
import hashlib
import hmac
import importlib.util
import json
import os
from pathlib import Path
import secrets
import tempfile
import time
import uuid
import msvcrt
import numpy as np

VERSION = 2
FIELDS = ['x','y','z','opacity','scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3']
TYPES = {'float':'<f4','float32':'<f4','double':'<f8','float64':'<f8',
         'uchar':'u1','uint8':'u1','char':'i1','int8':'i1','ushort':'<u2','uint16':'<u2',
         'short':'<i2','int16':'<i2','uint':'<u4','uint32':'<u4','int':'<i4','int32':'<i4'}
BLOCK = 65536


def digest(path,progress=None,phase='Verifying content'):
    h=hashlib.sha256()
    with path.open('rb') as f:
        total=os.fstat(f.fileno()).st_size
        if progress:progress(phase,0,total)
        for buf in iter(lambda:f.read(8<<20),b''):
            h.update(buf)
            if progress:progress(phase,f.tell(),total)
    return h.hexdigest()


def header(f):
    f.seek(0)
    lines=[];total=0
    while total<1<<20:
        line=f.readline(16385)
        if not line or len(line)>16384:raise ValueError('Invalid PLY header')
        lines.append(line);total+=len(line)
        if line.rstrip(b'\r\n')==b'end_header':break
    else:raise ValueError('Oversized PLY header')
    raw=b''.join(lines);ls=[line.decode('ascii').strip() for line in lines]
    if ls[:2]!=['ply','format binary_little_endian 1.0']:raise ValueError('Expected a binary little-endian Gaussian PLY')
    n=None;props=[];comments=[]
    for s in ls[2:-1]:
        t=s.split()
        if not t:continue
        if t[0]=='element':
            if len(t)!=3 or t[1]!='vertex' or n is not None:raise ValueError('Expected one vertex-only Gaussian PLY element')
            n=int(t[2])
        elif t[0]=='property':
            if n is None or len(t)!=3 or t[1] not in TYPES:raise ValueError('Unsupported Gaussian property')
            props.append((t[2],TYPES[t[1]]))
        elif t[0]=='comment':
            comments.append(s[8:])
        elif t[0]!='obj_info':raise ValueError('Unsupported PLY header statement')
    dt=np.dtype(props)
    # a PLY with `opacity_linear` (opacity in [0,1]) instead of the logit `opacity` is opened through the cleaned copy
    need=[('opacity_linear' if k=='opacity' and 'opacity' not in dt.fields and 'opacity_linear' in dt.fields else k) for k in FIELDS]
    if n is None or not 64<=n<=2**31-1 or any(k not in dt.fields for k in need):raise ValueError('Invalid Gaussian count or required fields')
    if any(dt[k].kind!='f' for k in need):raise ValueError('XYZ and Gaussian shape attributes must be float or double')
    if total+n*dt.itemsize!=os.fstat(f.fileno()).st_size:raise ValueError('Source layout mismatch')
    return n,dt,raw,comments


def signature(f):
    st=os.fstat(f.fileno())
    class Basic(ct.Structure):
        _fields_=[(name,ct.c_int64) for name in ('creation','access','write','change')]+[('attrs',ct.c_uint32)]
    b=Basic()
    fn=ct.windll.kernel32.GetFileInformationByHandleEx
    result=fn(ct.c_void_p(msvcrt.get_osfhandle(f.fileno())),0,ct.byref(b),ct.sizeof(b))
    return [st.st_dev,st.st_ino,st.st_size,st.st_mtime_ns,b.change if result else 0]


def _canonical(value):
    return json.dumps(value,sort_keys=True,ensure_ascii=True,separators=(',',':'),allow_nan=False).encode()


def _signed(file,value,secret):
    msg=_canonical(value);sig=hmac.new(secret,msg,'sha256').hexdigest()
    t=file.with_name(file.name+'.'+uuid.uuid4().hex+'.tmp')
    t.write_bytes(_canonical(dict(data=value,mac=sig)));os.replace(t,file)


def _read(file,secret):
    if file.stat().st_size>1<<20:raise ValueError('Invalid cache metadata')
    data=json.loads(file.read_bytes());expected=hmac.new(secret,_canonical(data['data']),'sha256').hexdigest()
    if not hmac.compare_digest(data['mac'],expected):raise ValueError('Invalid cache manifest signature')
    return data['data']


@contextlib.contextmanager
def _lock(path):
    with path.open('a+b') as f:
        f.seek(0);start=time.monotonic()
        while True:
            try:msvcrt.locking(f.fileno(),msvcrt.LK_NBLCK,1);break
            except OSError:
                if time.monotonic()-start>1800:raise TimeoutError('Timed out waiting for the scene cache')
                time.sleep(.1)
        try:yield
        finally:f.seek(0);msvcrt.locking(f.fileno(),msvcrt.LK_UNLCK,1)


def _key(root):
    path=root/'profile.key'
    with _lock(root/'key.lock'):
        if not path.exists():
            t=root/('key-'+uuid.uuid4().hex+'.tmp');t.write_bytes(secrets.token_bytes(32));os.replace(t,path)
        key=path.read_bytes()
    if len(key)!=32:raise ValueError('Invalid profile cache key')
    return key


def _native(precision_dir):
    path=Path(precision_dir)/'geometry.py'
    spec=importlib.util.spec_from_file_location('_r7_scene_geometry',str(path))
    mod=importlib.util.module_from_spec(spec);spec.loader.exec_module(mod)
    lib=mod.lib
    lib.ri_save.argtypes=[ct.c_void_p,ct.c_wchar_p];lib.ri_save.restype=ct.c_int
    return mod,digest(path.parent/'reference_knn.dll')


class Prepared:
    def __init__(self,root,source,meta,tree,metrics):
        self.table=np.memmap(root/'gaussians.bin',mode='r',dtype='<f8',shape=(meta['count'],len(FIELDS)))
        self.tree=tree;self.fields=FIELDS.copy();self.frame=meta['frame'];self.source_sha256=meta['source_sha256']
        self.render_path=root/'render.ply' if meta['normalized_render'] else (root/'clean.ply' if meta.get('clean') else source)
        self.clean=meta.get('clean')  # cleaned copy, None for files read as they are
        self.metrics=metrics;self.build_ms=1000*metrics['total_s']
    def close(self):
        if self.tree is not None:self.tree.close();self.tree=None
        if self.table is not None:self.table._mmap.close();self.table=None


class _Unclean(ValueError):
    """The PLY has values that are not finite or `opacity_linear`: the scene is built from the cleaned copy (_build_clean)."""


SAN_VERSION=4      # cache entries built from a cleaned copy (older versions of the app read only version 2);
                   # in version 4 opacity +inf is read as full, in version 3 the Gaussian was removed
VERSIONS=(VERSION,SAN_VERSION)
LINEAR_CLIP=1e-4   # limits of a for the logit
# opacity `+inf` (alpha = 1) -> the same maximum logit as the linear case, logit(1 - 1e-4) = ln 9999 = 9.2102 (same
# float64 expression as the linear conversion, then the column type): both cases give the same maximum opacity
_A=1-LINEAR_CLIP
OPACITY_FULL=float(np.log(_A/(1-_A)))


def _build(f,src,dst,native,native_id,expected,sig,progress):
    tic=time.perf_counter();n,dt,hdr,comments=header(f)
    if 'opacity' not in dt.fields:raise _Unclean('opacity_linear')
    sha=hashlib.sha256(hdr);lo=np.full(3,np.inf);hi=-lo
    table=np.memmap(dst/'gaussians.bin',mode='w+',dtype='<f8',shape=(n,len(FIELDS)))
    tree=None
    geometry_hash=hashlib.sha256(); render_hash=hashlib.sha256()
    try:
        if progress:progress('Reading and fingerprinting Gaussian rows',0,n)
        for a in range(0,n,BLOCK):
            cnt=min(BLOCK,n-a);raw=f.read(cnt*dt.itemsize)
            if len(raw)!=cnt*dt.itemsize:raise ValueError('Source truncated during preparation')
            sha.update(raw);rec=np.frombuffer(raw,dt)
            part=table[a:a+cnt]
            for k,name in enumerate(FIELDS):part[:,k]=rec[name]
            if not np.isfinite(part).all():raise _Unclean('Nonfinite Gaussian geometry or attributes')
            geometry_hash.update(memoryview(part).cast("B"))
            lo=np.minimum(lo,part[:,:3].min(axis=0));hi=np.maximum(hi,part[:,:3].max(axis=0))
            if progress:progress('Reading and fingerprinting Gaussian rows',a+cnt,n)
        h=sha.hexdigest()
        if expected and expected!=h:raise ValueError('Original Gaussian fingerprint mismatch')
        if sig!=signature(f):raise ValueError('Source changed while reading')
        # Shift axes only when centering improves float32 precision and all
        # original coordinates round-trip through the double precision transform.
        midpoint=lo*.5+hi*.5
        peak=np.maximum(np.abs(lo),np.abs(hi))
        radius=np.maximum(midpoint-lo,hi-midpoint)
        origin=np.where(np.spacing(peak.astype("f4"))>np.spacing(radius.astype("f4")),midpoint,0.)
        for start in range(0,n,BLOCK):
            coords=table[start:start+BLOCK,:3]
            origin=np.where(np.all((coords-origin)+origin==coords,axis=0),origin,0.)
        normalize=bool(np.any(origin) or any(dt[k].str!='<f4' for k in 'xyz'))
        phases={'read_hash_extract_s':time.perf_counter()-tic};t=time.perf_counter()
        worst_rt=worst_render=0.0
        if normalize:
            # Preserve all non-coordinate property bytes and original row order.
            reverse={v:k for k,v in TYPES.items() if k in ('float','double','uchar','char','short','ushort','int','uint')}
            rdt=np.dtype([(k,'<f4' if k in ('x','y','z') else dt[k]) for k in dt.names])
            names={k:('float' if k in ('x','y','z') else reverse[dt[k].str if dt[k].itemsize>1 else dt[k].str[1:]]) for k in dt.names}
            rheader='\n'.join(['ply','format binary_little_endian 1.0','comment display coordinates in declared R7 local frame',
                               'element vertex '+str(n)]+['property '+names[k]+' '+k for k in dt.names]+['end_header',''])
            f.seek(len(hdr))
            with (dst/'render.ply').open('xb') as out:
                header_bytes=rheader.encode('ascii');out.write(header_bytes);render_hash.update(header_bytes)
                geometry_hash=hashlib.sha256()
                for a in range(0,n,BLOCK):
                    cnt=min(BLOCK,n-a);rec=np.frombuffer(f.read(cnt*dt.itemsize),dt)
                    world=table[a:a+cnt,:3].copy();local=world-origin
                    worst_rt=max(worst_rt,float(np.max(np.abs((local+origin)-world))))
                    display=local.astype('<f4')
                    if not np.isfinite(display).all():raise ValueError('Local coordinate exceeds renderer range')
                    worst_render=max(worst_render,float(np.max(np.abs(display.astype('f8')-local))))
                    table[a:a+cnt,:3]=local
                    rr=np.empty(cnt,rdt)
                    for name in dt.names:
                        rr[name]=display[:,('x','y','z').index(name)] if name in ('x','y','z') else rec[name]
                    render_bytes=memoryview(rr).cast("B");out.write(render_bytes);render_hash.update(render_bytes)
                    geometry_hash.update(memoryview(table[a:a+cnt]).cast("B"))
                    if progress:progress('Writing local render coordinates',a+cnt,n)
        if sig!=signature(f):raise ValueError('Source changed during normalization')
        table.flush()
        if worst_rt!=0:raise ValueError('Source cannot be reversibly represented by this local origin')
        phases['normalize_s']=time.perf_counter()-t;t=time.perf_counter()
        if progress:progress('Building Gaussian spatial index',0,0)
        tree=native.Tree(table[:,:3])
        phases['tree_build_s']=time.perf_counter()-t;t=time.perf_counter()
        if progress:progress('Saving Gaussian spatial index',0,0)
        if native.lib.ri_save(tree.handle,str(dst/'native.kd'))!=1:raise IOError('Cannot serialize Gaussian tree')
        phases['tree_save_s']=time.perf_counter()-t;t=time.perf_counter()
        hashes={'gaussians.bin':geometry_hash.hexdigest(),'native.kd':digest(dst/'native.kd',progress,'Fingerprinting native.kd')}
        if normalize:hashes['render.ply']=render_hash.hexdigest()
        files={name:dict(bytes=(dst/name).stat().st_size,sha256=value) for name,value in hashes.items()}
        phases['cache_hash_s']=time.perf_counter()-t
        f32_bound=[float(np.spacing(np.float32(max(abs(low),abs(high))))) for low,high in zip(lo,hi)]
        frame=dict(origin=origin.tolist(),world_from_local='translation',convention='local=source-origin',
                   source_bounds=[lo.tolist(),hi.tolist()],source_xyz_types=[dt[k].name for k in 'xyz'],
                   source_frame='native PLY XYZ',origin_rule='reversible per-axis midpoint when it improves worst-case float32 spacing',
                   source_max_float32_spacing=f32_bound,local_render_max_abs_roundoff=worst_render,
                   max_source_roundtrip_error=worst_rt,ply_comments=comments,source_sha256=h,schema_version=VERSION)
        meta=dict(version=VERSION,source_sha256=h,count=n,native_sha256=native_id,frame=frame,
                  normalized_render=normalize,files=files)
        return meta,tree,dict(cache='built',source_full_passes=1+int(normalize),phases=phases)
    except BaseException:
        if tree is not None:tree.close()
        raise
    finally:
        table._mmap.close()


def _build_clean(f,src,dst,native,native_id,expected,sig,progress):
    """Cleaned copy in the folder of the cache entry:
    - `opacity_linear` -> `opacity` = log(a/(1-a)) with a = clip(value, 1e-4, 1-1e-4) in float64, written in the column
      type (same position in the list of properties);
    - `opacity` = +inf (alpha = 1) -> OPACITY_FULL (full opacity, the row stays);
    - rows with at least one other value that is not finite are removed: -inf in the opacity (alpha = 0), NaN anywhere,
      +-inf in the other fields; the order is kept;
    - original header with the new number of vertices (comments kept).
    Then the normal `_build` on the copy: origin, index and render.ply from the rows kept."""
    tic=time.perf_counter();n,dt,hdr,comments=header(f)
    sha=hashlib.sha256(hdr);linear='opacity' not in dt.fields
    fl=[k for k in dt.names if dt[k].kind=='f']
    keep=np.zeros(n,bool);per={};kind={};lin_min=np.inf;lin_max=-np.inf;restored=0
    f.seek(len(hdr))
    if progress:progress('Checking Gaussian values',0,n)
    for a in range(0,n,BLOCK):
        cnt=min(BLOCK,n-a);raw=f.read(cnt*dt.itemsize)
        if len(raw)!=cnt*dt.itemsize:raise ValueError('Source truncated during preparation')
        sha.update(raw);rec=np.frombuffer(raw,dt)
        bad=np.zeros(cnt,bool)
        for k in fl:
            col=rec[k]
            if linear and k=='opacity_linear':
                c64=col.astype(np.float64);fin=np.isfinite(c64)
                if fin.any():lin_min=min(lin_min,float(c64[fin].min()));lin_max=max(lin_max,float(c64[fin].max()))
                al=np.clip(c64,LINEAR_CLIP,1-LINEAR_CLIP);col=np.log(al/(1-al)).astype(dt[k])
            if k in ('opacity','opacity_linear'):
                full=np.isposinf(col)
                if full.any():restored+=int(full.sum());col=np.where(full,0,col)  # full, not removed
            b=~np.isfinite(col)
            if b.any():
                bad|=b;per[k]=per.get(k,0)+int(b.sum())
                t=kind.setdefault(k,dict(piu_inf=0,meno_inf=0,nan=0))
                t['piu_inf']+=int(np.isposinf(col).sum());t['meno_inf']+=int(np.isneginf(col).sum());t['nan']+=int(np.isnan(col).sum())
        keep[a:a+cnt]=~bad
        if progress:progress('Checking Gaussian values',a+cnt,n)
    h=sha.hexdigest()
    if expected and expected!=h:raise ValueError('Original Gaussian fingerprint mismatch')
    if sig!=signature(f):raise ValueError('Source changed while reading')
    kept=int(keep.sum())
    if kept<64:raise ValueError('Too few Gaussians with finite values')
    import re
    text=hdr.decode('ascii')
    text=re.sub(r'element vertex \d+','element vertex '+str(kept),text,count=1)
    if linear:
        text=re.sub(r'(property \S+ )opacity_linear(\r?\n)',r'\1opacity\2',text,count=1)
    clean=dst/'clean.ply';ch=hashlib.sha256()
    f.seek(len(hdr))
    with clean.open('xb') as out:
        b=text.encode('ascii');out.write(b);ch.update(b)
        for a in range(0,n,BLOCK):
            cnt=min(BLOCK,n-a);rec=np.frombuffer(f.read(cnt*dt.itemsize),dt)
            m=keep[a:a+cnt]
            if linear:
                rec=rec.copy();c64=rec['opacity_linear'].astype(np.float64)
                al=np.clip(c64,LINEAR_CLIP,1-LINEAR_CLIP);rec['opacity_linear']=np.log(al/(1-al)).astype(dt['opacity_linear'])
            elif restored:
                o=rec['opacity']
                if np.isposinf(o).any():rec=rec.copy();rec['opacity']=np.where(np.isposinf(o),np.asarray(OPACITY_FULL,dt['opacity']),o)
            b=rec[m].tobytes();out.write(b);ch.update(b)
            if progress:progress('Writing the copy with finite values',a+cnt,n)
    if sig!=signature(f):raise ValueError('Source changed while writing the clean copy')
    pre_s=time.perf_counter()-tic
    with clean.open('rb') as g:
        meta,tree,metrics=_build(g,clean,dst,native,native_id,None,signature(g),progress)
    info=dict(rule='opacity +inf (alpha = 1) -> full opacity logit(1 - 1e-4); rows with any other non-finite value removed '
                   '(opacity -inf, NaN anywhere, non-finite position, scale, rotation or colour); '
                   'opacity_linear -> opacity = logit(clip(a, 1e-4, 1 - 1e-4))',
              source_count=n,kept=kept,removed=n-kept,removed_per_property=per,removed_kind=kind,
              opacity_restored=restored,opacity_full_logit=float(np.asarray(OPACITY_FULL,dt['opacity' if not linear else 'opacity_linear'])),
              opacity_linear=bool(linear),opacity_linear_range=[lin_min,lin_max] if linear else None,
              linear_clip=LINEAR_CLIP if linear else None,clean_sha256=ch.hexdigest(),source_sha256=h)
    meta['version']=SAN_VERSION;meta['source_sha256']=h;meta['clean']=info
    meta['frame']=dict(meta['frame'],source_sha256=h,clean=info)
    meta['files']['clean.ply']=dict(bytes=clean.stat().st_size,sha256=ch.hexdigest())
    metrics['phases']['clean_copy_s']=pre_s;metrics['source_full_passes']=metrics.get('source_full_passes',1)+2
    return meta,tree,metrics


HEX=set('0123456789abcdef')


def _key_if(root):
    """Key of the cache folder, if present (read only: it does not create it)."""
    try:
        key=(Path(root)/'profile.key').read_bytes()
    except OSError:
        return None
    return key if len(key)==32 else None


def _by_path(root,alias,sig,native_id,expected):
    """Entry of the folder named in the pointer file of this path, if the file signature is the same (fast way)."""
    key=_key_if(root)
    if key is None:return None
    try:
        saved=_read(root/(alias+'.json'),key)
        if saved['signature']!=sig or saved['version'] not in VERSIONS:return None
        token=saved['entry']
        if len(token)!=32 or any(c not in HEX for c in token):return None
        dst=root/token
        if dst.resolve()!=dst:return None
        meta=_read(dst/'manifest.json',key)
        if meta['native_sha256']!=native_id or meta['version'] not in VERSIONS:return None
        if expected and meta['source_sha256']!=expected:return None
        return dst,meta,key
    except (OSError,ValueError,KeyError,TypeError):
        return None


def _by_content(root,source_sha256,native_id):
    """Entries of the folder built from a PLY with this SHA-256, whatever its path (folder copied or moved, other disk,
    other PC). The most recent first."""
    key=_key_if(root)
    if key is None or not Path(root).is_dir():return []
    found=[]
    for d in Path(root).iterdir():
        if not d.is_dir() or len(d.name)!=32 or any(c not in HEX for c in d.name):continue
        try:
            meta=_read(d/'manifest.json',key)
            if meta['source_sha256']==source_sha256 and meta['native_sha256']==native_id and meta['version'] in VERSIONS:
                found.append((d.stat().st_mtime,d,meta))
        except (OSError,ValueError,KeyError,TypeError):
            continue
    return [(d,meta,key) for _,d,meta in sorted(found,key=lambda x:-x[0])]


def _may_write(root):
    """A pointer file is written in an existing cache folder only if it is not on the system disk and not in an archive."""
    try:
        import cache_locations as cl
        return cl.may_write(root)  # on the system disk only if the app is on the system disk
    except Exception:
        return False


def open_scene(source,cache_root,precision_dir,expected_sha256=None,strict=False,progress=None,read_roots=None,write_note='',describe=None):
    """Opens the scene from the cache or builds it.

    `read_roots` are the folders to search, in order (next to the PLY, next to the app, user profile as read only);
    `cache_root` is the folder where the scene is built if no cache is valid (None = no folder available outside the
    system disk: `write_note` says why). A cache is found first by path (pointer file with the same file signature, the PLY
    is not read again), then by content (manifest with the same SHA-256 of the PLY: in this case the PLY is read once to
    verify its SHA-256 and the pointer file of the new path is written). Without `read_roots` only `cache_root` is searched."""
    start=time.perf_counter();src=Path(source).resolve(strict=True)
    write=Path(cache_root).resolve() if cache_root else None
    if src.suffix.lower()!='.ply':raise ValueError('Select an original Gaussian PLY')
    if expected_sha256 is not None:
        expected_sha256=str(expected_sha256).lower()
        if len(expected_sha256)!=64 or any(c not in '0123456789abcdef' for c in expected_sha256):raise ValueError('Invalid scene digest')
    roots=[Path(r).resolve() for r in (read_roots if read_roots is not None else [write])]
    roots=[r for i,r in enumerate(roots) if r is not None and r not in roots[:i]]
    tell=(lambda root:' · cache '+describe(root)) if describe else (lambda root:'')
    if write is not None:write.mkdir(parents=True,exist_ok=True)
    native,native_id=_native(precision_dir)
    alias=hashlib.sha256(os.path.normcase(str(src)).encode('utf8')).hexdigest()
    with (_lock(write/(alias+'.lock')) if write is not None else contextlib.nullcontext()),src.open('rb') as f:
        sig=signature(f)
        candidates=[]
        for root in roots:
            hit=_by_path(root,alias,sig,native_id,expected_sha256)
            if hit:candidates.append((root,*hit,'path'))
        content_sha=expected_sha256
        if not candidates:
            if content_sha is None and any(_key_if(r) for r in roots):
                content_sha=digest(src,progress,'Fingerprinting Gaussian PLY to find its cache')
            if content_sha:
                for root in roots:
                    candidates+=[(root,d,meta,key,'content') for d,meta,key in _by_content(root,content_sha,native_id)]
        loaded=False
        for root,dst,meta,key,by in candidates:
            try:
                verify_source=bool(strict or by=='content' or not all((sig[0],sig[1],sig[-1])))
                if verify_source and not (by=='content' and expected_sha256 is None) and digest(src,progress,'Verifying original Gaussian PLY'+tell(root))!=meta['source_sha256']:raise ValueError('Source bytes differ')
                if sig!=signature(f):raise ValueError('Source changed during validation')
                t=time.perf_counter()
                for name in ['native.kd','gaussians.bin']+(['render.ply'] if meta['normalized_render'] else [])+(['clean.ply'] if meta.get('clean') else []):
                    p=dst/name;info=meta['files'][name]
                    if p.resolve()!=p or p.stat().st_size!=info['bytes'] or digest(p,progress,'Verifying '+name+tell(root))!=info['sha256']:raise ValueError('Invalid cached '+name)
                verify_s=time.perf_counter()-t;t=time.perf_counter()
                if progress:progress('Loading verified Gaussian spatial index'+tell(root),0,0)
                tree=native.Tree(dst/'native.kd')
                metrics=dict(cache='loaded',found_by=by,cache_root=str(root),source_full_passes=int(verify_source),
                             source_check='full SHA-256' if verify_source else 'same size, write/change time, file ID and device',
                             phases=dict(cache_verify_s=verify_s,tree_load_s=time.perf_counter()-t))
                if by=='content' and _may_write(root):
                    # the next opening from this path is fast again (pointer file of the new path)
                    try:_signed(root/(alias+'.json'),dict(version=meta['version'],signature=sig,entry=dst.name),key);metrics['pointer_written']=True
                    except OSError:metrics['pointer_written']=False
                loaded=True;break
            except (OSError,ValueError,KeyError,TypeError,AssertionError):
                continue
        if not loaded:
            if write is None:raise IOError(__import__('cache_locations').no_folder_message('Gaussian scene cache',write_note or 'none available'))
            root=write;key=_key(root);pointer=root/(alias+'.json')
            token=uuid.uuid4().hex;dst=root/token
            with tempfile.TemporaryDirectory(dir=root,prefix='build-') as temporary:
                f.seek(0);staging=Path(temporary)
                try:meta,tree,metrics=_build(f,src,staging,native,native_id,expected_sha256,sig,progress)
                except _Unclean:
                    # values that are not finite, or opacity_linear: cleaned copy, and index from the copy
                    for leftover in staging.iterdir():leftover.unlink()
                    f.seek(0);meta,tree,metrics=_build_clean(f,src,staging,native,native_id,expected_sha256,sig,progress)
                try:
                    _signed(staging/'manifest.json',meta,key);os.replace(staging,dst)
                    _signed(pointer,dict(version=meta['version'],signature=sig,entry=token),key)
                except BaseException:
                    tree.close();raise
            metrics.update(found_by='built',cache_root=str(root),write_note=write_note)
        metrics.update(cache_bytes=sum(x['bytes'] for x in meta['files'].values()),total_s=time.perf_counter()-start,entry=str(dst))
        return Prepared(dst,src,meta,tree,metrics)
