import {drawRayDerivatives} from './derivative-chart.mjs';
import {validateRange} from './opacity-data.mjs';
import {depthMarkers} from './science.mjs';
export const escapeXml=s=>String(s).replaceAll('&','&amp;').replaceAll('<','&lt;').replaceAll('>','&gt;').replaceAll('"','&quot;');
export function chartSvg(traces,range){
 const [lo,hi]=validateRange(...range),x=z=>55+560*(z-lo)/(hi-lo),y=a=>230-185*a;
 const lines=['<svg xmlns="http://www.w3.org/2000/svg" width="680" height="350" viewBox="0 0 680 350" font-family="Arial, sans-serif">','<rect width="680" height="350" fill="#161b22"/>','<text x="55" y="19" fill="#eee" font-size="13">SPLATWORKS — cumulative raster opacity A(z)</text>',`<metadata>${escapeXml(JSON.stringify({range,coordinateFrame:'original source; metric scale is configured, not validated',captures:traces.map(t=>({id:t.id,group:t.lock.group,cameraSource:t.cameraSource,pickerSourceXYZ:t.pickerSourceXYZ,d30Source:t.d30Source,Dpick:t.Dpick,D30:t.D30,scale:t.scale,checks:t.checks}))}))}</metadata>`,'<defs><clipPath id="opacity-plot-clip"><rect x="55" y="40" width="560" height="190"/></clipPath></defs>'];
 for(let i=0;i<=4;i++){const a=i/4;lines.push(`<line x1="55" x2="615" y1="${y(a)}" y2="${y(a)}" stroke="#3d4856"/><text x="15" y="${y(a)+4}" fill="#bac7d8" font-size="11">${a.toFixed(2)}</text>`);const z=lo+(hi-lo)*i/4;lines.push(`<text x="${x(z)}" y="251" fill="#bac7d8" font-size="11" text-anchor="middle">${z.toFixed(4)}</text>`);}
 lines.push(`<line x1="55" x2="615" y1="${y(.3)}" y2="${y(.3)}" stroke="#ffc46b" stroke-dasharray="5 3"/><text x="620" y="${y(.3)+4}" fill="#ffc46b" font-size="10">0.30</text>`,'<g clip-path="url(#opacity-plot-clip)">');
 for(const t of traces){
  const surface=t.surfacePick;
  if(surface?.transition){
   const a=x(surface.transition[0]*t.scale),b=x(surface.transition[1]*t.scale);
   lines.push(`<rect x="${a}" y="40" width="${Math.max(1,b-a)}" height="190" fill="#71f59c" opacity=".12"><title>Opacity transition, 10–90% of local rise</title></rect>`);
  }
 }
 for(const t of traces){let path='';for(const s of t.samples||[]){if(!Number.isFinite(s.alpha))continue;path+=(path?'L':'M')+x(s.depth*t.scale)+','+y(s.alpha)+' ';}lines.push(`<path d="${path}" stroke="${escapeXml(t.color)}" fill="none" stroke-width="1.8"/>`);}

 for(const t of traces)for(const [i,m] of depthMarkers(t).entries()){const px=x(m.depthM);if(px<55||px>615)continue;const alignRight=px>335;lines.push(`<g><title>${escapeXml(t.id+' '+m.label+' D='+m.depth+'; source XYZ '+m.xyz.join(', ')+'; off-ray distance '+m.offRayDistance+'; NN is not ray intersection')}</title><line x1="${px}" x2="${px}" y1="40" y2="230" stroke="${m.color}" stroke-width="1" ${m.kind==='nearest-neighbour'?'stroke-dasharray="8 3"':m.kind==='surface-estimate'?'stroke-dasharray="9 3 2 3"':m.kind==='threshold'?'stroke-dasharray="2 3"':''}/><text x="${px+(alignRight?-3:3)}" text-anchor="${alignRight?'end':'start'}" y="${53+i*13}" fill="${m.color}" font-size="11" font-weight="600" stroke="#161b22" stroke-width="3" paint-order="stroke">${escapeXml(m.label.replace("Point cloud Reference for ","Cloud · "))}</text></g>`);}
 lines.push('</g>','<text x="55" y="275" fill="#ced8e5" font-size="11">X: ray distance · configured metres; solid: methods, dashed: nearest neighbours</text>','<text x="55" y="292" fill="#9dabbc" font-size="10">Reference markers are projected NN depths, not validated surface intersections. D30: dotted.</text>');
 const names=traces.map(t=>t.id+'/'+t.lock.group+' '+t.scene.name).join(' | ');lines.push(`<text x="55" y="314" fill="#c0d3e8" font-size="10">${escapeXml(names.slice(0,115))}</text>`,'<text x="55" y="332" fill="#edc782" font-size="10">Diagnostic indicators only — no validated accuracy</text>','</svg>');return lines.join('\n');
}
export class OpacityChart{
 constructor(getTraces){this.getTraces=getTraces;this.range=[0,1];this.limit=2;this.element=document.getElementById('opChart');
  for(const [id,index] of [['opMinHandle',0],['opMaxHandle',1]]){
   const input=document.getElementById(id),move=e=>{const r=input.getBoundingClientRect(),fraction=Math.max(0,Math.min(1,(e.clientX-r.left-8)/Math.max(1,r.width-16))),next=this.range.slice(),epsilon=this.limit/1000000;next[index]=fraction*this.limit;if(index===0)next[0]=Math.min(next[0],next[1]-epsilon);else next[1]=Math.max(next[1],next[0]+epsilon);this.setRange(next);};
   input.oninput=e=>{const next=this.range.slice();next[index]=Number(e.target.value)/1000*this.limit;this.setRange(next);};
   input.style.touchAction='none';input.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();input.focus({preventScroll:true});this.drag={pointerId:e.pointerId,move};input.setPointerCapture(e.pointerId);move(e);};
   input.onpointerup=input.onpointercancel=e=>{if(input.hasPointerCapture(e.pointerId))input.releasePointerCapture(e.pointerId);};
  }
  document.addEventListener?.('pointermove',e=>{if(this.drag?.pointerId===e.pointerId&&e.buttons===1){e.preventDefault();this.drag.move(e);}},{passive:false});
  for(const type of ['pointerup','pointercancel'])document.addEventListener?.(type,()=>{this.drag=null;});
  for(const [id,index] of [['opXMin',0],['opXMax',1]])document.getElementById(id).onchange=e=>{const next=this.range.slice();next[index]=Number(e.target.value);this.setRange(next);};
  document.getElementById('opExtend').onclick=()=>{this.limit=Math.max(this.limit*2,this.range[1]*2);this.setRange([this.range[0],this.range[1]*2]);};document.getElementById('opFit').onclick=()=>this.fit();
  this.element.addEventListener('wheel',e=>{e.preventDefault();const width=this.range[1]-this.range[0],factor=e.deltaY>0?1.25:1/1.25,mid=(this.range[0]+this.range[1])/2;this.setRange([Math.max(0,mid-width*factor/2),mid+width*factor/2]);},{passive:false});
  this.element.addEventListener('pointermove',e=>{const r=this.element.getBoundingClientRect(),fraction=Math.max(0,Math.min(1,((e.clientX-r.left)/r.width*680-55)/560)),z=this.range[0]+fraction*(this.range[1]-this.range[0]);const info=this.getTraces().map(t=>{const s=t.samples?.find(s=>s.depth*t.scale>=z)||t.samples?.at(-1);return s?t.id+' sample '+s.depth.toFixed(5)+' · A='+s.alpha.toFixed(5):'';});document.getElementById('opChartHint').textContent='Chart cursor '+z.toFixed(5)+' | '+info.join(' | ');});
 }
 setRange(range){try{this.range=validateRange(...range);if(this.range[1]>this.limit)this.limit=this.range[1]*1.25;this.draw();}catch(e){document.getElementById('opChartHint').textContent=e.message;}}
 focusSurface(){
  this.fit();
  const windows=[];
  for(const trace of this.getTraces()){
   const depths=depthMarkers(trace).filter(m=>m.id!=='Camera').map(m=>m.depthM).filter(Number.isFinite);
   if(!depths.length)continue;
   let low=Math.min(...depths),high=Math.max(...depths);
   const radius=Math.max(high-low,Math.abs(high)*0.025,(trace.lock?.profileStep||0.01)*trace.scale*4);
   const left=low-radius,right=high+radius;
   const samples=trace.samples||[];
   for(let i=1;i<samples.length;i++){
    const a=samples[i-1],b=samples[i],x=a.depth*trace.scale,y=b.depth*trace.scale;
    if(y>=left&&x<=right&&b.alpha-a.alpha>=1/255-1e-9){
     low=Math.min(low,Math.max(left,x));high=Math.max(high,Math.min(right,y));
    }
   }
   const margin=Math.max(radius*.2,(high-low)*.2);
   windows.push([Math.max(0,low-margin),high+margin]);
  }
  if(windows.length)this.setRange([Math.min(...windows.map(w=>w[0])),Math.max(...windows.map(w=>w[1]))]);
 }
 fit(){const values=this.getTraces().flatMap(t=>[...(t.samples||[]).map(s=>s.depth*t.scale),...depthMarkers(t).map(m=>m.depthM)]).filter(Number.isFinite),max=values.reduce((n,v)=>Math.max(n,v),1);this.limit=max*2;this.setRange([0,max*1.02]);}
 draw(){drawRayDerivatives(this.getTraces(),this.range);this.element.innerHTML=chartSvg(this.getTraces(),this.range);document.getElementById('opXMin').value=this.range[0];document.getElementById('opXMax').value=this.range[1];const left=document.getElementById('opMinHandle'),right=document.getElementById('opMaxHandle');left.value=1000*this.range[0]/this.limit;right.value=1000*this.range[1]/this.limit;const split=50*(this.range[0]+this.range[1])/this.limit;left.style.pointerEvents=right.style.pointerEvents='auto';left.style.clipPath=`inset(0 ${100-split}% 0 0)`;right.style.clipPath=`inset(0 0 0 ${split}%)`;document.getElementById('opRangeLimit').textContent='Drag left/right handles · available range 0–'+this.limit.toFixed(3);}
 svg(){return chartSvg(this.getTraces(),this.range);}
}
