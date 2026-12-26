// Diagnostic surface estimator. All decision thresholds are dimensionless opacity
// or multiples of the acquisition's depth step. The cloud is used only afterwards.
export function surfacePick(samples, step, {plateauSteps=3,minRise=.08,observe=null}={}){
 const version='opacity-transition-v1';
 if(!(step>0)||!Array.isArray(samples)||samples.length<3)return {version,status:'INSUFFICIENT DATA'};
 const groups=[];
 let last=null;
 for(let i=1;i<samples.length;i++){
  const a=samples[i-1],b=samples[i],rise=b.alpha-a.alpha;
  if(![a.depth,b.depth,a.alpha,b.alpha].every(Number.isFinite)||b.depth<=a.depth||rise< -1/255-1e-8)
   return {version,status:'INVALID PROFILE'};
  if(rise<1/255-1e-8)continue;
  if(!last||a.depth-last.end>plateauSteps*step){
   last={start:a.depth,end:b.depth,mass:0,edges:[]};groups.push(last);
  }
  last.edges.push({lo:a.depth,hi:b.depth,rise});last.end=b.depth;last.mass+=rise;
 }
 observe?.(groups);
 const ranked=groups.filter(g=>g.mass>=minRise).sort((a,b)=>b.mass-a.mass||a.start-b.start);
 if(!ranked.length)return {version,status:'NO RESOLVED RISE'};
 const g=ranked[0],quantile=q=>{let mass=0;for(const e of g.edges){mass+=e.rise;if(mass>=q*g.mass)return e;}return g.edges.at(-1);};
 const mid=quantile(.5),left=quantile(.1),right=quantile(.9),peak=Math.max(...g.edges.map(e=>e.rise));
 const ratio=(ranked[1]?.mass||0)/g.mass,depth=(mid.lo+mid.hi)/2;
 const staircase=g.edges.some((e,i)=>i>0&&e.lo-g.edges[i-1].hi>=step*.5&&g.edges.slice(0,i).reduce((s,v)=>s+v.rise,0)>=g.mass*.15&&g.edges.slice(i).reduce((s,v)=>s+v.rise,0)>=g.mass*.15);
 const shape=peak>=.75*g.mass?'SHARP JUMP':staircase?'STAIRCASE':'DISTRIBUTED RISE';
 const status=samples[0].alpha>=minRise||mid.hi-mid.lo>step*2?'UNDERRESOLVED':ratio>=.75?'COMPETING SURFACES':'CANDIDATE';
 return {version,status,shape,depth,bracket:[mid.lo,mid.hi],halfBracket:(mid.hi-mid.lo)/2,transition:[left.lo,right.hi],transitionWidth:right.hi-left.lo,opacityRise:g.mass,competitionRatio:ratio,step,plateauSteps,minRise,alternatives:ranked.slice(1).map(v=>({start:v.start,end:v.end,opacityRise:v.mass})),definition:'Midpoint of the observed interval crossing half the dominant local opacity rise. Half-bracket is sampling resolution in source units.'};
}

export function classifySurface(trace){
 const result=surfacePick(trace.samples,trace.lock?.profileStep);
 if(result.status==='CANDIDATE'){
  const tests=[2,4].map(plateauSteps=>surfacePick(trace.samples,trace.lock.profileStep,{plateauSteps}));
  result.sensitivity=Math.max(...tests.map(v=>Math.abs(v.depth-result.depth)));
  if(tests.some(v=>v.status!=='CANDIDATE')||result.sensitivity>2*result.step)result.status='UNSTABLE';
  if(trace.sampling?.unresolvedIntervals?.length||trace.opacityStatus==='FAIL')result.status='UNDERRESOLVED';
 }
 return result;
}
