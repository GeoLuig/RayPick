import json,os,secrets,subprocess,sys,time,threading,tempfile,shutil,webbrowser
from pathlib import Path
from http.server import BaseHTTPRequestHandler,ThreadingHTTPServer
class Server(ThreadingHTTPServer):
 def handle_error(self,request,client_address):  # a page that closes a request half way is not an error of the program
  if not isinstance(sys.exc_info()[1],ConnectionError):super().handle_error(request,client_address)
from functools import lru_cache
ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT))
os.environ['OPENBLAS_NUM_THREADS']='1'
import app_log
# Two Python processes. The one started by RayPick.exe (main) only does the control: it starts the measurement service
# (this same file with --service), the .NET host and the browser, writes start, errors and closing in logs/launcher.log
# with date and time, and restarts a stopped service when the page asks for it (same address, same secret). The
# computing libraries are loaded only in the service.
SERVICE='--service' in sys.argv
if SERVICE:
 import numpy as np
 from centres_bridge import Centres
 from g3 import BVH,project_ring
 from geometry_io import prepared_gaussians
VIEW=ROOT/'viewer'
profile=Path(os.environ.get('GS_R7_PROFILE',Path(os.environ['LOCALAPPDATA'])/'RayPick'))  # profile folder of RayPick, not shared with other versions
import cache_locations
def use_temp_off_system_drive():
 """Temporary files of the app (Python, .NET host, Chrome) go in the app folder cache\\tmp,
 not in %TEMP% on the system disk. Valid for this process and for all those it starts (they inherit TMP/TEMP)."""
 tmp=cache_locations.temp_root()
 if cache_locations.on_system_drive(tmp):return None
 tmp.mkdir(parents=True,exist_ok=True)
 os.environ['TMP']=os.environ['TEMP']=str(tmp);tempfile.tempdir=str(tmp)
 return tmp
def error_text(e):
 """The error text sent to the viewer is never empty. str(e) is empty for MemoryError and for asserts with no message
 (for example a native index that is not loaded): the viewer would then show only "Precision service
 unavailable.", as if the service were off."""
 text=str(e).strip()
 if text:return text
 if isinstance(e,MemoryError):return 'out of memory (MemoryError)'
 return type(e).__name__+' (no message)'
def clean_browser_leftovers(folder):
 """Cleans the temporary Chrome profiles (R5-browser-*) left by forced closings of the app. Only the R5-browser-*
 folders created by the app in its own profiles folder; never %TEMP% on the system disk. A folder is deleted only
 if no Chrome uses it: while Chrome is open it keeps the 'lockfile' of the profile open in exclusive mode, so the file
 cannot be deleted and the folder stays (for example when a second window of the app is open)."""
 folder=Path(folder);removed=[];kept=[]
 for d in sorted(folder.glob('R5-browser-*')):
  if not d.is_dir():continue
  try:
   lock=d/'lockfile'
   if lock.exists():lock.unlink()
  except OSError:
   kept.append(d.name);continue
  shutil.rmtree(d,ignore_errors=True)
  (kept if d.exists() else removed).append(d.name)
 if removed or kept:
  try:
   with (folder/'pulizia_profili.log').open('a',encoding='utf-8') as log:
    log.write(time.strftime('%Y-%m-%d %H:%M:%S')+' removed '+str(len(removed))+' '+' '.join(removed)+(' | in use, kept '+' '.join(kept) if kept else '')+'\n')
  except OSError:pass
 return removed,kept
