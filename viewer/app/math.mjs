export const add=(a,b)=>a.map((v,i)=>v+b[i]);
export const sub=(a,b)=>a.map((v,i)=>v-b[i]);
export const mul=(a,s)=>a.map(v=>v*s);
export const dot=(a,b)=>a.reduce((s,v,i)=>s+v*b[i],0);
export const unit=a=>mul(a,1/Math.hypot(...a));
export const cross=(a,b)=>[a[1]*b[2]-a[2]*b[1],a[2]*b[0]-a[0]*b[2],a[0]*b[1]-a[1]*b[0]];
export const rotate=(v,axis,deg)=>{const t=deg*Math.PI/180,c=Math.cos(t),s=Math.sin(t);return add(add(mul(v,c),mul(cross(axis,v),s)),mul(axis,dot(axis,v)*(1-c)));};
export function projection(c){
 const rows=[c.right,mul(c.up,-1),c.forward],f=c.f,cx=(c.w-1)/2,cy=(c.h-1)/2;
 const r=rows.map(v=>[...v,-dot(v,c.eye)]);
 return r[0].map((v,j)=>f*v+cx*r[2][j]).concat(r[1].map((v,j)=>f*v+cy*r[2][j]),r[2]);
}
export function project(c,p){const v=sub(p,c.eye),z=dot(v,c.forward);return [(c.w-1)/2+c.f*dot(v,c.right)/z,(c.h-1)/2-c.f*dot(v,c.up)/z,z];}

