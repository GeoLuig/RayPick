import json,subprocess,hashlib
from pathlib import Path
import numpy as np
class Centres:
 # Cache next to the data: the GS centers (<scene hash>-<centers hash>.xyz) are searched next to the
 # PLY (<PLY folder>\_gspicker_cache\CentreIndex), next to the app (cache\CentreIndex) and in the profile (read
 # only); they are written next to the PLY if possible, otherwise next to the app (rules in cache_locations.py).
 # resolve(hash) -> path of the PLY (recent files of the host or catalogue); if not found, the app folder is used.
 def __init__(self,root,profile,resolve=None):self.root=root;self.profile=profile;self.proc=None;self.resolve=resolve
 def _ply(self,key):
  try:return Path(self.resolve(key)) if self.resolve else None
  except Exception:return None
 def folders(self,key):
  import cache_locations as cl
  return cl.read_roots(self._ply(key),'CentreIndex',profile=self.profile)
 def register(self,key,raw):
  if len(key)!=64 or any(c not in '0123456789abcdef' for c in key.lower()):raise ValueError('Invalid dataset id')
  if not raw or len(raw)%12:raise ValueError('Expected XYZ float32')
  values=np.frombuffer(raw,dtype='<f4')
  if not np.isfinite(values).all():raise ValueError('Nonfinite centre')
  name=key+'-'+hashlib.sha256(raw).hexdigest()+'.xyz'
  if any((d/name).exists() for d in self.folders(key)):return dict(token=name,count=len(raw)//12)
  import cache_locations as cl
  dest,note=cl.choose(self._ply(key),'CentreIndex',len(raw))
  if dest is None:raise OSError(cl.no_folder_message('GS Centers cache',note))
  dest.mkdir(parents=True,exist_ok=True)
  file=dest/name
  if not file.exists():
   temp=file.with_suffix('.tmp');temp.write_bytes(raw);temp.replace(file)
  return dict(token=file.name,count=len(raw)//12)
 def close(self):
  if self.proc:
   self.proc.stdin.close()
   try:self.proc.wait(timeout=5)
   except subprocess.TimeoutExpired:self.proc.kill()
 def query(self,q,again=False):
  token=q['token']
  if Path(token).name!=token or not token.endswith('.xyz'):raise ValueError('Invalid centre token')
  file=getattr(self,'_found',{}).get(token)
  if file is None or not file.exists():
   folders=self.folders(token[:64])
   file=next((d/token for d in folders if (d/token).exists()),folders[0]/token)
   if file.exists():self._found=dict(getattr(self,'_found',{}),**{token:file})
  if not file.exists():raise ValueError('Register centres again')
  if self.proc is None or self.proc.poll() is not None:
   self.proc=subprocess.Popen([str(self.root/'runtime/dotnet/dotnet.exe'),str(self.root/'centre-engine/CentreInspector.dll')],stdin=subprocess.PIPE,stdout=subprocess.PIPE,stderr=subprocess.DEVNULL,text=True,encoding='utf8',creationflags=subprocess.CREATE_NO_WINDOW)
  try:
   self.proc.stdin.write(json.dumps(dict(file=str(file),point=q['point'],count=int(q['count'])))+chr(10));self.proc.stdin.flush()
   line=self.proc.stdout.readline()
  except OSError:line=''
  if not line:   # process of the center index stopped: it is restarted only once
   self.proc.kill();self.proc=None
   if not again:return self.query(q,again=True)
   raise RuntimeError('The GC index process stopped. Try the click again.')
  answer=json.loads(line)
  if 'error' in answer:raise ValueError(answer['error'])
  points=np.array([p['xyz'] for p in answer['neighbors']],float)
  answer['pca']=self.pca(points) if len(points)>=2 else None
  answer['outlier']=self.outlier(points,np.array(q['point'],float))
  return answer

 @staticmethod
 def outlier(points,seed):
  if len(points)<9:return None
  distances=np.linalg.norm(points-seed,axis=1);other=points[distances>1e-8]
  pair=np.linalg.norm(points[:,None,:]-points[None,:,:],axis=2);np.fill_diagonal(pair,np.inf)
  nearest=pair.min(1);positive=nearest[nearest>1e-8]
  if len(other)<8 or not len(positive):return None
  spacing=float(np.median(positive));isolation=float(np.linalg.norm(other-seed,axis=1).min()/spacing)
  Q=other.mean(0);eig,B=np.linalg.eigh(np.cov(other.T,bias=True));normal=B[:,0];residual=(other-Q)@normal
  mad=float(1.4826*np.median(abs(residual-np.median(residual))));offset=float(abs((seed-Q)@normal))
  score=offset/max(mad,.25*spacing,1e-9);planar=bool(eig[0]<=.1*max(eig[1],1e-20))
  return dict(radius=float(distances.max()),spacing=spacing,isolation=isolation,planeOffset=offset,planeScore=float(score),planar=planar,alarm=bool(isolation>3 or planar and score>3),definition='Exploratory neighbourhood isolation and leave-centre-out plane residual')
 @staticmethod
 def pca(points):
  center=points.mean(0);offset=points-center;cov=offset.T@offset/len(points);basis=np.eye(3)
  # Same 40-step Jacobi iteration and population covariance as Inspector2Pca.
  for _ in range(40):
   i,j=max([(0,1),(0,2),(1,2)],key=lambda ij:abs(cov[ij]))
   if abs(cov[i,j])<1e-18:break
   angle=.5*np.arctan2(2*cov[i,j],cov[j,j]-cov[i,i]);c,s=np.cos(angle),np.sin(angle)
   transform=np.eye(3);transform[i,i]=transform[j,j]=c;transform[i,j]=s;transform[j,i]=-s
   cov=transform.T@cov@transform;basis=basis@transform
  sigma=np.sqrt(np.maximum(0,np.diag(cov)));corners=[]
  for i in range(8):
   corners.append((center+basis@(np.array([1 if i&(1<<j) else -1 for j in range(3)])*2*sigma)).tolist())
  return dict(center=center.tolist(),axes=basis.T.tolist(),sigmas=sigma.tolist(),corners=corners,definition='Population covariance; ellipsoid semiaxes equal two standard deviations')
