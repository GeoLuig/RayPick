"""Fixed small histogram model for diagnostic LODO, no hyperparameter search."""
import numpy as np
def sigmoid(x):return 1/(1+np.exp(-np.clip(x,-30,30)))
def tree_predict(tree,X):
 out=np.zeros(len(X))
 def visit(node,ids):
  if not len(ids):return
  if 'value' in node:out[ids]=node['value'];return
  mask=X[ids,node['feature']]<=node['threshold'];visit(node['left'],ids[mask]);visit(node['right'],ids[~mask])
 visit(tree,np.arange(len(X)));return out
def predict(model,X):
 X=np.asarray(X)[:,model['columns']];z=np.full(len(X),model['intercept'])
 for tree in model['trees']:z+=model['rate']*tree_predict(tree,X)
 return sigmoid(z)
def train(X,y,weights,columns):
 X=np.asarray(X)[:,columns];y=np.asarray(y,float);w=np.asarray(weights,float);w=w/w.mean();prior=float(np.clip(np.average(y,weights=w),1e-5,1-1e-5));intercept=float(np.log(prior/(1-prior)));score=np.full(len(X),intercept)
 thresholds=[np.unique(np.quantile(X[:,j],np.linspace(.05,.95,16))) for j in range(X.shape[1])];bins=np.column_stack([np.searchsorted(c,X[:,j],side='left') for j,c in enumerate(thresholds)]).astype(np.uint8)
 model=dict(columns=list(columns),intercept=intercept,rate=.1,trees=[],rounds=40,max_depth=3,min_leaf_weight=20,l2=10,train_rows=len(X))
 for iteration in range(40):
  p=sigmoid(score);g=w*(p-y);h=w*p*(1-p)
  def fit(ids,depth):
   G=g[ids].sum();H=h[ids].sum();W=w[ids].sum();value=float(np.clip(-G/(H+10),-2,2));best=None;bestgain=1e-6
   if depth==3 or W<40:return dict(value=value)
   for j,cuts in enumerate(thresholds):
    n=len(cuts)+1;bb=bins[ids,j];gw=np.cumsum(np.bincount(bb,weights=g[ids],minlength=n))[:-1];hw=np.cumsum(np.bincount(bb,weights=h[ids],minlength=n))[:-1];cw=np.cumsum(np.bincount(bb,weights=w[ids],minlength=n))[:-1]
    gain=gw**2/(hw+10)+(G-gw)**2/(H-hw+10)-G*G/(H+10);gain[(cw<20)|(W-cw<20)]=-np.inf;k=int(np.argmax(gain))
    if gain[k]>bestgain:bestgain=float(gain[k]);best=j,k
   if best is None:return dict(value=value)
   j,k=best;mask=bins[ids,j]<=k
   return dict(feature=int(j),threshold=float(thresholds[j][k]),gain=bestgain,left=fit(ids[mask],depth+1),right=fit(ids[~mask],depth+1))
  tree=fit(np.arange(len(X)),0);model['trees'].append(tree);score+=.1*tree_predict(tree,X)
 return model
