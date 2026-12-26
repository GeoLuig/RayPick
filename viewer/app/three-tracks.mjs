import {layerRGB} from './jumps.mjs';
export const depthX=(z,[a,b])=>32+337*(z-a)/(b-a);
export function intervals(samples,groups){
 return samples.slice(1).map((hi,i)=>{
  const lo=samples[i],rise=hi.alpha-lo.alpha;
  const rgb=layerRGB([lo,hi],{start:lo.depth,end:hi.depth});
  return {lo:lo.depth,hi:hi.depth,alpha:hi.alpha,rise,rgb,weight:rgb?rise:null,jump:groups.find(g=>lo.depth>=g.start&&hi.depth<=g.end)};
 });
}
export function draw({svg,el,q,groups,range,selected,mark,fmt,output,pan}){
 const started=performance.now(),x=z=>depthX(z,range),[a,b]=range,data=intervals(q.samples,groups),planes=q.geometry?.planes||[];
 svg.setAttribute('viewBox','0 0 380 225');svg.replaceChildren();
 const line=(x1,y1,x2,y2,stroke,extra={})=>el('line',{x1,y1,x2,y2,stroke,...extra});
 const label=(xx,yy,s)=>el('text',{x:xx,y:yy},s);
 for(const [h,text] of [[20,'A(D)'],[118,'ΔA'],[175,'RGB']])label(2,h,text);
 for(const y of [25,65,105,125,160,169,186])line(32,y,369,y,'#394149');
 const yy=v=>105-80*v;
 const colors=data.some(d=>d.rgb);
 if(selected?.type==='J'){
  const g=groups[selected.id],left=Math.max(32,x(g.start)),right=Math.min(369,x(g.end));
  if(right>=left)el('rect',{x:left,y:24,width:Math.max(1,right-left),height:162,fill:'#f0bd70','fill-opacity':.12,stroke:'#d3a454','stroke-width':.6,'pointer-events':'none'});
 }
 const steps=[];
 for(const d of data){
  if(d.hi<a||d.lo>b)continue;
  const left=Math.max(32,x(d.lo)),right=Math.min(369,x(d.hi)),mid=(left+right)/2;
  if(!steps.length)steps.push('M'+left+' '+yy(d.alpha-d.rise));
  steps.push('H'+right);
  if(d.hi<=b)steps.push('V'+yy(d.alpha));
  if(d.rise>0){
   const peak=el('rect',{class:'rise',x:left,y:160-32*d.rise,width:Math.max(.65,right-left),height:Math.max(.65,32*d.rise),fill:d.jump?.weak?'#96a3ac':'#e9be78'});
   if(d.jump)peak.onclick=()=>mark('J',d.jump.id-1);
  }
  if(d.rgb)el('rect',{class:'rgb',x:left,y:170,width:Math.max(.6,right-left),height:15,fill:'rgb('+d.rgb.join(',')+')'});
 }
 el('path',{class:'alpha',d:steps.join(' '),stroke:'#83d6ed',fill:'none','stroke-width':1.4});
 for(const row of q.samples){if(row.depth>=a&&row.depth<=b)el('circle',{class:'alpha',cx:x(row.depth),cy:yy(row.alpha),r:1.25,fill:'#a6e5f5','pointer-events':'none'})}
 if(!colors)label(38,182,'RGB unavailable');
 function marker(z,color,dash,width,kind,id){
  if(!Number.isFinite(z)||z<a||z>b)return;
  const selectedHere=selected?.type===kind&&selected.id===id;
  const node=line(x(z),22,x(z),186,color,{'stroke-dasharray':dash,'stroke-width':selectedHere?3:width,'data-depth':z,'data-kind':kind});
  if(kind!=='V1')node.onclick=()=>mark(kind,id);
 }
 const labels=[-100,-100];
 groups.forEach((g,i)=>{marker(g.z,g.weak?'#80878e':'#d8ae6c',g.weak?'1 5':'2 5',.8,'J',i);
  if(g.z<a||g.z>b)return;const pos=x(g.z),lane=labels.findIndex(p=>pos>p+22);if(lane>=0){label(pos-3,199+11*lane,'J'+g.id);labels[lane]=pos}});
 planes.forEach((p,i)=>marker(p.depth,p.eligible?'#cc9eff':'#846b99','4 3',p.eligible?1.6:.7,'G',i));
 marker(q.v1?.depth,'#fff4c4','',2,'V1',-1);
 if(Number.isFinite(q.v1?.depth)&&q.v1.depth>=a&&q.v1.depth<=b)label(Math.min(348,x(q.v1.depth)),16,'V1');
 label(32,223,fmt(a));el('text',{x:369,y:223,'text-anchor':'end'},fmt(b));
 const cursor=line(0,21,0,186,'#fff',{'pointer-events':'none',visibility:'hidden'});
 let last=null;
 const userX=e=>(e.clientX-svg.getBoundingClientRect().left)*380/svg.getBoundingClientRect().width;
 svg.onpointerdown=e=>{if(e.button===0){last=userX(e);svg.setPointerCapture(e.pointerId)}};
 svg.onpointerup=e=>{if(last!==null){const dx=userX(e)-last;last=null;if(Math.abs(dx)>3)pan(-dx*(b-a)/337);else if(e.target===svg){const target=document.elementFromPoint(e.clientX,e.clientY);target?.onclick?.()}}};
 svg.onpointerleave=()=>cursor.setAttribute('visibility','hidden');
 svg.onpointermove=e=>{const xx=userX(e);if(xx<32||xx>369){cursor.setAttribute('visibility','hidden');return}
 const z=a+(xx-32)*(b-a)/337,d=data.find(row=>row.hi>=z&&row.lo<=z);
 cursor.setAttribute('x1',xx);cursor.setAttribute('x2',xx);cursor.setAttribute('visibility','visible');
 const near=planes.map((p,i)=>[Math.abs(x(p.depth)-xx),'G'+(i+1)]).filter(p=>p[0]<=5).sort((a,b)=>a[0]-b[0])[0];
 output.textContent='D '+fmt(z)+' · '+(d?'A ['+fmt(d.alpha-d.rise)+', '+fmt(d.alpha)+'] · ΔA '+fmt(d.rise)+' · '+(d.rgb?'RGB '+d.rgb.join(',')+' · w '+fmt(d.weight):'RGB unavailable')+(d.jump?' · J'+d.jump.id:''):'outside samples')+(near?' · '+near[1]:'');
 };
 return performance.now()-started;
}

