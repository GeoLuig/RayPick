import {layerRGB} from './jumps.mjs';
export function analyse(samples,T,C,r){
 const jumps=[],groups=[];
 for(let i=1;i<samples.length;i++){
  const lo=samples[i-1],hi=samples[i],rise=hi.alpha-lo.alpha;
  if(rise<=0)continue;
  const z=hi.depth,prev=jumps.at(-1),gap=prev?z-prev.z:null;
  const j={z,rise,alpha:hi.alpha,rgb:layerRGB([lo,hi],{start:lo.depth,end:z}),previous:gap,next:null,saturated:hi.alpha===1,quantum:1/255};
  if(prev)prev.next=gap;
  let g=groups.at(-1);
  // Bound the total span; a resolved plateau wider than half the project band splits the group.
  if(!g||z-g.start>T||gap>T/2){g={id:groups.length+1,start:z,end:z,members:[],rise:0};groups.push(g)}
  j.group=g.id;g.end=z;g.rise+=rise;g.members.push(jumps.length);jumps.push(j);
 }
 for(const g of groups){
  let mass=0;g.z=0;for(const i of g.members)g.z+=jumps[i].z*jumps[i].rise/g.rise;
  for(const i of g.members){mass+=jumps[i].rise;if(mass>=g.rise/2){g.median=jumps[i].z;break}}
  g.width=g.end-g.start;g.dispersion=Math.sqrt(g.members.reduce((s,i)=>s+jumps[i].rise*(jumps[i].z-g.z)**2,0)/g.rise);
  g.weak=g.rise+1e-12<.08;g.xyz=C.map((c,i)=>c+r[i]*g.z)
 }
 const strong=groups.filter(g=>!g.weak);
 return {jumps,groups,status:strong.length>1?'AMBIGUOUS':strong.length?'COHERENT':groups.length?'LOW SUPPORT':'NO RELIABLE SURFACE',significant:strong.length};
}
