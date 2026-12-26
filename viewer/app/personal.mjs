import {PersistentProbe} from './r4.mjs';
import {draw} from './three-tracks.mjs';
import {groupJumps} from './jumps.mjs';
import {classifySurface} from './surface-pick.mjs';
const $=id=>document.getElementById(id),fmt=n=>Number.isFinite(n)?String(Number(n.toPrecision(8))):'—';
const panel=document.createElement('aside');panel.id='ri';panel.hidden=true;
panel.innerHTML='<header><b>Ray Inspector · R5</b><button id="r5Close">Close</button></header><p id="r5Status" role="status">Click the model to measure.</p><div class="row"><button id="r5Fit">Focus</button><button id="r5Full">Full depth</button><label><input type="checkbox" id="r5Geo" checked> G2 / G3 on PLY</label></div><svg viewBox="0 0 380 225"></svg><output></output><p id="r5Info"></p><details><summary>Geometry and reference</summary><p id="r5Details"></p><p>R2 reference: independent captures can differ in RGB. No live R2 comparison. Orbit, Translation and KD-tree unavailable in this measurement.</p></details><div class="row"><button id="r5Csv">Export CSV</button><button id="r5Save">Save JSON</button><button id="r5Load">Open JSON</button><button id="r5Delete">Delete selected</button></div><input id="r5Input" type="file" accept=".json" hidden><div class="r5list"><table><thead><tr></tr></thead><tbody></tbody></table></div>';
document.body.append(panel);
const toolbar=document.createElement('div');toolbar.id='r5Toolbar';toolbar.innerHTML='<strong>R5 · PERSONAL TEST</strong><button id="r5Pick" aria-pressed="false">Pick / Inspector</button>';
toolbar.prepend($('open'));toolbar.append($('axis'),$('lodControls'));document.body.append(toolbar);$('toolbar').hidden=true;
const svg=panel.querySelector('svg'),out=panel.querySelector('output'),ns=svg.namespaceURI,markers=document.createElement('div');markers.id='r5Markers';document.body.append(markers);
const headers=['ID','X','Y','Z','Method','Depth','Internal precision','Reliability','LOD'];
for(const h of headers){const th=document.createElement('th');th.textContent=h;panel.querySelector('thead tr').append(th)}
let points=[],next=1,current=null,probe=null,range=[0,1],selected=null,down=null,busy=false,generation=0;
const status=t=>{$('r5Status').textContent=t};
const lod=p=>p.lod.kind==='static'?'Static':(p.lod.level==null?'Dynamic':'LOD '+p.lod.level)+' · '+p.lod.resident+' resident';
const cells=p=>[p.id,...p.xyz,p.method,p.depth,p.internalPrecision,p.reliability,lod(p)];
function table(){const body=panel.querySelector('tbody');body.replaceChildren();markers.replaceChildren();
 for(const p of points){const tr=body.insertRow();tr.dataset.id=p.id;tr.tabIndex=0;if(p===current)tr.className='sel';tr.onclick=()=>show(p);tr.onkeydown=e=>{if(e.key==='Enter')show(p)};for(const val of cells(p))tr.insertCell().textContent=typeof val==='number'?fmt(val):val??'—';
 const span=document.createElement('span');span.textContent='⊕ '+p.id;span.style.color=p===current?'#ffdc84':'#83e3ee';markers.append(span)}
}
function setRange(full=false){if(!current)return;const p=current,gs=groupJumps(p.samples,p.step),zs=[p.depth,...gs.filter(g=>!g.weak).flatMap(g=>[g.start,g.end]),...(p.geometry?.layers||[]).map(g=>g.z)];
 const lo=Math.min(...zs),hi=Math.max(...zs),pad=Math.max(.03,(hi-lo)*.12);range=full?[p.samples[0].depth,p.samples.at(-1).depth]:[lo-pad,hi+pad]}
