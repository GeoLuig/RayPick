"""Load only geometry and scalar opacity. Rows are XYZ, axis scales, quaternion wxyz, alpha."""
import ctypes as ct
from pathlib import Path
import json,zipfile,os
import numpy as np

def prepared_gaussians(table,fields):
    """Build the historical BVH representation after the double-precision shift."""
    names=['x','y','z','scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3','opacity']
    out=np.empty((len(table),len(names)),dtype=np.float32)
    for i,k in enumerate(names):out[:,i]=table[:,fields.index(k)]
    np.exp(out[:,3:6],out=out[:,3:6])
    out[:,10]=1/(1+np.exp(-np.clip(out[:,10],-80,80)))
    return out

def ply(path):
    fields=[]
    with path.open('rb') as f:
        while True:
            line=f.readline().decode().strip()
            if line.startswith('element vertex '):n=int(line.split()[-1])
            if line.startswith('property '):
                _,kind,name=line.split();assert kind=='float';fields.append((name,'<f4'))
            if line=='end_header':break
            if not line:raise ValueError('Invalid header')
        data=np.memmap(path,mode='r',offset=f.tell(),dtype=fields,shape=(n,))
    out=np.empty((n,11),np.float32)
    for i,k in enumerate(['x','y','z','scale_0','scale_1','scale_2','rot_0','rot_1','rot_2','rot_3','opacity']):
        out[:,i]=data[k]
    np.exp(out[:,3:6],out=out[:,3:6]);out[:,10]=1/(1+np.exp(-np.clip(out[:,10],-80,80)))
    return out

def webp(data):
    decoder=os.environ.get('WEBP_DLL')
    if not decoder:raise RuntimeError('Standalone SOG geometry analysis is unavailable; use original PLY.')
    lib=ct.CDLL(decoder)
    fn=lib.WebPDecodeRGBA;fn.restype=ct.POINTER(ct.c_ubyte)
    fn.argtypes=[ct.c_char_p,ct.c_size_t,ct.POINTER(ct.c_int),ct.POINTER(ct.c_int)]
    w,h=ct.c_int(),ct.c_int();ptr=fn(data,len(data),ct.byref(w),ct.byref(h))
    if not ptr:raise ValueError('WebP decode')
    try:return np.ctypeslib.as_array(ptr,shape=(w.value*h.value,4)).copy()
    finally:lib.WebPFree.argtypes=[ct.c_void_p];lib.WebPFree(ptr)

def sog(read):
    m=json.loads(read('meta.json'));assert m['version']==2
    n=m['count'];out=np.empty((n,11),np.float32)
    def tex(k,i=0):return webp(read(m[k]['files'][i]))[:n]
    q=(tex('means',1)[:,:3].astype(float)*256+tex('means')[:,:3])/65535
    v=m['means']['mins']+q*(np.array(m['means']['maxs'])-m['means']['mins'])
    out[:,:3]=np.sign(v)*np.expm1(abs(v))
    out[:,3:6]=np.exp(np.array(m['scales']['codebook'])[tex('scales')[:,:3]])
    qt=tex('quats');mode=qt[:,3].astype(int)-252;assert np.all((mode>=0)&(mode<4))
    abc=(qt[:,:3]/255*2-1)/np.sqrt(2);missing=np.sqrt(np.maximum(0,1-(abc**2).sum(1)))
    for j in range(4):
        mask=mode==j;cols=[i for i in range(4) if i!=j];out[mask,6+j]=missing[mask]
        for k,col in enumerate(cols):out[mask,6+col]=abc[mask,k]
    out[:,10]=tex('sh0')[:,3]/255
    return out

def model(path,level=None):
    if path.suffix=='.ply':return ply(path)
    if path.suffix=='.sog':
        with zipfile.ZipFile(path) as z:return sog(z.read)
    m=json.loads(path.read_text());parts={}
    def visit(node):
        if 'lods' in node:
            v=node['lods'][str(level)];parts.setdefault(v['file'],[]).append((v['offset'],v['count']))
        for child in node.get('children',[]):visit(child)
    visit(m['tree']);out=np.empty((sum(n for rows in parts.values() for _,n in rows),11),np.float32);start=0
    for index,rows in sorted(parts.items()):
        base=(path.parent/m['filenames'][index]).parent
        block=sog(lambda name:(base/name).read_bytes())
        for offset,n in sorted(rows):
            out[start:start+n]=block[offset:offset+n];start+=n
    return out
