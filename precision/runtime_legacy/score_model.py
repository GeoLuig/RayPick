"""Small deterministic histogram boosting model using NumPy only.

Offline E57 labels train a score; inference accepts normalized GS features only.
The score is not a calibrated probability of accuracy and is not a user warning.
"""
import numpy as np

def sigmoid(x):return 1/(1+np.exp(-np.clip(x,-30,30)))

def predict_tree(tree,X):
 result=np.zeros(len(X))
 def visit(node,ids):
  if 'value' in node:result[ids]=node['value'];return
  mask=X[ids,node['feature']]<=node['threshold']
  visit(node['left'],ids[mask]);visit(node['right'],ids[~mask])
 visit(tree,np.arange(len(X)))
 return result

def predict(model,X):
 X=np.asarray(X)[:,model['columns']];score=np.full(len(X),model['intercept'])
 for tree in model['trees']:score+=model['rate']*predict_tree(tree,X)
 return sigmoid(score)

def train(X,y,weight,rounds=60):
 # Remove proposal identity and displacement from the old output. Candidate
 # quality is scored symmetrically; the conservative selector compares scores.
 columns=[i for i in range(X.shape[1]) if i not in (0,7,8)]
 X=np.asarray(X)[:,columns];y=np.array(y,float);w=np.array(weight,float)*(1+2*(1-y))
 thresholds=[np.unique(np.quantile(X[:,j],np.linspace(.025,.975,24))) for j in range(X.shape[1])]
 bins=np.column_stack([np.searchsorted(c,X[:,j],side='left') for j,c in enumerate(thresholds)]).astype(np.uint8)
 prior=float(np.clip(np.average(y,weights=w),.01,.99));intercept=float(np.log(prior/(1-prior)));score=np.full(len(X),intercept)
 model=dict(columns=columns,intercept=intercept,rate=.12,trees=[],rounds=rounds,max_depth=3,min_case_weight=12.,l2=5.)
 for iteration in range(rounds):
  probability=sigmoid(score);gradient=w*(probability-y);hessian=w*probability*(1-probability)
  def fit_node(ids,depth):
   G=gradient[ids].sum();H=hessian[ids].sum();W=w[ids].sum();value=float(np.clip(-G/(H+5.),-2.,2.))
   if depth==3 or W<24:return dict(value=value)
   best=None;gain_best=1e-5;parent=G*G/(H+5.)
   for j,cuts in enumerate(thresholds):
    n=len(cuts)+1;bb=bins[ids,j]
    gw=np.cumsum(np.bincount(bb,weights=gradient[ids],minlength=n))[:-1]
    hw=np.cumsum(np.bincount(bb,weights=hessian[ids],minlength=n))[:-1]
    cw=np.cumsum(np.bincount(bb,weights=w[ids],minlength=n))[:-1]
    gains=gw*gw/(hw+5.)+(G-gw)**2/(H-hw+5.)-parent
    gains[(cw<12)|(W-cw<12)]=-np.inf
    k=int(np.argmax(gains))
    if gains[k]>gain_best:gain_best=float(gains[k]);best=(j,k)
   if best is None:return dict(value=value)
   j,k=best;mask=bins[ids,j]<=k
   return dict(feature=j,threshold=float(thresholds[j][k]),left=fit_node(ids[mask],depth+1),right=fit_node(ids[~mask],depth+1))
  tree=fit_node(np.arange(len(X)),0);model['trees'].append(tree);score+=model['rate']*predict_tree(tree,X)
 return model