function chart(){if(!current){svg.replaceChildren();out.textContent='';$('r5Info').textContent='';$('r5Details').textContent='';return}
 const p=current,groups=groupJumps(p.samples,p.step);
 const el=(tag,attrs,text)=>{const e=document.createElementNS(ns,tag);for(const [k,v] of Object.entries(attrs))e.setAttribute(k,v);if(text!=null)e.textContent=text;svg.append(e);return e};
 draw({svg,el,q:p,groups,range,selected,fmt,output:out,pan:dx=>{range=range.map(v=>v+dx);chart()},mark:(type,id)=>{selected={type,id};chart();out.textContent=type+' '+(id+1)+' · depth '+fmt(type==='J'?groups[id].z:p.geometry.planes[id].depth)}});
 $('r5Info').textContent=p.id+' · XYZ '+p.xyz.map(fmt).join(', ')+' · V1 '+fmt(p.depth)+' · '+p.reliability+' · '+p.ms.toFixed(1)+' ms';
 const g=p.geometry;$('r5Details').textContent='G2 '+(g?g.g2+' · planes '+g.planes.map(c=>fmt(c.depth)+(c.eligible?' ✓':' ×')).join(', '):p.geoState)+' · G3 '+(g?g.status+(g.z!=null?' · '+fmt(g.z):''):p.geoState)+' · reprojection residual '+fmt(p.pixelError)+' px';
}
function show(p){current=p;selected=null;setRange();table();chart()}
$('r5Fit').onclick=()=>{setRange();chart()};$('r5Full').onclick=()=>{setRange(true);chart()};
svg.addEventListener('wheel',e=>{if(!current)return;e.preventDefault();const t=Math.max(0,Math.min(1,((e.clientX-svg.getBoundingClientRect().left)*380/svg.clientWidth-32)/337)),z=range[0]+t*(range[1]-range[0]),w=(range[1]-range[0])*(e.deltaY>0?1.35:.74);if(w>1e-9){range=[z-t*w,z+(1-t)*w];chart()}},{passive:false});
const endpoint=(await(await fetch('/probe-endpoint.json')).json()).url;
function viewer(){return window.metrology?.viewer}
function mode(on){generation++;panel.hidden=!on;$('r5Pick').setAttribute('aria-pressed',String(on));document.body.classList.toggle('r5pick',on);if(viewer())viewer().metrology.global.metrologyMeasurement=on;status('Click the model to measure. Drag to navigate.')}
$('r5Pick').onclick=()=>mode(panel.hidden);$('r5Close').onclick=()=>mode(false);
function projected(v,world){const c=v.metrology.global.camera.camera,rect=v.app.graphicsDevice.canvas.getBoundingClientRect();const p=c.camera.worldToScreen(v.metrology.vec(world),rect.width,rect.height);return [p.x,p.y]}
function markFrame(){requestAnimationFrame(markFrame);const m=window.metrology,v=m?.viewer;if(!v?.state.loaded)return;const rect=v.app.graphicsDevice.canvas.getBoundingClientRect();
 for(const [i,el] of [...markers.children].entries()){const p=points[i];el.hidden=p.scene!==m.current.id;if(el.hidden)continue;const pos=projected(v,m.toWorld(p.xyz));const world=v.metrology.vec(m.toWorld(p.xyz));const cam=v.metrology.global.camera;el.hidden=world.sub(cam.getPosition()).dot(cam.forward)<=0||pos[0]<0||pos[0]>rect.width||pos[1]<0||pos[1]>rect.height;el.style.transform='translate('+Math.round(rect.left+pos[0])+'px,'+Math.round(rect.top+pos[1])+'px)'}}
