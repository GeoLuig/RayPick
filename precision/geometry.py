import ctypes as ct
import hashlib
import json
from pathlib import Path

import numpy as np

ROOT = Path(__file__).resolve().parent
BASE = ROOT  # Packaged DLL; numeric implementation unchanged.


def read(path):
    return json.loads(Path(path).read_text(encoding='utf-8-sig'))


def sha(path):
    h = hashlib.sha256()
    with Path(path).open('rb') as f:
        for block in iter(lambda: f.read(8 << 20), b''):
            h.update(block)
    return h.hexdigest()


class XYZ(ct.Structure):
    _fields_ = [(s, ct.c_double) for s in 'xyz']


lib = ct.CDLL(str(BASE / 'reference_knn.dll'))
ptr = ct.c_void_p
for name, args, result in [
    ('begin', [ct.c_int], ptr), ('append', [ptr, ct.POINTER(XYZ), ct.c_int], ct.c_int),
    ('finish', [ptr], ct.c_int), ('free', [ptr], None), ('load', [ct.c_wchar_p], ptr),
    ('knn', [ptr, ct.c_double, ct.c_double, ct.c_double, ct.POINTER(XYZ),
             ct.POINTER(ct.c_double), ct.POINTER(ct.c_uint32), ct.c_int], ct.c_int)]:
    f = getattr(lib, 'ri_' + name)
    f.argtypes, f.restype = args, result


class Tree:
    def __init__(self, source):
        if isinstance(source, (Path, str)):
            self.handle = lib.ri_load(str(source))
        else:
            self.handle = lib.ri_begin(len(source))
            for i in range(0, len(source), 100000):
                a = np.ascontiguousarray(source[i:i+100000], dtype='float64')
                assert lib.ri_append(self.handle, a.ctypes.data_as(ct.POINTER(XYZ)), len(a)) == len(a)
            assert lib.ri_finish(self.handle) == 1
        assert self.handle

    def query(self, point, k=1):
        p, d2, ix = (XYZ*k)(), (ct.c_double*k)(), (ct.c_uint32*k)()
        assert lib.ri_knn(self.handle, *point, p, d2, ix, k) == k
        return np.sqrt(np.array(d2)), np.array(ix)

    def close(self):
        lib.ri_free(self.handle)


def ply_columns(dataset):
    assert sha(dataset['path']) == dataset['id']
    fields = []
    with open(dataset['path'], 'rb') as f:
        while True:
            line = f.readline().decode().strip()
            if line == 'end_header':
                break
            if line.startswith('element vertex'):
                count = int(line.split()[-1])
            if line.startswith('property'):
                _, kind, name = line.split()
                assert kind == 'float'
                fields.append(name)
        table = np.memmap(dataset['path'], mode='r', dtype='<f4', offset=f.tell(), shape=(count,len(fields)))
    assert fields[:3] == list('xyz')
    return table, fields
