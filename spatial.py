"""Conservative BVH of truncated Gaussian supports, exact oriented ray reduction."""
import numpy as np
def spread(x):
    x=x.astype(np.uint32)&1023
    for shift,mask in [(16,0x030000ff),(8,0x0300f00f),(4,0x030c30c3),(2,0x09249249)]:
        x=(x|(x<<shift))&mask
    return x
def rotation(q):
    q=q/np.linalg.norm(q,axis=1)[:,None];w,x,y,z=q.T
    return np.stack([1-2*(y*y+z*z),2*(x*y-w*z),2*(x*z+w*y),2*(x*y+w*z),1-2*(x*x+z*z),2*(y*z-w*x),2*(x*z-w*y),2*(y*z+w*x),1-2*(x*x+y*y)],axis=1).reshape(-1,3,3)

class BVH:
    def __init__(self,rows):
        if not np.isfinite(rows).all() or np.any(rows[:,3:6]<=0) or np.any(np.linalg.norm(rows[:,6:10],axis=1)<1e-10):raise ValueError('Invalid geometry')
        xyz=rows[:,:3];low=xyz.min(0);span=np.maximum(xyz.max(0)-low,1e-12)
        key=np.zeros(len(rows),np.uint32)
        for i in range(3):key|=spread(((xyz[:,i]-low[i])/span[i]*1023).astype('I'))<<i
        order=key.argsort(kind='stable');self.rows=rows[order];self.original=order
        # Axis-aligned extents computed from all three rotated scale vectors.
        leaves=[];leaf=32;self.leaf=leaf
        for j in range(0,len(rows),32768):
            b=self.rows[j:j+32768].astype(float);R=rotation(b[:,6:10])
            e=3*np.sqrt(np.sum((R*b[:,None,3:6])**2,axis=2))
            at=np.arange(0,len(b),leaf)
            leaves.append(np.stack([np.minimum.reduceat(b[:,:3]-e,at),np.maximum.reduceat(b[:,:3]+e,at)],axis=1))
        box=np.concatenate(leaves);self.levels=[box]
        while len(box)>1:
            if len(box)%2:box=np.concatenate([box,box[-1:]])
            box=np.stack([np.minimum(box[::2,0],box[1::2,0]),np.maximum(box[::2,1],box[1::2,1])],axis=1)
            self.levels.append(box)
        self.bytes=self.rows.nbytes+self.original.nbytes+sum(v.nbytes for v in self.levels)
    def query(self,C,r):
        ids=np.array([0])
        for level in reversed(range(len(self.levels))):
            b=self.levels[level][ids];near=np.zeros(len(b));far=np.full(len(b),np.inf)
            for k in range(3):
                if abs(r[k])<1e-14:far[(C[k]<b[:,0,k])|(C[k]>b[:,1,k])]=-1
                else:
                    t=(b[:,:,k]-C[k])/r[k];near=np.maximum(near,t.min(1));far=np.minimum(far,t.max(1))
            ids=ids[near<=far]
            if level:
                ids=(2*ids[:,None]+[0,1]).ravel();ids=ids[ids<len(self.levels[level-1])]
        ids=(ids[:,None]*self.leaf+np.arange(self.leaf)).ravel();ids=ids[ids<len(self.rows)]
        b=self.rows[ids].astype(float);R=rotation(b[:,6:10]);scale=b[:,3:6]
        d=np.einsum('nij,i->nj',R,r)/scale
        v=np.einsum('nij,ni->nj',R,b[:,:3]-C)/scale
        sig=1/np.linalg.norm(d,axis=1);t=(v*d).sum(1)*sig**2
        perp=np.sum((v-t[:,None]*d)**2,axis=1);keep=(perp<9)&(t+sig*np.sqrt(np.maximum(0,9-perp))>0)
        ix=np.argsort(scale,axis=1);normal=R[np.arange(len(b)),:,ix[:,0]]
        return dict(mu=b[keep,:3],s=np.take_along_axis(scale,ix,1)[keep],normal=normal[keep],alpha=b[keep,10],t=t[keep],sig=sig[keep],q=perp[keep],ids=self.original[ids[keep]])
