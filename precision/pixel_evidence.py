import numpy as np

class Duplicated:
    def __init__(self,tree,table,shift,copies):
        self.tree,self.table,self.shift,self.copies=tree,table,np.asarray(shift),copies
        self.n=len(table)
    def query(self,point,k=1):
        if self.copies==1:
            return self.tree.query(point,k)
        choices=[self.tree.query(np.asarray(point)-i*self.shift,k) for i in range(self.copies)]
        d=np.concatenate([q[0] for q in choices])
        ids=np.concatenate([q[1]+i*self.n for i,q in enumerate(choices)])
        order=np.argsort(d,kind='stable')[:k]
        return d[order],ids[order]
    def __getitem__(self,key):
        ids,columns=key
        ids=np.asarray(ids)
        result=np.asarray(self.table[ids%self.n,columns],dtype=float).copy()
        result[:,:3]+=(ids//self.n)[:,None]*self.shift
        return result

def evidence(cap,geometry,table,fields):
    C=np.array(cap['record']['C']);r=np.array(cap['record']['r']);r/=np.linalg.norm(r)
    mv=np.array(cap['V']).reshape(4,4).T@np.array(cap['M']).reshape(4,4).T
    inv=np.linalg.inv(mv)
    invmodel=np.linalg.inv(np.array(cap['M']).reshape(4,4).T)
    p=cap['P']
    idxmap={};found=[];pixels=[];errors=[];unmatched=0;matched_positions={}
    for pixel in cap['pixels']:
        events=np.array(pixel['events'],dtype=float)
        records=[]
        if len(events):
            eye=np.column_stack([events[:,2]/p[0],events[:,3]/p[5],-events[:,1],np.ones(len(events))])
            xyz=(eye@inv.T)[:,:3]
            for i,X in enumerate(xyz):
                key=tuple(X)
                if key not in matched_positions:matched_positions[key]=geometry.query(X,2)
                dist,ix=matched_positions[key]
                if dist[0]>.00025:
                    unmatched+=1;continue
                gid=int(ix[0])
                if gid not in idxmap:
                    idxmap[gid]=len(found);found.append(gid)
                records.append((idxmap[gid],float(events[i,4]),float(events[i,0])))
                errors.append(float(dist[0]))
        dr=(invmodel@np.r_[pixel['ray']['direction'],0.])[:3]
        dr/=np.linalg.norm(dr)
        pixels.append(dict(ids=[q[0] for q in records],alpha=[q[1] for q in records],order=[q[2] for q in records],
                           dx=pixel['dx'],dy=pixel['dy'],cos=pixel['cos'],r=dr.tolist()))
    if not found:raise ValueError('The rendered Gaussian centres do not match the source geometry')
    raw=np.array(table[np.array(found)%len(table)],dtype=float)
    centres=geometry[np.array(found),slice(0,3)]
    rot=rotation(raw[:,[fields.index('rot_'+str(i)) for i in range(4)]])
    scale=np.exp(raw[:,[fields.index('scale_'+str(i)) for i in range(3)]])
    invsigma=rot/np.maximum(scale[:,None,:],1e-12)
    precision=invsigma@np.transpose(invsigma,(0,2,1))
    op=1/(1+np.exp(-np.clip(raw[:,fields.index('opacity')],-80,80)))
    return C,r,pixels,centres,precision,op,dict(match_error=max(errors,default=0),unmatched=unmatched,source_indices=found,
                                              events=sum(len(p['events']) for p in cap['pixels']))

def rotation(q):
    q=q/np.linalg.norm(q,axis=1)[:,None];w,x,y,z=q.T
    return np.stack([1-2*(y*y+z*z),2*(x*y-w*z),2*(x*z+w*y),2*(x*y+w*z),1-2*(x*x+z*z),2*(y*z-w*x),2*(x*z-w*y),2*(y*z+w*x),1-2*(x*x+y*y)],axis=1).reshape(-1,3,3)
