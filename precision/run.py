from pathlib import Path
import sys,json,numpy as np
D=Path(__file__).resolve().parent
sys.path.insert(0,str(D))
from picker_r17_final import pick
p=Path(sys.argv[1]) if len(sys.argv)>1 else D/'example/case.json'
j=json.loads(p.read_text(encoding='utf-8-sig'));root=p.parent
a=dict(np.load(root/j['input']));c=json.loads((root/j['context']).read_text(encoding='utf-8-sig'));s=dict(np.load(root/j['scales'])) if j.get('scales') else None
payload=json.loads((D/'picker_model.json').read_text(encoding='utf-8-sig'))
out=pick(a,c,j['branch'],s,None,payload)
print(json.dumps(out,indent=2))