def service(port,secret,origin,parent):
 """Measurement service (LRP, SSE, MED, GC, mesh, sessions): separate process, started and restarted by main()."""
 profile.mkdir(parents=True,exist_ok=True)
 use_temp_off_system_drive()
 centres=Centres(ROOT,profile,resolve=lambda key:resolve_scene(key))
 from precision_service import PrecisionService
 catalog_hashes={}
 def resolve_scene(key):
  if len(key)!=64 or any(c not in '0123456789abcdefABCDEF' for c in key):raise ValueError('Unknown scene')
  record=profile/'Recent'/(key+'.json')
  if record.exists():return Path(json.loads(record.read_text(encoding='utf-8-sig'))['Value'])
  import hashlib
  # the SHA-256 of each PLY in the catalog is computed once (per file, size and date), not at every click.
  catalog=json.loads((VIEW/'datasets.json').read_text(encoding='utf-8-sig'))
  for entry in (catalog.get('scenes') or []):  # null entries or entries with no path are skipped
   if not isinstance(entry,dict) or not isinstance(entry.get('path'),str) or not entry['path']:continue
   p=VIEW/entry['path']
   if p.suffix.lower()=='.ply' and p.exists():
    st=p.stat();sig=(str(p.resolve()),st.st_size,st.st_mtime_ns)
    if sig not in catalog_hashes:
     with p.open('rb') as f:catalog_hashes[sig]=hashlib.file_digest(f,'sha256').hexdigest().lower()
    if catalog_hashes[sig]==key.lower():return p
  raise ValueError('Original Gaussian PLY unavailable; reopen the source file')
 # Cache next to the data: the cache folder is chosen for each GS scene (next to the PLY, then next to the app; never on
 # the system disk, unless the app is there); R7_GS_CACHE_ROOT is an extra folder for tests; the user profile is read only.
 precision=PrecisionService(resolve_scene,os.environ.get('R7_GS_CACHE_ROOT') or None,
                            fallback_roots=[profile/'GaussianGeometryRC52'])
 from session_recorder import Sessions
 sessions=Sessions(resolve=resolve_scene,state_file=profile/'recording.json')  # last Record folder
 from mesh_service import Meshes
 meshes=Meshes()  # reference mesh (M0), one at a time
 lock=threading.Lock();last=[time.monotonic()];stopping=threading.Event()
 # only one full E57 index in memory at a time (the coordinate check and the GS-laser offset each load the index:
 # about 1.8 GB for 56 M points); results of the offset are kept per
 # scene and E57 (deterministic: same sample, default_rng(7))
 ref_lock=threading.Lock();registrations={}
 # only for tests: R7_TEST_REFERENCE_FAILS=n makes the first n coordinate checks fail with a
 # simulated MemoryError; in normal use the variable is not set
 test_fails=[int(os.environ.get('R7_TEST_REFERENCE_FAILS','0') or 0)]
 @lru_cache(maxsize=1)
 def geom(key,stamp):
  return BVH(prepared_gaussians(precision.scene.table,precision.scene.fields))
 @lru_cache(maxsize=32)
 def verified_frame(scene_key, source_hash, cache_hash, path, count, stamp, tolerance):
  # Called with the precision service lock and freshly verified host metadata.
  from reference_frame import validate
  return validate(precision.scene,dict(cache=path,count=count),tolerance)
 # A scene of the catalog can DECLARE that its reference is built in the coordinate system of the scene itself
 # ("referenceFrame":"declared" in viewer/datasets.json, e.g. the sampled true geometry of a synthetic scene).
 # Valid only if the PLY of the entry is the open scene and the reference has the SHA-256 of the file of the entry.
 # The distributed check is still computed and recorded next to it (distributed_status, distributed_reason).
 @lru_cache(maxsize=8)
 def file_sha(path,size,mtime):
  import hashlib
  with open(path,'rb') as f:return hashlib.file_digest(f,'sha256').hexdigest().lower()
 def declared_frame(scene_key,source_sha,check):
  if check.get('status')=='COMPATIBLE':return check
  try:
   catalog=json.loads((VIEW/'datasets.json').read_text(encoding='utf-8-sig'));scene=resolve_scene(scene_key).resolve()
  except Exception:return check
  for entry in (catalog.get('scenes') or []):
   if not isinstance(entry,dict) or not entry.get('path'):continue  # null entries or entries with no path are skipped
   if entry.get('referenceFrame')!='declared' or not entry.get('reference'):continue
   p,r=VIEW/entry['path'],VIEW/entry['reference']
   if not(p.exists() and r.exists()) or p.resolve()!=scene:continue
   st=r.stat()
   if file_sha(str(r.resolve()),st.st_size,st.st_mtime_ns)==str(source_sha).lower():
    return dict(check,status='COMPATIBLE',declared=True,distributed_status=check.get('status'),distributed_reason=check.get('reason'),
                reason='Reference frame declared in viewer/datasets.json (referenceFrame "declared": reference built in the coordinate frame of this scene). Distributed check: '+str(check.get('status'))+'.')
  return check
 class Handler(BaseHTTPRequestHandler):
  def reply(self,data,status=200):
   raw=json.dumps(data,allow_nan=False).encode()
   self.send_response(status);self.send_header('Access-Control-Allow-Origin',origin);self.send_header('Content-Type','application/json');self.send_header('Cache-Control','no-store');self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw)
  def do_GET(self):
   last[0]=time.monotonic()
   if self.path=='/'+secret+'/ping' and self.headers.get('Origin') in (None,origin):return self.reply(dict(ok=True,pid=os.getpid()))
   self.render_file(True)
  def do_HEAD(self):
   self.render_file(False)
  def render_file(self,send_body):
   from urllib.parse import urlsplit,parse_qs
   url=urlsplit(self.path);mesh_file=url.path=='/'+secret+'/mesh/file'
   if not mesh_file and url.path!='/'+secret+'/precision/render.ply' or self.headers.get('Origin') not in (None,origin):
    return self.send_error(403)
   try:
    kind='application/octet-stream'
    if mesh_file:
     q=parse_qs(url.query);path,kind=meshes.asset(int(q['v'][0]),int(q['i'][0]))
    else:
     key=parse_qs(url.query)['scene'][0]
     _,path,_=precision.frame(key)
    with Path(path).open('rb') as stream:
     size=os.fstat(stream.fileno()).st_size;start,end=0,size-1
     range_header=self.headers.get('Range')
     if range_header:
      import re
      match=re.fullmatch(r'bytes=(\d+)-(\d*)',range_header)
      if not match:return self.send_error(416)
      start=int(match[1]);end=min(end,int(match[2])) if match[2] else end
      if start>end:return self.send_error(416)
     self.send_response(206 if range_header else 200)
     self.send_header('Access-Control-Allow-Origin',origin)
     self.send_header('Content-Type',kind)
     self.send_header('Accept-Ranges','bytes')
     if range_header:self.send_header('Content-Range',f'bytes {start}-{end}/{size}')
     self.send_header('Content-Length',str(end-start+1));self.end_headers()
     if send_body:
      stream.seek(start);remaining=end-start+1
      while remaining:
       block=stream.read(min(1<<20,remaining))
       if not block:break
       self.wfile.write(block);remaining-=len(block)
   except (BrokenPipeError,ConnectionResetError):pass
   except (KeyError,OSError,ValueError) as exc:self.send_error(404,str(exc))
  def failed(self,exc):
   """Every program error goes in the log with date, time and call path; «no point» does not."""
   if getattr(exc,'reason',None) is None or type(exc).__name__!='NoPoint':app_log.error('request '+self.path.split('?')[0].replace(secret,'…'),exc)
   return dict(error=error_text(exc),kind='no_point' if type(exc).__name__=='NoPoint' else 'program_error')
  def do_POST(self):
   last[0]=time.monotonic()
   if self.path=='/'+secret+'/shutdown':self.reply(dict(ok=True));stopping.set();return
   if self.path.startswith('/'+secret+'/precision/') and self.headers.get('Origin')==origin:
    kind='application/json';disposition=None
    try:
     n=int(self.headers['Content-Length'])
     if not 0<n<=64*1024*1024:raise ValueError('Invalid request size')
     request=json.loads(self.rfile.read(n))
     if self.path.endswith('/pick-progress'):
      self.send_response(200)
      self.send_header('Access-Control-Allow-Origin',origin)
      self.send_header('Content-Type','application/x-ndjson')
      self.send_header('Connection','close')
      self.end_headers()
      self.close_connection=True
      def send(event):
       self.wfile.write(json.dumps(event,allow_nan=False).encode()+b'\n')
       self.wfile.flush()
      try:send(dict(result=precision.infer(request,progress=lambda phase,value:send({phase:value}))))
      except (BrokenPipeError,ConnectionResetError):pass
      except Exception as e:
       try:send(self.failed(e))
       except (BrokenPipeError,ConnectionResetError):pass
      return
     if self.path.endswith('/progress'):data=precision.progress(request['scene'])
     elif self.path.endswith('/prepare'):data=precision.start(request['scene'])
     elif self.path.endswith('/reference-frame'):
      from urllib.request import urlopen
      from reference_frame import validate
      with urlopen(origin.rstrip('/')+'/api/catalog?lazy=1',timeout=10) as reply:
       metadata=json.load(reply)['referenceInfo']
      if not metadata or metadata['sourceSHA256']!=request['reference']:
       raise ValueError('Reference changed during validation')
      if test_fails[0]>0:
       test_fails[0]-=1;raise MemoryError()
      with precision.lock,ref_lock:
       precision.ensure(request['scene'])
       data=verified_frame(request["scene"],metadata["sourceSHA256"],metadata.get("cacheSHA256") or metadata["coordinatesSHA256"],metadata["cache"],metadata["count"],Path(metadata["cache"]).stat().st_mtime_ns,float(request.get("tolerance",0.)))
       data=declared_frame(request["scene"],metadata["sourceSHA256"],data)
     elif self.path.endswith('/reference-registration'):
      # GS-laser offset (information only), outside the lock of the click service: the sample of the
      # centers is copied with the scene locked, the ICP runs later, with its own E57 index
      from urllib.request import urlopen
      import reference_frame
      with urlopen(origin.rstrip('/')+'/api/catalog?lazy=1',timeout=10) as reply:
       metadata=json.load(reply)['referenceInfo']
      if not metadata or metadata['sourceSHA256']!=request['reference']:
       raise ValueError('Reference changed during the registration check')
      cache=Path(metadata["cache"])
      key=(request['scene'],metadata["sourceSHA256"],metadata.get("cacheSHA256") or metadata["coordinatesSHA256"],str(cache),metadata["count"],cache.stat().st_mtime_ns)
      reg=registrations.get(key)
      if reg is None:
       with precision.lock:
        precision.ensure(request['scene'])
        P,rng=reference_frame.registration_sample(precision.scene.table,precision.scene.fields,precision.scene.prepared.frame['origin'])
       with ref_lock:
        reg=registrations.get(key)
        if reg is None:
         from geometry import Tree
         tree=Tree(str(cache))
         try:reg=reference_frame.registration(tree,P,rng)
         finally:tree.close()
         registrations[key]=reg
      T=float(request.get('tolerance') or 0)
      data=dict(reg,**(reference_frame.registration_text(reg,T) if T>0 else {}))
     elif self.path.endswith('/frame'):
      key=request['scene'];frame,render,source=precision.frame(key)
      data=dict(frame=frame,source_sha256=key,render_url=(f'http://127.0.0.1:{server.server_port}/{secret}/precision/render.ply?scene={key}' if render.resolve()!=source.resolve() else None))
     else:
      if self.path.endswith('/pick'):data=precision.infer(request)
      elif self.path.endswith('/pick-layers'):data=precision.layers(request)  # LRP layers after the click
      elif self.path.endswith('/failure'):data=precision.failure(request)
      elif self.path.endswith('/list'):data=dict(tokens=list(precision.recorded),folder=str(precision.record_root))
      elif self.path.endswith('/commit'):data=precision.commit(request)
      elif self.path.endswith('/profile'):data=precision.profile(request)  # light along the ray (chart)
      elif self.path.endswith('/baselines'):data=precision.baselines(request)  # Median depth, Max-contribution
      elif self.path.endswith('/added-methods'):
       import picking_methods;data=dict(methods=picking_methods.listing(),version=picking_methods.VERSION)
      elif self.path.endswith('/added'):data=precision.added(request)  # added methods (picking_methods)
      elif self.path.endswith('/export'):
       data=precision.export(request['tokens']);kind='application/zip';disposition='attachment; filename="R18-R7-recorded-points.zip"'
      else:raise ValueError('Unknown precision operation')
     raw=data if isinstance(data,bytes) else json.dumps(data,allow_nan=False).encode();status=200
    except Exception as e:raw=json.dumps(self.failed(e)).encode();status=400
    self.send_response(status);self.send_header('Access-Control-Allow-Origin',origin);self.send_header('Content-Type',kind);self.send_header('Content-Length',str(len(raw)))
    if disposition:self.send_header('Content-Disposition',disposition)
    self.end_headers();self.wfile.write(raw);return
   if self.path.startswith('/'+secret+'/mesh/') and self.headers.get('Origin')==origin:
    try:
     n=int(self.headers['Content-Length'])
     if not 0<n<=1024*1024:raise ValueError('Invalid request size')
     raw=json.dumps(meshes.handle(self.path.rsplit('/',1)[1],json.loads(self.rfile.read(n))),allow_nan=False).encode();status=200
    except Exception as e:raw=json.dumps(self.failed(e)).encode();status=400
    self.send_response(status);self.send_header('Access-Control-Allow-Origin',origin);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw);return
   if self.path.startswith('/'+secret+'/session/') and self.headers.get('Origin')==origin:
    try:
     n=int(self.headers['Content-Length'])
     if not 0<n<=64*1024*1024:raise ValueError('Invalid request size')
     data=sessions.handle(self.path.rsplit('/',1)[1],json.loads(self.rfile.read(n)));raw=json.dumps(data,allow_nan=False).encode();status=200
    except Exception as e:raw=json.dumps(self.failed(e)).encode();status=400
    self.send_response(status);self.send_header('Access-Control-Allow-Origin',origin);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw);return
   if self.path.startswith('/'+secret+'/centres/') and self.headers.get('Origin')==origin:
    try:
     from urllib.parse import urlparse,parse_qs
     url=urlparse(self.path);n=int(self.headers['Content-Length'])
     if not 0<n<=512*1024*1024:raise ValueError('Invalid request size')
     body=self.rfile.read(n)
     with lock:
      if url.path.endswith('/register'):answer=centres.register(parse_qs(url.query)['scene'][0],body)
      elif url.path.endswith('/neighbors'):answer=centres.query(json.loads(body))
      else:raise ValueError('Unknown centre operation')
     raw=json.dumps(answer).encode();status=200
    except Exception as e:raw=json.dumps(self.failed(e)).encode();status=400
    self.send_response(status);self.send_header('Access-Control-Allow-Origin',origin);self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw);return
   if self.path!='/'+secret or self.headers.get('Origin')!=origin:return self.send_error(403)
   try:
    n=int(self.headers['Content-Length'])
    if not 0<n<8192:raise ValueError('Invalid request')
    q=json.loads(self.rfile.read(n));key=q['scene']
    if len(key)!=64 or any(c not in '0123456789abcdefABCDEF' for c in key):raise ValueError('Unknown scene')
    with precision.lock:
     precision.ensure(key)
     data=project_ring(geom(key,precision.stamp),q['C'],q['r'],q['camera'],precision.scene.prepared.frame['origin'])
   except Exception as e:data=self.failed(e)
   raw=json.dumps(data,allow_nan=False).encode();self.send_response(200);self.send_header('Access-Control-Allow-Origin',origin);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw)
  def log_message(self,*args):pass
 server=Server(('127.0.0.1',port),Handler);server.daemon_threads=True
 threading.Thread(target=server.serve_forever,daemon=True,name='http').start()
 app_log.write('service ready · port '+str(port))
 alive=app_log.process_watch(parent);why='closed by the app'
 # the service ends when the app closes (/shutdown); if the control process was closed by force, it stays while
 # the page uses it (the page calls it every 30 s) and ends after 5 minutes with no requests
 while not stopping.wait(5):
  if not alive() and time.monotonic()-last[0]>300:why='control process gone and no request for 5 minutes';break
 server.shutdown();server.server_close();centres.close();precision.close()
 app_log.write('service stopped · '+why)