requestAnimationFrame(markFrame);
async function measure(e){
 if(busy){status('Acquisition in progress · click again when ready');return}
 const m=window.metrology,v=m.viewer;if(!v?.state.loaded||m.busy)return;
 const token=generation,scene=m.current.id,rect=v.app.graphicsDevice.canvas.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top,u=x/rect.width,vv=y/rect.height;
 const invalid=()=>token!==generation||m.viewer!==v||m.current.id!==scene||m.busy;busy=true;status('Acquiring current ray…');const start=performance.now();
 try{
 if(probe?.v!==v||probe.dead){probe?.close();probe=new PersistentProbe(v)}
 const raw=await probe.capture(u,vv,[],invalid);if(invalid())return;
 const step=.01,samples=raw.samples;
 // Add an evaluated plateau immediately before each distinct centre-depth threshold.
 const profile=[samples[0]];for(let i=1;i<samples.length-1;i++){const p=samples[i],last=profile.at(-1),before=p.depth-Math.min(step*.01,(p.depth-last.depth)/2);if(before>last.depth)profile.push({...last,depth:before});profile.push(p)}profile.push(samples.at(-1));
 const v1=classifySurface({samples:profile,lock:{profileStep:step}});if(!Number.isFinite(v1.depth)){status('No supported opacity transition · no point created');return}
 const along=t=>raw.ray.origin.map((c,i)=>c+t*raw.ray.direction[i]),world=along(v1.depth),xyz=m.toSource(world),pos=projected(v,m.toWorld(xyz)),err=Math.hypot(pos[0]-x,pos[1]-y);if(!Number.isFinite(err)||err>.05)throw Error('Reprojection mismatch: '+fmt(err));
 const C=m.toSource(raw.ray.origin),delta=m.toSource(along(1)).map((v,i)=>v-C[i]),r=delta.map(v=>v/Math.hypot(...delta));
 const node=v.app.root.findOne(n=>!!n.gsplat),cc=v.metrology.global.camera.camera,camera={model:[...node.getWorldTransform().data],view:[...cc.viewMatrix.data],projection:[...cc.projectionMatrix.data],width:rect.width,height:rect.height};
 const p={id:'P'+String(next++).padStart(3,'0'),scene,name:m.current.name,xyz,C,r,u,v:vv,step,depth:v1.depth,method:'V1 · R4 raster',internalPrecision:null,reliability:v1.status,v1,samples:profile,lod:raw.lod,camera,pixelError:err,ms:performance.now()-start,gpuMs:raw.ms,reads:raw.reads,geometry:null,geoState:'Unavailable',rgbReference:'Independent R2 capture not measured'};
 points.push(p);show(p);status('Captured '+p.id+' · '+p.ms.toFixed(1)+' ms');
 if($('r5Geo').checked&&p.name.toLowerCase().endsWith('.ply')){p.geoState='Computing';chart();fetch(endpoint,{method:'POST',body:JSON.stringify({scene,C,r,camera})}).then(res=>res.json()).then(g=>{if(g.error)p.geoState='Unavailable · '+g.error;else{p.geometry=g;p.geoState='Ready'}if(current===p)chart()}).catch(()=>{p.geoState='Unavailable';if(current===p)chart()})}
 }catch(error){if(!invalid())status('Acquisition stopped · '+error.message)}finally{busy=false}
}
window.addEventListener('pointerdown',e=>{if(!panel.hidden&&e.target===viewer()?.app.graphicsDevice.canvas&&e.button===0)down=[e.clientX,e.clientY,e.pointerId]},true);
window.addEventListener('pointercancel',()=>down=null,true);window.addEventListener('pointerup',e=>{const d=down;down=null;if(!panel.hidden&&d&&e.pointerId===d[2]&&e.target===viewer()?.app.graphicsDevice.canvas&&Math.hypot(e.clientX-d[0],e.clientY-d[1])<=3)measure(e)},true);
function download(name,text,type){const url=URL.createObjectURL(new Blob([text],{type})),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),10000)}
$('r5Csv').onclick=()=>download('R5-points.csv',[headers,...points.map(cells)].map(row=>row.map(v=>'"'+String(v??'').replaceAll('"','""')+'"').join(',')).join('\r\n'),'text/csv;charset=utf-8');
$('r5Save').onclick=()=>download('R5-measurements.json',JSON.stringify({format:'GS-Ray-Inspector-R5',version:1,next,points},null,2),'application/json');
$('r5Delete').onclick=()=>{if(!current)return;points=points.filter(p=>p!==current);show(points.at(-1)||null);status('Selected point removed')};
$('r5Load').onclick=()=>$('r5Input').click();$('r5Input').onchange=async e=>{try{const data=JSON.parse(await e.target.files[0].text());const vec=a=>Array.isArray(a)&&a.length===3&&a.every(Number.isFinite);
 if(data.format!=='GS-Ray-Inspector-R5'||data.version!==1||!Array.isArray(data.points)||!data.points.every(p=>/^P\d+$/.test(p.id)&&vec(p.xyz)&&vec(p.C)&&vec(p.r)&&Number.isFinite(p.depth)&&Number.isFinite(p.ms)&&p.step>0&&p.v1&&p.lod&&Array.isArray(p.samples)&&p.samples.length>=2&&p.samples.every(s=>Number.isFinite(s.depth)&&Number.isFinite(s.alpha))&&(!p.geometry||Array.isArray(p.geometry.planes)&&Array.isArray(p.geometry.layers)))||new Set(data.points.map(p=>p.id)).size!==data.points.length)throw Error('Invalid R5 measurement file');
 generation++;points=data.points;next=points.reduce((n,p)=>Math.max(n,Number(p.id.slice(1))+1),Number.isSafeInteger(data.next)?Math.max(1,data.next):1);show(points.at(-1)||null);status('Opened '+points.length+' measurements')
 }catch(error){status(error.message)}finally{e.target.value=''}};
