import {failureOf} from './service-guard.mjs';
import {ray} from './ray-math.mjs';
import {GC_COLOR,distanceClass,projectT,registerOptions} from './np1-ui.mjs';
export function installCentreInspector({state:m,run,message,save,refresh}){
 const button=document.createElement('button');button.id='centreInspectorButton';button.textContent='GS Centres';button.setAttribute('aria-pressed','false');(document.getElementById('method-DepthProbe')||document.getElementById('picker')).after(button);
 // N = 30 centers by default; centers and chosen point in the colour of the method (colours are not options);
 // semi-transparent PCA ellipsoid (opacity 18%) drawn under the centers, with its axes
 const config={count:30,tolerance:15,size:3,color:GC_COLOR,box:false,axes:true,points:true,hover:false,mode:'Measure',selectedSize:7,selectedColor:GC_COLOR,cloudSize:4,threshold:.1,reference:true,pcaColor:GC_COLOR,ellipsoid:true,transparency:82,rate:30,move:1};
 let enabled=false,cache=null,overlay=null,locked=false,panel,lastShown=null,timer,updateTimer,revision=0,lastPreview=0,lastPointer=null,queued=null,highlight=null;
 // the GS Centers options are saved in the project (the colours are always those of the method)
 registerOptions('gsCenters',{save:()=>({...config}),restore:v=>{if(!v||typeof v!=='object')return;for(const k of Object.keys(config))if(typeof v[k]===typeof config[k]&&!['color','pcaColor','selectedColor'].includes(k))config[k]=v[k];syncControls();}});
 const ELLIPSOID_TIP='PCA of the N nearest Gaussian centres (population covariance). The ellipsoid is centred on their mean; its three axes are the principal directions and its semi-axes are 2σ along each of them. A long, thin ellipsoid means the centres follow a line; a flat one, a surface; a round one, a blob. It describes how the centres are scattered around the click, not the accuracy of the point.';
 function settings(){
  if(panel)return;
  // all the GS Centers options in one section of the side panel
  const anchor=document.getElementById('np1Profile'),host=anchor?.parentElement||document.getElementById('ri');if(!host)return;
  panel=document.createElement('details');panel.id='centreInspectorPanel';panel.className='np-section np-gc';panel.open=true;
  panel.innerHTML=`<summary>GC · around the chosen center</summary>
<div id="gcSummary" class="np-gc-summary"><p class="np-muted">Activate GC and click the scene.</p></div>
<div class="np-gc-opts">
<label class="np-gc-n" title="Number of nearest Gaussian centers around the chosen one (shown, listed and used for the PCA)">Centers (N) <input data-k="count" type="number" min="1" max="200" value="30" list="gsCounts"></label>
<label class="np-check" title="The N nearest centers in the method color, fading with the distance from the chosen center"><input data-k="points" type="checkbox" checked> Centers, shaded by distance</label>
<label class="np-check" title="${ELLIPSOID_TIP}"><input data-k="ellipsoid" type="checkbox" checked> PCA ellipsoid (2σ) <span class="np-info">ⓘ</span></label>
<label class="np-check" title="Principal axes of the PCA: solid = longest, dashed = middle, dotted = shortest; each drawn from −2σ to +2σ"><input data-k="axes" type="checkbox" checked> PCA axes</label>
<label title="Opacity of the ellipsoid fill (0–60%); the centers are drawn on top and stay visible">Ellipsoid opacity <input data-k="transparency" type="range" min="0" max="60" step="2" value="18"></label>
<details class="np-gc-more"><summary>Picking and preview</summary>
<label>Mode <select data-k="mode"><option value="Measure">Measure (record the click)</option><option value="Preview">Preview only</option></select></label>
<label title="Search radius around the clicked pixel, in screen pixels">Picking tolerance (px) <input data-k="tolerance" type="number" min="1" max="60" value="15"></label>
<label>Center size (px) <input data-k="size" type="number" min="1" max="20" value="3"></label>
<label>Chosen center size (px) <input data-k="selectedSize" type="number" min="1" max="30" value="7"></label>
<label class="np-check"><input data-k="reference" type="checkbox" checked> Compare with the E57</label>
<label class="np-check" title="Preview only: shows the center under the pointer before clicking; nothing is measured or recorded"><input data-k="hover" type="checkbox"> Preview on hover (not a measurement)</label>
<label>Preview rate (Hz) <input data-k="rate" type="number" min="5" max="60" value="30"></label>
<label>Mouse move threshold (px) <input data-k="move" type="number" min="0" max="10" value="1"></label>
</details></div>
<details class="np-gc-list" id="gcList"><summary>List of centers</summary><div id="centreInspectorValues"></div></details>
<p class="np-gc-note">${ELLIPSOID_TIP} Distances in project units.</p>
<output class="np-muted">Select GC, then click the model.</output>`;
  if(anchor)host.insertBefore(panel,anchor);else host.querySelector('header').after(panel);panel.hidden=!enabled;
  syncControls();  // the "Ellipsoid opacity" slider shows the opacity (100 − transparency)
  const change=e=>{
   const key=e.target.dataset.k;if(!key)return;
   if(e.target.type==='number'&&(!e.target.validity.valid||e.target.value===''))return;
   config[key]=e.target.type==='checkbox'?e.target.checked:(e.target.type==='number'||e.target.type==='range')?Number(e.target.value):e.target.value;
   if(key==='transparency')config.transparency=100-Number(e.target.value);
   const bounds={count:[1,200],tolerance:[1,60],size:[1,20],selectedSize:[1,30],cloudSize:[1,20],transparency:[0,100],rate:[5,60],move:[0,10]};
   if(bounds[key])config[key]=Math.max(bounds[key][0],Math.min(bounds[key][1],Math.round(config[key])));
   if(overlay){overlay.config={...config};persistOverlay();showValues();}
   refresh();clearTimeout(updateTimer);
   if(['count','reference','threshold'].includes(key))updateTimer=setTimeout(updateNeighborhood,80);
  };
  panel.oninput=change;panel.onchange=change;
 }

 function syncControls(){if(!panel)return;for(const input of panel.querySelectorAll('[data-k]')){const k=input.dataset.k,value=k==='transparency'?100-config.transparency:config[k];if(input.type==='checkbox')input.checked=!!value;else input.value=String(value);}}
 function persistOverlay(){
  if(!overlay?.confirmed)return;
  const data=m.records.save(),record=data.records.find(o=>o.id===data.selected),result=record?.results?.Centres;
  if(!result||result.centerId!==overlay.centerId)return;
  result.diagnostic=overlay;result.reference=overlay.reference;result.color=config.selectedColor;
  const point=m.points.find(p=>p.id===result.id);if(point){point.diagnostic=overlay;point.reference=overlay.reference;point.color=config.selectedColor;point.markerSize=config.selectedSize;}
  save();
 }
 function projectNeighborhood(data){
  return {...data,neighbors:data.neighbors.map(n=>({...n,xyz:m.projectFromLocal(n.xyz)})),pca:data.pca?{...data.pca,center:m.projectFromLocal(data.pca.center),corners:data.pca.corners.map(p=>m.projectFromLocal(p))}:null};
 }
 async function compareReference(center){
  // E57 distance at every click with the verified E57, even with the Inspector off, like the other methods
  if(!config.reference||!m.referenceVerified()||m.referenceDatasetId!==m.current?.id)return null;
  return {...await m.api('reference',{xyz:center}),referenceSHA256:m.reference.sourceSHA256};
 }
 async function updateNeighborhood(){
  if(!overlay||overlay.dataset!==m.current?.id)return;
  const target=overlay,seq=++revision;
  try{
   if(!target.centreToken)throw Error('Click a centre to rebuild the neighborhood index.');
   status('Updating '+config.count+' nearest centres…');
   const data=projectNeighborhood(await post(await endpoint()+'neighbors',JSON.stringify({token:target.centreToken,point:m.localFromProject(target.center),count:config.count})));
   const reference=await compareReference(target.center);
   if(seq!==revision||overlay!==target||target.dataset!==m.current?.id)return;
   Object.assign(target,{neighbors:data.neighbors,pca:data.pca,outlier:data.outlier,reference,config:{...config}});
   persistOverlay();showValues();refresh();status('Live · '+data.neighbors.length+' centres · neighborhood updated');
  }catch(e){if(seq===revision)status(e.message);}
 }
 function status(text){settings();if(panel)panel.querySelector('output').textContent=text;}
 let base;function endpoint(){return base??=fetch('/probe-endpoint.json').then(r=>r.json()).then(q=>q.url+'/centres/').catch(e=>{base=null;throw e;});}
 async function post(url,body){const response=await fetch(url,{method:'POST',body});const data=await response.json();if(!response.ok||data.error)throw Object.assign(Error(data.error||'Centre service failed'),{kind:data.kind});return data;}
 function node(){return m.viewer?.app.root.findOne(n=>!!n.gsplat);}
 function signature(){const v=m.viewer,c=v.metrology.global.camera.camera;return JSON.stringify([m.current?.id,c.viewMatrix.data,c.projectionMatrix.data,node().getWorldTransform().data,v.app.graphicsDevice.width,v.app.graphicsDevice.height]);}
 function dispose(){if(cache){cache.position?.destroy();cache.color?.destroy();cache.depth?.destroy();}cache=null;overlay=null;lastShown=null;}
 let preparing=null;
 async function prepare(){const v=m.viewer;if(preparing?.view===v)return preparing.task;const entry={view:v,task:prepareResource()};preparing=entry;try{return await entry.task;}finally{if(preparing===entry)preparing=null;}}
 async function prepareResource(){
  const v=m.viewer,res=node().gsplat.resource;if(res.octree)throw Error('GC requires a fully loaded PLY or SOG; streaming is not qualified.');
  if(cache?.resource===res)return cache;
  dispose();const points=res.centers??res.gsplatData.getCenters();
  if(!(points instanceof Float32Array)||points.length!==res.gsplatData.numSplats*3)throw Error('Decoded original centres unavailable');
  const dev=v.app.graphicsDevice.wgpu;if(!dev)throw Error('WebGPU is required');
  if(points.byteLength>dev.limits.maxStorageBufferBindingSize)throw Error('Centre buffer exceeds this GPU limit');
  status('Preparing original Gaussian centres…');
  const sceneId=m.current.id;
  const position=dev.createBuffer({size:points.byteLength,usage:GPUBufferUsage.STORAGE|GPUBufferUsage.COPY_DST});dev.queue.writeBuffer(position,0,points);
  const code='struct Params {m:mat4x4f, size:vec4f} @group(0) @binding(0) var<storage,read> xyz:array<f32>; @group(0) @binding(1) var<uniform> u:Params; struct V {@builtin(position) p:vec4f,@location(0) @interpolate(flat) id:u32} @vertex fn vs(@builtin(vertex_index) v:u32,@builtin(instance_index) i:u32)->V{var corners=array<vec2f,6>(vec2f(-1.,-1.),vec2f(1.,-1.),vec2f(-1.,1.),vec2f(-1.,1.),vec2f(1.,-1.),vec2f(1.,1.));var p=u.m*vec4f(xyz[3u*i],xyz[3u*i+1u],xyz[3u*i+2u],1.);if(p.w<=0.){return V(vec4f(0.,0.,2.,1.),0u);}p.z=(p.z+p.w)*.5;p.x+=corners[v].x*5./u.size.x*p.w;p.y+=corners[v].y*5./u.size.y*p.w;return V(p,i+1u);} @fragment fn fs(v:V)->@location(0) u32{return v.id;}';
  const shader=dev.createShaderModule({code});
  const pipeline=await dev.createRenderPipelineAsync({layout:'auto',vertex:{module:shader,entryPoint:'vs'},fragment:{module:shader,entryPoint:'fs',targets:[{format:'r32uint'}]},primitive:{topology:'triangle-list',cullMode:'none'},depthStencil:{format:'depth24plus',depthWriteEnabled:true,depthCompare:'less'}});
  cache={resource:res,points,position,pipeline,sceneId,dev,count:points.length/3};return cache;
 }
 async function pick(x,y,options={}){
  const stamp=signature(),data=await prepare(),v=m.viewer,dev=data.dev,c=v.metrology.global.camera.camera;
  const rect=v.app.graphicsDevice.canvas.getBoundingClientRect(),w=v.app.graphicsDevice.width,h=v.app.graphicsDevice.height;
  const px=Math.min(w-1,Math.max(0,Math.floor(x/rect.width*w))),py=Math.min(h-1,Math.max(0,Math.floor(y/rect.height*h))),radius=Math.round((options.tolerance??config.tolerance)*w/rect.width);
  const x0=Math.max(0,px-radius),y0=Math.max(0,py-radius),rw=Math.min(w,px+radius+1)-x0,rh=Math.min(h,py+radius+1)-y0;
  if(!data.color||data.w!==w||data.h!==h){data.color?.destroy();data.depth?.destroy();data.w=w;data.h=h;data.color=dev.createTexture({size:[w,h],format:'r32uint',usage:GPUTextureUsage.RENDER_ATTACHMENT|GPUTextureUsage.COPY_SRC});data.depth=dev.createTexture({size:[w,h],format:'depth24plus',usage:GPUTextureUsage.RENDER_ATTACHMENT});}
  if(signature()!==stamp)throw Error('View changed. Repeat the click.');
  let uniform;
  const rowBytes=Math.ceil(rw*4/256)*256,read=options.cacheOnly?null:dev.createBuffer({size:rowBytes*rh,usage:GPUBufferUsage.COPY_DST|GPUBufferUsage.MAP_READ});
  try{
   const enc=dev.createCommandEncoder();
   const reuse=data.fullView===stamp;
   const renderFull=!reuse;
   if(!reuse){
    const E=v.metrology.engine,matrix=new E.Mat4().mul2(c.projectionMatrix,c.viewMatrix);
    matrix.mul(node().getWorldTransform());
    const values=new Float32Array(20);values.set(matrix.data);values.set([w,h,0,0],16);
    uniform=dev.createBuffer({size:80,usage:GPUBufferUsage.UNIFORM|GPUBufferUsage.COPY_DST});dev.queue.writeBuffer(uniform,0,values);
    const pass=enc.beginRenderPass({colorAttachments:[{view:data.color.createView(),clearValue:[0,0,0,0],loadOp:'clear',storeOp:'store'}],depthStencilAttachment:{view:data.depth.createView(),depthClearValue:1,depthLoadOp:'clear',depthStoreOp:'discard'}});
    pass.setPipeline(data.pipeline);pass.setBindGroup(0,dev.createBindGroup({layout:data.pipeline.getBindGroupLayout(0),entries:[{binding:0,resource:{buffer:data.position}},{binding:1,resource:{buffer:uniform}}]}));
    if(!renderFull)pass.setScissorRect(x0,y0,rw,rh);
    pass.draw(6,data.count);pass.end();
   }
   if(read)enc.copyTextureToBuffer({texture:data.color,origin:[x0,y0,0]},{buffer:read,bytesPerRow:rowBytes},[rw,rh]);
   dev.queue.submit([enc.finish()]);
   data.lastView=stamp;
   data.fullView=(renderFull||reuse)?stamp:null;
   if(!read)return;
   await read.mapAsync(GPUMapMode.READ);
   const ids=new Uint32Array(read.getMappedRange());let best=Infinity,index=-1;
   for(let yy=0;yy<rh;yy++)for(let xx=0;xx<rw;xx++){const id=ids[yy*rowBytes/4+xx];if(!id||id>data.count)continue;const distance=(xx+x0-px)**2+(yy+y0-py)**2;if(distance<best){best=distance;index=id-1;}}
   if(signature()!==stamp){m.centreSignatureMismatch={before:JSON.parse(stamp),after:JSON.parse(signature())};throw Error('View changed. Repeat the click.');}
   return index<0?null:{id:index,xyz:Array.from(data.points.subarray(3*index,3*index+3)),token:data.token,screenDistance:Math.sqrt(best)};
  }catch(error){data.fullView=null;throw error;}finally{read?.destroy();uniform?.destroy();}
 }
 async function inspect(x,y,confirmed,sharedRecord=null){
  if(locked||!m.viewer?.state.loaded)return;locked=true;
  const start=performance.now(),stamp=signature(),scene=m.current.id;let record,referenceError=null;
  try{
   if(confirmed)record=sharedRecord||m.records.begin(x,y);
   const selected=sharedRecord?.precisionCentre?.tolerance===config.tolerance?sharedRecord.precisionCentre.pick:await pick(x,y);
   if(!selected){overlay=null;status('No Gaussian centre within tolerance.');if(record)record.results.Centres={status:'UNAVAILABLE',reason:'No Gaussian center within '+config.tolerance+' pixels of the click',failure:'no_point'};refresh();return;}
   if(!selected.token){
    const data=await prepare();
    data.registration??=endpoint().then(base=>post(base+'register?scene='+data.sceneId,new Blob([data.points]))).catch(e=>{data.registration=null;throw e;});
    selected.token=data.token=(await data.registration).token;
   }
   const result=projectNeighborhood(await post(await endpoint()+'neighbors',JSON.stringify({token:selected.token,point:selected.xyz,count:config.count})));
   const xyz=m.projectFromLocal(selected.xyz),reference=await compareReference(xyz).catch(e=>{referenceError=e.message;return null;});  // the point stays valid even if the E57 distance is missing
   if(scene!==m.current.id||signature()!==stamp)throw Error('View changed. Repeat the click.');
   const rect=m.viewer.app.graphicsDevice.canvas.getBoundingClientRect(),R=ray(m.viewer,x/rect.width,y/rect.height),C=m.toSource(R.origin);
   const direction=m.toSource(R.origin.map((v,i)=>v+R.direction[i])).map((v,i)=>v-C[i]),r=direction.map(v=>v/Math.hypot(...direction)),offset=xyz.map((v,i)=>v-C[i]);
   const t=offset.reduce((s,v,i)=>s+v*r[i],0),projectedXYZ=C.map((v,i)=>v+t*r[i]),lateral=Math.hypot(...xyz.map((v,i)=>v-projectedXYZ[i]));
   overlay={dataset:scene,referenceSHA256:reference?m.reference?.sourceSHA256:null,center:xyz,centerId:selected.id,reference,centreToken:selected.token,neighbors:result.neighbors,pca:result.pca,outlier:result.outlier,xyz,projectedXYZ,depth:t,lateral,rayC:C,rayR:r,config:{...config},durationMs:performance.now()-start,buildMs:result.buildMs,queryMs:result.queryMs,confirmed};highlight=null;
   if(record){const id='P'+String(m.nextId++).padStart(3,'0'),point={id,name:id+'-GS-Centres',method:'GS Centres · snap',xyz,depth:t,centerXYZ:xyz,centerId:selected.id,color:config.selectedColor,markerSize:config.selectedSize,dataset:scene,datasetName:m.current.name,datasetSHA256:scene,sigma:null,rms:null,accuracy:null,durationMs:overlay.durationMs,reference,diagnostic:overlay};m.points.push(point);record.results.Centres={...point,status:'VALID',lateral,...(referenceError?{referenceError}:{})};record.primary='Centres';if(!sharedRecord){record.profileStatus='NOT_RUN';record.ring={status:'NOT_RUN'}}}
   status((confirmed?'Measured':'Preview')+' · '+result.neighbors.length+' centres · '+overlay.durationMs.toFixed(1)+' ms');showValues();refresh();
  }catch(e){overlay=null;status(e.message);message('GC · '+e.message);if(record)record.results.Centres={status:'FAILED',error:e.message,failure:failureOf(e)};}
  finally{if(record&&!sharedRecord){m.records.finish(record);save()}locked=false;}
 }
 // click ray of the neighbourhood (source system): saved with it; for old measurements, from the record
 function rayOf(o){
  if(Array.isArray(o?.rayC)&&Array.isArray(o?.rayR))return {C:o.rayC,r:o.rayR};
  const rec=m.records?.current();return Array.isArray(rec?.C)&&Array.isArray(rec?.r)?{C:rec.C,r:rec.r}:null;
 }
 const rayDistance=(p,R)=>{if(!R)return null;const d=p.map((v,i)=>v-R.C[i]),t=d.reduce((s,v,i)=>s+v*R.r[i],0);return Math.hypot(...d.map((v,i)=>v-t*R.r[i]));};
 // semi-axes of the ellipsoid (2σ), sorted from the longest
 const semiAxes=pca=>pca?pca.sigmas.map((s,i)=>({len:2*s,axis:pca.axes[i]})).sort((a,b)=>b.len-a.len):[];
 // distances in the project units, with the digits chosen in Options
 const mm=v=>Number.isFinite(v)?v.toFixed(Math.max(0,Math.min(8,Number(document.getElementById('digits')?.value)||4))):'—';
 function showValues(){
  settings();if(!panel)return;
  const output=panel.querySelector('#centreInspectorValues'),sum=panel.querySelector('#gcSummary');
  if(!overlay){output.replaceChildren();sum.innerHTML='<p class="np-muted">Activate GC and click the scene.</p>';return;}
  const T=projectT(),R=rayOf(overlay),n=overlay.neighbors.length;
  // centers within T of the chosen center (included), semi-axes of the ellipsoid in mm
  const within=T?overlay.neighbors.filter(q=>q.distance<=T).length:null;
  const ax=semiAxes(overlay.pca);
  const el=(tag,cls,text)=>{const x=document.createElement(tag);if(cls)x.className=cls;if(text!=null)x.textContent=text;return x;};
  const grid=el('div','np-grid');
  const kv=(k,v,title)=>{const a=el('span','np-k',k),b=el('span','np-v',v);if(title){a.title=title;b.title=title;}grid.append(a,b);return b;};
  kv('Centers within ε',within==null?'—':within===n?`≥ ${n} (all ${n} shown)`:`${within} of ${n}`,'Gaussian centers within ε of the chosen one (included). When all N shown are within ε, increase N to count further.');
  kv('Ellipsoid semi-axes (2σ)',ax.length?ax.map(a=>mm(a.len)).join(' · '):'—',ELLIPSOID_TIP);
  kv('Farthest of the N',n?mm(Math.max(...overlay.neighbors.map(q=>q.distance))):'—','Distance of the farthest of the N centers from the chosen one');
  kv('Chosen center off the ray',mm(overlay.lateral),'Distance of the chosen center from the clicked ray');
  if(m.sameReference(overlay)&&overlay.reference&&config.reference){const q=overlay.reference,c=distanceClass(q.distance,T);const v=kv('Nearest E57',mm(q.distance)+(c?' · '+c.ratio.toFixed(2)+' T':''));if(c)v.classList.add(c.key);}
  sum.replaceChildren(el('p','np-gc-head','Center #'+overlay.centerId+(overlay.confirmed?'':' · preview')),grid);
  if(overlay.outlier?.alarm)sum.append(el('p','np-note','Isolated: the chosen center is far from the centers around it, or off their plane.'));
  // collapsible list; click on a row = center highlighted in the scene
  panel.querySelector('#gcList > summary').textContent=`List of centers (${n})`;
  const table=el('table','np-table np-gc-table'),thead=el('thead'),head=el('tr');for(const h of ['#','Id','From chosen','From ray'])head.append(el('th',null,h));thead.append(head);table.append(thead);
  const tb=el('tbody');
  overlay.neighbors.forEach((q,i)=>{const tr=el('tr',highlight===q.id?'sel':'');tr.title='XYZ '+q.xyz.map(v=>mm(v)).join(' / ')+' · click to highlight it in the scene';
   for(const v of [String(i+1),String(q.id),mm(q.distance),mm(rayDistance(q.xyz,R))])tr.append(el('td',null,v));
   tr.onclick=()=>{highlight=highlight===q.id?null:q.id;showValues();refresh();};tb.append(tr);});
  table.append(tb);const wrap=el('div','np-gc-wrap');wrap.append(table);output.replaceChildren(wrap);
 }
 // 2D convex hull (monotone chain) of the projected points: the ellipsoid is filled only once, with an opacity
 // uniform, and the centers drawn above stay clearly visible
 function hull(pts){
  const p=pts.slice().sort((a,b)=>a[0]-b[0]||a[1]-b[1]);if(p.length<3)return p;
  const cross=(o,a,b)=>(a[0]-o[0])*(b[1]-o[1])-(a[1]-o[1])*(b[0]-o[0]);const lo=[],up=[];
  for(const q of p){while(lo.length>=2&&cross(lo.at(-2),lo.at(-1),q)<=0)lo.pop();lo.push(q);}
  for(const q of p.reverse()){while(up.length>=2&&cross(up.at(-2),up.at(-1),q)<=0)up.pop();up.push(q);}
  return lo.slice(0,-1).concat(up.slice(0,-1));
 }
 function draw(){
  if(cache&&cache.resource!==node()?.gsplat.resource)dispose();
  const data=m.records?.save(),saved=data?.records.find(r=>r.id===data.selected)?.results?.Centres?.diagnostic;
  if(overlay?.confirmed&&!saved){overlay=null;lastShown=null;highlight=null;showValues();}
  // a saved neighbourhood is shown as it was, without changing the current options
  if(saved&&saved!==lastShown&&saved.dataset===m.current?.id){overlay=saved;lastShown=saved;highlight=null;showValues();}
  if(!overlay||overlay.dataset!==m.current?.id||!m.viewer?.state.loaded)return;
  const ctx=document.getElementById('markers').getContext('2d'),rect=m.viewer.app.graphicsDevice.canvas.getBoundingClientRect(),v=m.viewer;
  const project=xyz=>{const p=m.projectSource(xyz);return [rect.left+(p[0]+.5)*rect.width/v.app.graphicsDevice.width,rect.top+(p[1]+.5)*rect.height/v.app.graphicsDevice.height,p[2]]};
  const ink=GC_COLOR,rgb=[parseInt(ink.slice(1,3),16),parseInt(ink.slice(3,5),16),parseInt(ink.slice(5,7),16)];
  const rgba=a=>`rgba(${rgb[0]},${rgb[1]},${rgb[2]},${a})`;
  ctx.save();ctx.beginPath();ctx.rect(rect.left,rect.top,rect.width,rect.height);ctx.clip();   // only over the scene
  const pca=overlay.pca;
  // PCA ellipsoid (semi-axes 2σ), semi-transparent, under the centers, with its outline
  if(pca&&config.ellipsoid){
   const rows=14,cols=28,samples=[];let behind=false;
   for(let i=0;i<=rows;i++)for(let j=0;j<cols;j++){const lat=-Math.PI/2+i*Math.PI/rows,lon=j*2*Math.PI/cols,c=[Math.cos(lat)*Math.cos(lon),Math.cos(lat)*Math.sin(lon),Math.sin(lat)];
    const p=project(pca.center.map((x,k)=>x+c.reduce((s,u,a)=>s+2*pca.sigmas[a]*pca.axes[a][k]*u,0)));if(p[2]<=0){behind=true;break;}samples.push(p);}
   if(!behind&&samples.length>3){const h=hull(samples);ctx.beginPath();h.forEach((p,i)=>i?ctx.lineTo(p[0],p[1]):ctx.moveTo(p[0],p[1]));ctx.closePath();
    ctx.fillStyle=rgba(Math.max(0,Math.min(1,1-config.transparency/100)));ctx.fill();ctx.strokeStyle=rgba(.85);ctx.lineWidth=1.5;ctx.stroke();}
  }
  // principal axes from −2σ to +2σ: longest solid, middle dashed, shortest dotted
  if(pca&&config.axes){
   const order=pca.sigmas.map((s,i)=>[s,i]).sort((a,b)=>b[0]-a[0]).map(x=>x[1]);
   order.forEach((ax,rank)=>{const d=pca.axes[ax].map(u=>u*2*pca.sigmas[ax]);const a=project(pca.center.map((x,i)=>x-d[i])),b=project(pca.center.map((x,i)=>x+d[i]));if(a[2]<=0||b[2]<=0)return;
    ctx.setLineDash([[],[6,4],[2,3]][rank]);ctx.strokeStyle='#0b0e12';ctx.lineWidth=4;ctx.beginPath();ctx.moveTo(a[0],a[1]);ctx.lineTo(b[0],b[1]);ctx.stroke();
    ctx.strokeStyle=rgba(1);ctx.lineWidth=2;ctx.stroke();});
   ctx.setLineDash([]);
  }
  // the N centers in the colour of the method, faded with the distance (near ones full, far ones faint)
  if(config.points&&overlay.neighbors.length){
   const ds=overlay.neighbors.map(q=>q.distance),d0=Math.min(...ds),d1=Math.max(...ds),span=Math.max(1e-12,d1-d0);
   for(const q of [...overlay.neighbors].sort((a,b)=>b.distance-a.distance)){
    if(q.id===overlay.centerId)continue;const p=project(q.xyz);if(p[2]<=0)continue;const t=(q.distance-d0)/span;
    // strong dark edge: the point stays readable even over the ellipsoid of the same colour
    // the centers of the neighbourhood are secondary elements, with a different and smaller symbol than the measured point
    const s=config.size;ctx.beginPath();ctx.rect(p[0]-s,p[1]-s,2*s,2*s);ctx.fillStyle=rgba(1-0.65*t);ctx.fill();ctx.strokeStyle=`rgba(11,14,18,${0.95-0.45*t})`;ctx.lineWidth=1.6;ctx.stroke();
   }
  }
  // center highlighted from the list
  const hl=highlight!=null&&overlay.neighbors.find(q=>q.id===highlight);
  if(hl){const p=project(hl.xyz);if(p[2]>0){ctx.strokeStyle='#ffffff';ctx.lineWidth=2;ctx.beginPath();ctx.arc(p[0],p[1],config.size+6,0,2*Math.PI);ctx.stroke();
   ctx.font='600 11px "Segoe UI",system-ui,sans-serif';ctx.lineWidth=3;ctx.strokeStyle='#0b0e12';const label='#'+hl.id+' · '+mm(hl.distance);ctx.strokeText(label,p[0]+config.size+9,p[1]-6);ctx.fillStyle='#ffffff';ctx.fillText(label,p[0]+config.size+9,p[1]-6);}}
  // chosen point in the colour of the method, larger than the others, with a light ring
  const c=project(overlay.center);
  // the chosen point is the filled 5 px circle of all methods; the light ring (Chosen centre ring) marks it among the others
  if(c[2]>0){ctx.beginPath();ctx.arc(c[0],c[1],5,0,2*Math.PI);ctx.fillStyle=ink;ctx.fill();ctx.strokeStyle='#0b0e12';ctx.lineWidth=2;ctx.stroke();
   ctx.beginPath();ctx.arc(c[0],c[1],config.selectedSize+3,0,2*Math.PI);ctx.strokeStyle='#ffffffcc';ctx.lineWidth=1.5;ctx.stroke();}
  ctx.restore();
 }
 function disable(){enabled=false;if(panel)panel.hidden=true;button.setAttribute('aria-pressed','false');clearTimeout(timer);queued=null;}
 button.onclick=()=>{if(m.busy)return;const on=!enabled;enabled=on;if(panel)panel.hidden=!on;button.setAttribute('aria-pressed',String(on));if(on){document.getElementById('picker').setAttribute('aria-pressed','true');if(m.viewer)m.viewer.metrology.global.metrologyMeasurement=true;settings();showValues();status('Click to select an actual Gaussian centre.')}};
 function preview(){
  if(!queued||!enabled||!config.hover||m.busy)return;
  if(locked){timer=setTimeout(preview,1000/config.rate);return;}
  const q=queued;queued=null;lastPreview=performance.now();inspect(q.x,q.y,false);
 }
 document.addEventListener('pointermove',e=>{
  if(m.workbench?.lensOn||!enabled||!config.hover||e.buttons||m.busy)return;
  const canvas=m.viewer?.app.graphicsDevice.canvas;if(e.target!==canvas)return;
  const rect=canvas.getBoundingClientRect(),x=e.clientX-rect.left,y=e.clientY-rect.top;
  if(lastPointer&&Math.abs(x-lastPointer.x)<config.move&&Math.abs(y-lastPointer.y)<config.move)return;
  lastPointer={x,y};queued=lastPointer;clearTimeout(timer);timer=setTimeout(preview,Math.max(0,1000/config.rate-(performance.now()-lastPreview)));
 },true);
 // Warm only the visibility buffer after the camera stops. No centre is read or selected.
 let observed=null,stableAt=0,warming=false;
 setInterval(()=>{
  if(!m.viewer?.state.loaded||m.busy||warming||(!enabled&&!m.precision?.enabled))return;
  const view=signature();
  if(view!==observed){observed=view;stableAt=performance.now();return;}
  if(cache?.fullView===view||performance.now()-stableAt<350)return;
  const rect=m.viewer.app.graphicsDevice.canvas.getBoundingClientRect();warming=true;
  pick(rect.width/2,rect.height/2,{cacheOnly:true}).catch(()=>{stableAt=performance.now()+3000;}).finally(()=>warming=false);
 },200);
 // when the scene changes or the measurements are deleted, the panel is emptied (no values of the previous scene)
 return {releaseScene(){clearTimeout(timer);clearTimeout(updateTimer);queued=null;revision++;dispose();highlight=null;if(panel){showValues();status('Select a centre to inspect its neighbourhood.');}},get enabled(){return enabled},measure:async(x,y)=>{queued=null;clearTimeout(timer);while(locked)await new Promise(resolve=>setTimeout(resolve,5));return run(()=>inspect(x,y,config.mode==='Measure'));},draw,disable,clear(){overlay=null;lastShown=null;highlight=null;if(panel){showValues();status('Select a centre to inspect its neighbourhood.')}},config,inspect,pick};
}