class Supervisor:
 """Start, check and restart of the .NET host («host») and of the measurement service («service»)."""
 def __init__(self):
  self.secret=secrets.token_urlsafe(28);self.origin=None;self.closing=False;self.lock=threading.Lock()
  self.procs={};self.reported=set()
  self.ports={k:self.free_port() for k in ('host','service')}
  self.env=dict(os.environ,SWLAB_PROFILE_ROOT=str(profile),
                DOTNET_ROOT_X64=str(ROOT/'runtime/dotnet'),DOTNET_ROOT=str(ROOT/'runtime/dotnet'),RAYPICK_HOST_LOG=str(app_log.FOLDER/'host.log'))
 @staticmethod
 def free_port():
  import socket
  with socket.socket() as k:
   k.bind(('127.0.0.1',0));return k.getsockname()[1]
 def start_host(self,again=False):
  command=[str(VIEW/'SplatWorksLab.exe'),'--serve-only','--port',str(self.ports['host']),'--parent',str(os.getpid())]
  if again:command.append('--restart')
  proc=self.procs['host']=subprocess.Popen(command,env=self.env,cwd=VIEW)
  for _ in range(300):
   if proc.poll() is not None:raise RuntimeError(f'Viewer host exited with code {proc.returncode}. See {VIEW/"startup-error.txt"}')
   try:
    cf=json.loads((VIEW/'runtime.json').read_text());assert cf['pid']==proc.pid;self.origin=cf['url'];break
   except (AssertionError,OSError,ValueError,KeyError):time.sleep(.1)
  else:raise TimeoutError('Viewer host unavailable')
  app_log.write('host '+('restarted' if again else 'started')+' · pid '+str(proc.pid)+' · '+self.origin)
 def start_service(self,again=False):
  from urllib.request import urlopen
  log=app_log.FOLDER/'python_service.log';app_log.rotate(log)
  env=dict(self.env,RAYPICK_SECRET=self.secret,PYTHONIOENCODING='utf-8',RAYPICK_RESUME='1' if again else '0')
  command=[sys.executable,'-B',str(ROOT/'launch.py'),'--service',str(self.ports['service']),self.origin,str(os.getpid())]
  if '--test-host' in sys.argv:command.append('--test-host')
  try:out=log.open('ab')
  except OSError:out=None
  proc=self.procs['service']=subprocess.Popen(command,env=env,cwd=ROOT,stdin=subprocess.DEVNULL,stdout=out,stderr=out,creationflags=subprocess.CREATE_NO_WINDOW)
  if out:out.close()
  for _ in range(600):
   if proc.poll() is not None:raise RuntimeError(f'Measurement service exited with code {proc.returncode}. See {log}')
   try:
    with urlopen(f'http://127.0.0.1:{self.ports["service"]}/{self.secret}/ping',timeout=2) as r:
     if json.load(r).get('pid')==proc.pid:break
   except (OSError,ValueError):time.sleep(.1)
  else:raise TimeoutError('Measurement service unavailable')
  app_log.write('measurement service '+('restarted' if again else 'started')+' · pid '+str(proc.pid)+' · port '+str(self.ports['service']))
 def status(self):
  return {k:'running' if p.poll() is None else 'stopped' for k,p in self.procs.items()}
 def watch(self):
  while not self.closing:
   for k,p in list(self.procs.items()):
    if p.poll() is not None and p.pid not in self.reported and not self.closing:
     self.reported.add(p.pid);app_log.write('ERROR · '+('host' if k=='host' else 'measurement service')+' stopped unexpectedly · pid '+str(p.pid)+' · exit code '+str(p.returncode))
   time.sleep(1)
 def restart(self,what):
  with self.lock:
   for k in what:
    if k not in self.procs:raise ValueError('Unknown service')
    p=self.procs[k]
    if p.poll() is None:
     app_log.write(k+' did not respond: closed by the restart · pid '+str(p.pid));self.reported.add(p.pid);p.kill()
    p.wait(timeout=10)
    (self.start_host if k=='host' else self.start_service)(again=True)
   return self.status()
 def control(self):
  """Control port for the page: status, restart, line in the log."""
  sup=self
  class Handler(BaseHTTPRequestHandler):
   def do_POST(self):
    if self.headers.get('Origin')!=sup.origin or not self.path.startswith('/'+sup.secret+'/'):return self.send_error(403)
    try:
     n=int(self.headers.get('Content-Length') or 0)
     if not 0<=n<=65536:raise ValueError('Invalid request size')
     q=json.loads(self.rfile.read(n) or b'{}');op=self.path.rsplit('/',1)[1]
     if op=='status':data=sup.status()
     elif op=='restart':data=sup.restart([str(k) for k in q.get('what') or []])
     elif op=='log':app_log.write('page · '+str(q.get('text',''))[:1000].replace('\n',' '));data=dict(ok=True)
     else:raise ValueError('Unknown operation')
     status=200
    except Exception as e:app_log.error('control',e);data=dict(error=error_text(e));status=400
    raw=json.dumps(data).encode()
    self.send_response(status);self.send_header('Access-Control-Allow-Origin',sup.origin);self.send_header('Content-Type','application/json');self.send_header('Content-Length',str(len(raw)));self.end_headers();self.wfile.write(raw)
   def log_message(self,*args):pass
  server=Server(('127.0.0.1',0),Handler);server.daemon_threads=True
  threading.Thread(target=server.serve_forever,daemon=True,name='control').start();return server
 def close(self):
  self.closing=True
  p=self.procs.get('service')
  if p and p.poll() is None:
   try:
    from urllib.request import urlopen
    urlopen(f'http://127.0.0.1:{self.ports["service"]}/{self.secret}/shutdown',data=b'{}',timeout=3).close();p.wait(timeout=20)
   except Exception as e:app_log.error('closing the measurement service',e)
   if p.poll() is None:p.terminate();p.wait()
  p=self.procs.get('host')
  if p and p.poll() is None:p.terminate();p.wait()

