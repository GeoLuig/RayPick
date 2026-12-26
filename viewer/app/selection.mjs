export function segmentDistance(p,a,b){
 const dx=b[0]-a[0],dy=b[1]-a[1],length=dx*dx+dy*dy;
 const t=length?Math.max(0,Math.min(1,((p[0]-a[0])*dx+(p[1]-a[1])*dy)/length)):0;
 return Math.hypot(p[0]-a[0]-t*dx,p[1]-a[1]-t*dy);
}
// Visible points take precedence at vertices; elsewhere the nearest line/curve is selected.
export function hitTest(at,points,shapes,tolerance=8){
 let hit=null,best=tolerance;
 for(const p of points){const d=Math.hypot(at[0]-p.screen[0],at[1]-p.screen[1]);if(p.screen[2]>0&&d<=best){best=d;hit='point:'+p.id;}}
 if(hit&&best<=4)return hit;
 for(const shape of shapes){
  for(let i=1;i<shape.screen.length;i++){const a=shape.screen[i-1],b=shape.screen[i];if(a[2]<=0||b[2]<=0)continue;const d=segmentDistance(at,a,b);if(d<best){best=d;hit='shape:'+shape.id;}}
 }
 return hit;
}
