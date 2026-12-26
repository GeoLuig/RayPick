import {surfacePick} from './observed-v1.mjs';
export function groupJumps(samples,step){
 let groups=[];const pick=surfacePick(samples,step,{observe:g=>{groups=g}});
 return groups.map((g,i)=>{
  function crossing(f){let sum=0;for(const e of g.edges){sum+=e.rise;if(sum>=f*g.mass)return e}return g.edges.at(-1)}
  const mid=crossing(.5),lo=crossing(.1).lo,hi=crossing(.9).hi;
  return {id:i+1,start:g.start,end:g.end,z:(mid.lo+mid.hi)/2,rise:g.mass,width:hi-lo,weak:g.mass<.08,dominant:pick.depth===(mid.lo+mid.hi)/2};
 });
}
export function relation(z,groups){const j=groups.find(g=>z>=g.start&&z<=g.end);return j?(j.weak?'weak J':'J')+j.id:'between rises'}

// Effective color in the diagnostic target's compositing space, never the final pixel color.
export function layerRGB(samples,jump){
 const lo=samples.find(s=>s.depth===jump.start),hi=samples.find(s=>s.depth===jump.end);
 if(!lo?.rgbPrefix||!hi?.rgbPrefix)return null;
 const da=(hi.alpha-lo.alpha)*255;
 if(da<8)return null; // subtractions of quantized endpoints are ill-conditioned
 const delta=hi.rgbPrefix.map((v,k)=>v-lo.rgbPrefix[k]);
 if(delta.some(x=>x< -1||x>da+1))return null;
 return delta.map(v=>Math.round(255*Math.max(0,Math.min(1,v/da))));
}