def main():
 app_log.write('RayPick started · Python '+sys.version.split()[0]+' · pid '+str(os.getpid())+' · '+str(ROOT))
 profile.mkdir(parents=True,exist_ok=True)
 use_temp_off_system_drive()
 sup=Supervisor();server=sup.control();end='closed'
 p=VIEW/'app/index.html';import re
 ports=(sup.ports['service'],server.server_port)
 html=p.read_text(encoding='utf8');html=re.sub(r"(connect-src 'self')(?: http://127\.0\.0\.1:\d+)*",lambda m:m[1]+''.join(f' http://127.0.0.1:{k}' for k in ports),html);p.write_text(html,encoding='utf8')
 (VIEW/'app/probe-endpoint.json').write_text(json.dumps({'url':f'http://127.0.0.1:{ports[0]}/{sup.secret}','control':f'http://127.0.0.1:{ports[1]}/{sup.secret}'}))
 try:
  sup.start_host();sup.start_service()
  threading.Thread(target=sup.watch,daemon=True,name='watch').start()
  origin=sup.origin
  if '--test-host' in sys.argv:
   while True:time.sleep(1)
  else:
   paths=[Path(os.environ['ProgramFiles'])/'Google/Chrome/Application/chrome.exe',Path(os.environ['ProgramFiles(x86)'])/'Microsoft/Edge/Application/msedge.exe']
   browser=next((p for p in paths if p.exists()),None)
   if browser is None:raise RuntimeError('Install Microsoft Edge or Google Chrome to open the viewer.')
   # temporary Chrome profile in the app folder (cache\browser), not in %TEMP% on the system disk; what is left by earlier
   # forced closings is deleted here, at the next start
   browsers=cache_locations.browser_root();browsers.mkdir(parents=True,exist_ok=True);clean_browser_leftovers(browsers)
   with tempfile.TemporaryDirectory(prefix='R5-browser-',dir=str(browsers),ignore_cleanup_errors=True) as d:
    extra=['--remote-debugging-port=0'] if '--personal-smoke' in sys.argv else []
    if extra:extra.extend(['--proxy-server=http://127.0.0.1:9','--proxy-bypass-list=localhost;127.0.0.1','--disable-background-networking'])
    if extra:(profile/'test-browser.txt').write_text(d,encoding='utf-8')
    receipt=os.environ.get('RC4_NATIVE_RESULT')
    if receipt:
     # Campaign contracts express both CSS and framebuffer dimensions in the locked raster.
     extra.append('--force-device-scale-factor=1')
    command=[str(browser),*extra,'--no-first-run','--lang=en-US','--disable-sync','--disable-background-mode','--no-default-browser-check','--window-size=1440,1000','--user-data-dir='+d,'--app='+origin]
    app_log.write('window opened · '+browser.name)
    if not receipt:
     # a window ended by force (Task Manager, a crash of the browser) is written in the log and closes the app
     # normally; only a browser that does not start at all is an error of RayPick
     opened=time.monotonic();rc=subprocess.run(command).returncode
     if rc and time.monotonic()-opened<8:raise RuntimeError(f'{browser.name} did not start (exit code {rc}).')
     if rc:app_log.write(f'ERROR · window ended by force · exit code {rc}')
    else:
     with subprocess.Popen(command) as window:
      while not Path(receipt).exists():
       if window.poll() is not None:raise RuntimeError('The campaign window closed before its completion record was saved. Relaunch to resume.')
       if sup.procs['host'].poll() is not None:
        window.terminate();raise RuntimeError('The native viewer stopped during the campaign.')
       time.sleep(.5)
      if window.poll() is None:window.terminate()
      window.wait()
     outcome=json.loads(Path(receipt).read_text(encoding='utf-8-sig'))
     if outcome.get('passed') is False:raise RuntimeError('Native validation failed: '+str(outcome.get('error','See the run record.')))
    app_log.write('window closed')
 except BaseException as e:
  end='closed after an error';app_log.error('RayPick',e);raise
 finally:
  sup.close();server.shutdown();server.server_close()
  app_log.write('RayPick '+end)
if __name__=='__main__':
 app_log.install()
 if SERVICE:
  k=sys.argv.index('--service');service(int(sys.argv[k+1]),os.environ['RAYPICK_SECRET'],sys.argv[k+2],int(sys.argv[k+3]))
 else:main()

