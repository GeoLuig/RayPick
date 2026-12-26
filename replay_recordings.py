"""Offline reproduction of a recorded ZIP/directory, without PLY, E57 or renderer."""
from pathlib import Path
import sys,json,hashlib,zipfile,io
ROOT=Path(__file__).resolve().parent
sys.path.insert(0,str(ROOT/'precision'))
sys.path.insert(0,str(ROOT))
from rc4_backend import install as install_rc4_backend, pca as rc4_pca
install_rc4_backend()
import numpy as np
from picker_r17_final import pick
from dual_r7 import pick_dual
from optimized_r7 import pick_dual as optimized_pick
from rc4_policy import pick_guarded,anchor_context
from precision_service import code_hash,reprojection,runtime_sources

def main():
 if len(sys.argv)!=2:raise SystemExit('Usage: replay_recordings.py <recorded.zip or recordings directory>')
 p=Path(sys.argv[1]);payload_bytes=(ROOT/'precision/picker_model.json').read_bytes();payload=json.loads(payload_bytes)
 model_hash=hashlib.sha256(payload_bytes).hexdigest();current_hash=code_hash();archive=None
 if p.is_file():
  archive=zipfile.ZipFile(p);read=lambda n:archive.read(n);names=archive.namelist()
  manifest=json.loads(read('manifest.json'))
  for f in manifest['files']:
   data=read(f['path']);assert len(data)==f['bytes'] and hashlib.sha256(data).hexdigest()==f['sha256'],f['path']
 else:
  read=lambda n:(p/n).read_bytes();names=[f.relative_to(p).as_posix() for f in p.rglob('*') if f.is_file()]
 rows=[]
 try:
  for name in sorted(n for n in names if n.endswith('/case.json') or n=='case.json'):
   case=json.loads(read(name));prefix=name[:-len('case.json')]
   if not case.get('input'):rows.append(dict(case=name,status='CAPTURE_FAILED',error=case.get('error')));continue
   assert case['model_sha256']==model_hash,'Model differs from recording'
   previous=json.loads(read(prefix+'result.json'))
   drift={}
   if 'runtime_sha256' in case:
    current=runtime_sources()
    drift={k:dict(recorded=v,present=current.get(k)) for k,v in case['runtime_sha256'].items() if v!=current.get(k)}
    numerical={'precision/dual_r7.py','source/frozen_R6b/METHOD_LOCK.json'}
    if case.get('numeric_engine')=='optimized_R7':numerical.add('precision/optimized_r7.py')
    if case.get('numeric_engine') in ('guarded_RC4','guarded_RC4_pca'):numerical.update(('rc4_policy.py','rc4_fitting.py','rc4_prepare.py','rc4_native.py','precision/ray_fit.dll'))
    if case.get('numeric_engine')=='guarded_RC4_pca':numerical.update(('rc4_backend.py','numerics_rc4/stable_fit.py','numerics_rc4/weighted_pca.dll'))
    assert not (numerical & drift.keys()),'Numerical implementation differs from recording'
   allowed_hashes=[current_hash] if case['version']>=3 else [code_hash(optimized=False)]
   if case['version']==1:allowed_hashes.append('e80b3fb987572d9404f946d8c274b2d09834adbeee5863896c1294812a9fc72a')
   assert previous['code_sha256'] in allowed_hashes,'Picker code differs from recording'
   a=dict(np.load(io.BytesIO(read(prefix+case['input'])),allow_pickle=False));ctx=json.loads(read(prefix+case['context']));s=dict(np.load(io.BytesIO(read(prefix+case['scales'])),allow_pickle=False)) if case.get('scales') else None
   mode=case.get('mode','r18')
   if mode=='r18':
    result=pick(a,ctx,case['branch'],s,None,payload);outputs=dict(r18=result)
   else:
    with np.load(io.BytesIO(read(prefix+case['neighbors'])),allow_pickle=False) as packed:
     arrays={k:packed[k] for k in packed.files}
    candidates=[{k:v[i] for k,v in arrays.items()} for i in range(len(arrays['z']))]
    predict=optimized_pick if case.get('numeric_engine')=='optimized_R7' else pick_dual
    if case.get('numeric_engine') in ('guarded_RC4','guarded_RC4_pca'):
     token=rc4_pca.active.set(case.get('numeric_engine')=='guarded_RC4_pca')
     try:
      fit_ctx,anchor=anchor_context(a,ctx,case['branch'],payload)
      outputs=pick_guarded(a,ctx,fit_ctx,anchor,candidates,mode)
     finally:rc4_pca.active.reset(token)
    else:outputs=predict(a,ctx,candidates,mode)
    result=outputs['adaptive' if mode=='adaptive' else 'plane']
   delta=abs(result['depth']-case['expected_depth'])/case['T']
   cap=json.loads(read(prefix+'capture.json'))
   parts={}
   for method in ('plane','adaptive','frozen','r18'):
    q=outputs.get(method)
    if q is None:continue
    expected=previous.get(method,previous)
    project=(np.array(q['xyz'])+case.get('frame',dict(origin=[0,0,0]))['origin']).tolist()
    frame_error=float(np.linalg.norm(np.array(project)-expected.get('project_xyz',expected['xyz'])))
    delta=max(delta,abs(q['depth']-expected['depth'])/case['T'],frame_error/case['T'])
    check=reprojection(cap,q['xyz'],q['depth'],a['C'],a['r'])
    parts[method]=dict(depth=q['depth'],rule=q['rule'],project_xyz=project,project_error=frame_error,reprojection=check)
   rows.append(dict(case=name,status='PASS' if delta<1e-6 else 'FAIL',difference_T=delta,methods=parts,
                    numeric_engine=case.get('numeric_engine','historical_R18' if mode=='r18' else 'reference_R7'),
                    preparation_provenance_changes=drift))
 finally:
  if archive:archive.close()
 print(json.dumps(dict(schema='PrecisionPickerReplayResult',rows=rows),indent=2))
 if not rows or any(q['status']=='FAIL' for q in rows):raise SystemExit(1)
if __name__=='__main__':main()
