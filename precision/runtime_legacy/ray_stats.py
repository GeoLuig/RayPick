"""One covariance decomposition per click, with no persistent geometry cache."""
import numpy as np
def eigensystem(a):
 if isinstance(a,dict) and '_r9_eigen' in a:return a['_r9_eigen']
 value=np.linalg.eigh(a['cov'])
 if isinstance(a,dict):a['_r9_eigen']=value
 return value
def conditional(a):
 if isinstance(a,dict) and '_r9_conditional' in a:return a['_r9_conditional']
 lam,V=eigensystem(a);Pr=((V/np.maximum(lam,1e-20)[:,None,:])@V.transpose(0,2,1))@a['r'];den=Pr@a['r']
 z=np.einsum('ij,ij->i',Pr,a['pts']-a['C'])/den;sd=1/np.sqrt(den);value=z,sd
 if isinstance(a,dict):a['_r9_conditional']=value
 return value
