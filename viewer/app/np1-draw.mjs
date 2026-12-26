// Drawings (Draw menu) and comparison between methods.
// - Each vertex stays linked to its recorded click (record: camera, pixel, ray) through pointIds and recordIds.
// - Lengths (distance, polyline, curve) and areas (polygon) of each shape.
// - "Redraw with all methods": the same shapes with the points of each method on the same click; the methods not active
//   when drawing are recomputed by setting the camera to the recorded pose (as in Replay) and clicking the same ray.
// - DXF: one layer per method and entity type (LRP_points, LRP_lines, LRP_polygons, LRP_curves, SuperSplat_points…),
//   layer color = color of the method in the viewer.
import {evaluateCurve,cubicThrough} from './geometry.mjs';
import {restorePose,poseCheck,pixelFor} from './session-recorder.mjs';
import {registerOptions,displayText,METHODS,LRP_NAME} from './np1-ui.mjs';
const $=id=>document.getElementById(id);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

// method of the point/shape (data key) → result in the record, short name for the layers, button of the method
export const DRAW_METHODS=[
  {method:'Nuovo picker',result:'Nuovo picker',layer:'LRP',tool:'nuovo'},
  {method:'Picker',result:'S',layer:'SSV',tool:'Picker'},
  {method:'GS Centres · snap',result:'Centres',layer:'GC',tool:'Centres'},
  {method:'Complete',result:'AT',layer:'AT',tool:'Complete'},
  // basic pickers on the ray (layers MedianDepth_points…, MaxContribution_points…)
  {method:'MedianDepth',result:'MedianDepth',layer:'MED',tool:'MedianDepth'},
  {method:'MaxContribution',result:'MaxContribution',layer:'MaxContribution',tool:'MaxContribution'}
];
const BY_METHOD=Object.fromEntries(DRAW_METHODS.map(d=>[d.method,d]));
const BY_RESULT=Object.fromEntries(DRAW_METHODS.map(d=>[d.result,d]));
export const DRAW_TYPES=['Multipoint','Distance','Polyline','Polygon','Curve'];
export const DRAW_MIN={Multipoint:1,Distance:2,Polyline:2,Polygon:3,Curve:4};
const colorOf=method=>METHODS.find(m=>m.key===BY_METHOD[method]?.result)?.color;
const nameOf=method=>METHODS.find(m=>m.key===BY_METHOD[method]?.result)?.name||displayText(method);
const dist=(a,b)=>Math.hypot(a[0]-b[0],a[1]-b[1],a[2]-b[2]);

// ---------------------------------------------------------------- measurements of the shapes
export function shapeMetric(shape,vertices=shape.vertices){
  if(!vertices?.length)return null;
  if(shape.type==='Multipoint')return {kind:'points',value:vertices.length};
  if(shape.type==='Polygon'){
    // vector area (Newell): the area for a planar polygon; if not planar, the area of its projection on the mean plane
    const n=[0,0,0];for(let i=0;i<vertices.length;i++){const a=vertices[i],b=vertices[(i+1)%vertices.length];n[0]+=(a[1]-b[1])*(a[2]+b[2]);n[1]+=(a[2]-b[2])*(a[0]+b[0]);n[2]+=(a[0]-b[0])*(a[1]+b[1]);}
    let perimeter=0;for(let i=0;i<vertices.length;i++)perimeter+=dist(vertices[i],vertices[(i+1)%vertices.length]);
    return {kind:'area',value:Math.hypot(...n)/2,perimeter};
  }
  let path=vertices;
  if(shape.type==='Curve'){try{const c=cubicThrough(vertices);path=Array.from({length:513},(_,i)=>evaluateCurve(c,i/512));}catch{return null;}}
  let L=0;for(let i=1;i<path.length;i++)L+=dist(path[i-1],path[i]);
  return {kind:'length',value:L};
}
// values in project units, with no conversion to meters
const fmtMetric=(m,dec=Math.max(0,Math.min(8,Number(document.getElementById('digits')?.value)||4)))=>!m?'—':m.kind==='area'?m.value.toFixed(dec)+' units²':m.kind==='length'?m.value.toFixed(dec)+' units':m.value+' pts';

export function installDraw(state,{message,measureAt,operation,save,redraw}){
  const opt={source:'lrp'};let running=false;
  registerOptions('drawing',{save:()=>({...opt}),restore:v=>{if(v&&['lrp','all'].includes(v.source)){opt.source=v.source;const s=$('np1DrawSource');if(s)s.value=v.source;}}});

  // ------------------------------------------------------------ methods that give the vertices
  // Default: one method, vertices from the Light-Return Picker. "Each active method": one shape for each active method.
  // fellBack: LRP chosen but switched off; the start-of-drawing message says so (a separate message would be overwritten)
  let fellBack=false;
  function drawingMethods(){
    const lrp=state.precision?.enabled?state.precision.drawingMethods:[];
    const all=[...lrp,...state.methods.filter(m=>m==='Picker'||m==='Complete'),...(state.centreInspector?.enabled?['GS Centres · snap']:[]),...(state.baselines?.wanted()||[])];
    fellBack=opt.source==='lrp'&&!lrp.length;
    return fellBack?all:opt.source==='lrp'?lrp:all;
  }

  // ------------------------------------------------------------ link vertex → click, update of the vertices
  const recordOf=id=>state.records?.linked('point:'+id)||null;
  function recordIdsFor(points){return points.map(p=>recordOf(p.id)?.id??null);}
  // a vertex follows its point: if the point changes (second surface, other candidate) the shape is updated
  function syncShapes(){
    let changed=0;
    for(const s of state.shapes){
      if(!Array.isArray(s.pointIds))continue;
      const before=changed;  // a deleted point is gone: the vertex stays where it was
      s.pointIds.forEach((id,i)=>{const p=state.points.find(q=>q.id===id);if(p&&Array.isArray(p.xyz)&&(p.xyz[0]!==s.vertices[i]?.[0]||p.xyz[1]!==s.vertices[i]?.[1]||p.xyz[2]!==s.vertices[i]?.[2])){s.vertices[i]=p.xyz.slice();changed++;}});
      if(changed>before&&s.type==='Curve'){try{s.curve=cubicThrough(s.vertices);}catch{s.curve=null;}}
    }
    if(state.drawing?.type==='Curve')for(const [method,series] of Object.entries(state.drawing.series)){try{state.drawing.curves[method]=cubicThrough(series.map(p=>p.xyz));}catch{state.drawing.curves[method]=null;}}
    if(changed){save?.();redraw?.();render();}
    return changed;
  }
  // LRP indicators for each vertex (support, second hypothesis, warning)
  function vertexInfo(shape,i){
    const rec=state.records?.save().records.find(o=>o.id===shape.recordIds?.[i])||recordOf(shape.pointIds?.[i]);
    const q=rec?.results?.['Nuovo picker'],d=q?.diagnostics||{};
    return {record:rec,warning:!!d.warning&&shape.method==='Nuovo picker',text:d.warning_text,support:d.support,alt:d.alternative_ratio,choice:q?.choice};
  }

  // ------------------------------------------------------------ Redraw with all methods
  // same pose reconstruction as Replay (session-recorder.mjs): full camera state if recorded
  // (orbit distance included), otherwise from the ray and the view matrix
  function poseOf(rec){return restorePose(state.viewer,rec,state.toWorld);}  // asynchronous: corrects the camera state until it matches the recorded one
  async function idle(){const t=performance.now()+30000;await sleep(250);while((state.busy||!(state.session?.idle??true))&&performance.now()<t)await sleep(100);}
  function setTools(keys){for(const d of DRAW_METHODS){const b=$('pick-'+d.tool);if(b&&(b.getAttribute('aria-pressed')==='true')!==keys.includes(d.tool))b.click();}}
  async function redrawAll(){
    if(state.drawing){message('Finish the drawing first.');return;}
    if(state.busy)return;
    const sources=state.shapes.filter(s=>!s.derivedFrom&&s.dataset===state.current?.id&&s.type!=='Multipoint'&&Array.isArray(s.recordIds));
    if(!sources.length){message('No drawing to redraw: draw a distance, polyline, polygon or curve first.');return;}
    const recs=()=>state.records.save().records,byId=id=>recs().find(o=>o.id===id);
    // for each click, the missing methods (not active when drawing, or failed)
    const needs=new Map();
    for(const s of sources)for(const rid of s.recordIds){const o=byId(rid);if(!o)continue;const miss=DRAW_METHODS.filter(d=>o.results?.[d.result]?.status!=='VALID'&&!o.redrawn?.[d.result]).map(d=>d.tool);/* a click already recomputed is not computed again */if(miss.length)needs.set(rid,miss);}
    const before=state.workbench?.selectedKeys()||[];
    const mgr=state.viewer.metrology.viewer.cameraManager,saved={p:mgr.camera.position.clone(),a:mgr.camera.angles.clone(),d:mgr.camera.distance};
    const gd=state.viewer.app.graphicsDevice;let fbDiff=0,done=0;
    state.atQueue?.hold(true);  // the AutoTriangulate queue does not move the camera during Redraw
    try{
      for(const [rid,tools] of needs){
        const o=byId(rid);if(!o)continue;
        setTools(tools);await sleep(300);
        const pose=await poseOf(o);await sleep(1200);
        // as in Replay: the recorded pixel if the view is identical, otherwise the projection of the recorded ray
        const check=poseCheck(state.viewer,o),P=pixelFor(state.viewer,o,pose.W,check,pose.full);
        // size measured after the methods are on: in a narrow window a new active method can wrap the toolbar and shrink the scene
        if(o.camera?.deviceWidth&&(o.camera.deviceWidth!==gd.width||o.camera.deviceHeight!==gd.height))fbDiff++;
        state.redrawTag={of:rid,methods:tools.map(t=>DRAW_METHODS.find(d=>d.tool===t).result),camera:pose.full?'recorded state (orbit)':'rebuilt from the ray (older click)',state_matched:pose.matched,exact:check.exact,pixel:P.recorded?'recorded':'projected'};
        try{await measureAt(P.x,P.y);}catch(e){}
        await idle();
        // the recomputed click gives the points of the missing methods: they are copied as "recomputed" into the original record
        const fresh=state.records.current();
        if(fresh?.redraw?.of===rid){
          o.redrawnBy=fresh.id;
          for(const t of tools){const d=DRAW_METHODS.find(x=>x.tool===t);const q=fresh.results?.[d.result];if(q)o.redrawn={...(o.redrawn||{}),[d.result]:{id:q.id,status:q.status,xyz:q.xyz,record:fresh.id,reference:q.reference??null}};}
        }
        done++;message('Redraw · '+done+'/'+needs.size+' clicks recomputed at the recorded pose');
      }
    }finally{
      state.redrawTag=null;setTools(before);state.atQueue?.hold(false);
      mgr.camera.position.copy(saved.p);mgr.camera.angles.copy(saved.a);mgr.camera.distance=saved.d;mgr.snap();state.viewer.app.renderNextFrame=true;
    }
    // shapes of each method with the points of that method on the same clicks
    // "added" counts only the new shapes: those recomputed before are rebuilt equal and are not counted
    const had=new Set(state.shapes.filter(x=>x.derivedFrom).map(x=>displayText(x.id)));let made=0,incomplete=0;
    for(const s of sources){
      state.shapes=state.shapes.filter(x=>x.derivedFrom!==s.id);
      for(const d of DRAW_METHODS){
        if(d.method===s.method)continue;
        // already present on the same clicks: drawn ("each method" mode) or already recomputed from another shape of the same clicks
        if(state.shapes.some(x=>x.method===d.method&&JSON.stringify(x.recordIds)===JSON.stringify(s.recordIds)))continue;
        const pts=s.recordIds.map(rid=>{const o=byId(rid);const q=o?.results?.[d.result];if(q?.status==='VALID'&&Array.isArray(q.xyz))return {id:q.id,xyz:q.xyz,recomputed:false};const r=o?.redrawn?.[d.result];return r?.status==='VALID'&&Array.isArray(r.xyz)?{id:r.id,xyz:r.xyz,recomputed:true}:null;});
        if(pts.some(p=>!p)){incomplete++;continue;}
        const vertices=pts.map(p=>p.xyz.slice());let curve=null;if(s.type==='Curve'){try{curve=cubicThrough(vertices);}catch{incomplete++;continue;}}
        state.shapes.push({id:s.id+'·'+d.layer,type:s.type,method:d.method,color:state.colors[d.method]||colorOf(d.method),vertices,pointIds:pts.map(p=>p.id),recordIds:s.recordIds.slice(),
          recomputed:pts.map(p=>p.recomputed),derivedFrom:s.id,curve,closed:s.closed,dataset:s.dataset,datasetName:s.datasetName});if(!had.has(s.id+'·'+d.layer))made++;
      }
    }
    save?.();redraw?.();render();
    message(`Redraw with all methods: ${made} shape(s) added, ${needs.size} click(s) recomputed at the recorded pose`+(incomplete?`, ${incomplete} not possible (a method failed on a vertex)`:'')+(fbDiff?` · ${fbDiff} click(s) recorded with another window size: GPU methods may differ`:'')+'.');
  }

  // ------------------------------------------------------------ "Drawings" panel in the side panel
  const section=document.createElement('details');section.className='np-section np-draw';section.id='np1Drawings';section.open=true;
  section.innerHTML=`<summary>Drawings · length and area by method</summary>
<div class="np-draw-bar"><label class="np-field" title="Which method gives the vertices while drawing">Vertices from <select id="np1DrawSource"><option value="lrp">Light-Return Picker (default)</option><option value="all">Each active method (one shape per method)</option></select></label></div>
<div class="np-draw-bar"><button type="button" id="np1Redraw" title="Same shapes from every method on the same clicks; methods that were off are recomputed at the recorded camera pose">Redraw with all methods</button><button type="button" id="np1DrawDxf" title="DXF with one layer per method and entity type (LRP_points, LRP_lines, …), coloured like the methods">Export DXF</button></div>
<div id="np1DrawList"><p class="np-muted">Draw from the Draw menu: points, distance, polyline, polygon, NURBS curve.</p></div>`;
  function place(){const host=$('np1Profile')?.parentElement;if(host&&!section.isConnected)host.insertBefore(section,$('np1Profile'));}
  function render(){
    place();const list=$('np1DrawList');if(!list)return;
    const shapes=state.shapes.filter(s=>s.dataset===state.current?.id);
    section.hidden=!shapes.length&&!state.drawing;
    if(!shapes.length){list.innerHTML='<p class="np-muted">Draw from the Draw menu: points, distance, polyline, polygon, NURBS curve.</p>';return;}
    const el=(t,c,x)=>{const n=document.createElement(t);if(c)n.className=c;if(x!=null)n.textContent=x;return n;};
    // three columns; the shape name is a header row of the group, so the table also fits in a narrow panel
    const table=el('table','np-table np-draw-table'),head=el('tr');for(const h of ['Method','Value','Δ vs LRP'])head.append(el('th',null,h));const th=el('thead');th.append(head);table.append(th);
    const tb=el('tbody');
    const fmtDelta=(d,kind)=>(d>=0?'+':'')+d.toFixed(Math.max(0,Math.min(8,Number(document.getElementById('digits')?.value)||4)))+(kind==='area'?' units²':' units');
    // a group = the shapes on the same clicks: the LRP shape, the recomputed ones and, in "each method" mode, the other methods
    const groups=new Map();for(const s of shapes){const k=Array.isArray(s.recordIds)&&s.recordIds.length&&s.recordIds.every(Boolean)?'r:'+s.recordIds.join(','):(s.derivedFrom||s.id);if(!groups.has(k))groups.set(k,[]);groups.get(k).push(s);}
    for(const [,group] of groups){
      const k=group.filter(s=>!s.derivedFrom).map(s=>s.id).join(' · ')||group[0].derivedFrom||group[0].id;
      const ref=group.find(s=>s.method==='Nuovo picker'),refM=ref?shapeMetric(ref):null;
      group.sort((a,b)=>DRAW_METHODS.findIndex(d=>d.method===a.method)-DRAW_METHODS.findIndex(d=>d.method===b.method));
      // E57 at the clicked pixel (E57 point near the surface at the pixel, measured by the Inspector): same measure on the cloud
      const base=group.find(s=>!s.derivedFrom)||group[0];
      const e57=Array.isArray(base.recordIds)?base.recordIds.map(rid=>{const o=state.records.save().records.find(x=>x.id===rid);return state.sameReference?.(o)?o?.precisionClick?.fixed_inspector?.xyz:null;}):[];
      const e57M=e57.length&&e57.every(Array.isArray)?shapeMetric(base,e57):null;
      const warn=ref&&Array.isArray(ref.recordIds)?ref.recordIds.map((_,j)=>vertexInfo(ref,j)).filter(v=>v.warning).length:0;
      const g=el('tr','np-draw-group'),gtd=el('td');gtd.colSpan=3;gtd.append(el('span',null,k+' · '+base.type+' ('+base.vertices.length+')'));
      if(warn)gtd.append(el('span','np-chip warn','check ×'+warn));
      g.title=(warn?warn+' LRP vertex(es) with the ambiguity warning (low support or a strong second surface) · ':'')+'click to select the shape';
      g.onclick=()=>{state.selection?.clear();state.selection?.add('shape:'+base.id);state.refreshSelection?.();render();};g.append(gtd);tb.append(g);
      group.forEach(s=>{
        const m=shapeMetric(s),tr=el('tr',state.selection?.has('shape:'+s.id)?'sel':'');tr.style.setProperty('--ink',s.color);
        const meth=el('td','np-name');meth.append(el('span','np-dot'),el('span',null,' '+nameOf(s.method)));
        if(s.recomputed?.some(Boolean))meth.append(el('span','np-chip','recomputed'));
        const delta=refM&&m&&s!==ref&&refM.kind===m.kind?m.value-refM.value:null;
        tr.append(meth,el('td','num',fmtMetric(m)),el('td','num',delta==null?(s===ref?'ref.':'—'):fmtDelta(delta,m.kind)));
        tr.title=(s.recomputed?.some(Boolean)?'Points recomputed at the recorded camera pose · ':'')+'click to select the shape';
        tr.onclick=()=>{state.selection?.clear();state.selection?.add('shape:'+s.id);state.refreshSelection?.();render();};
        tb.append(tr);
      });
      // after "Redraw": a method without a shape because it failed on some vertex is listed with the reason, not left out
      if(group.some(s=>s.derivedFrom)&&Array.isArray(base.recordIds)){
        const recs=state.records.save().records;
        for(const d of DRAW_METHODS){
          if(group.some(s=>s.method===d.method))continue;
          const failed=base.recordIds.filter(rid=>{const o=recs.find(x=>x.id===rid);const r=o?.redrawn?.[d.result];return o?.results?.[d.result]?.status!=='VALID'&&r&&r.status!=='VALID';}).length;
          if(!failed)continue;
          const tr=el('tr','np-e57row');tr.style.setProperty('--ink',colorOf(d.method));const meth=el('td','np-name');meth.append(el('span','np-dot'),el('span',null,' '+nameOf(d.method)));
          tr.append(meth,el('td','num','—'),el('td','num','failed ×'+failed));
          tr.title='No valid point from this method on '+failed+(failed>1?' vertices':' vertex')+' of the shape, so the shape cannot be drawn with it';tb.append(tr);
        }
      }
      // same convention as the other rows: Δ = value of the row − LRP
      if(e57M){const tr=el('tr','np-e57row');const d=refM&&refM.kind===e57M.kind?e57M.value-refM.value:null;
        tr.append(el('td','np-name','E57 at the clicked pixels'),el('td','num',fmtMetric(e57M)),el('td','num',d==null?'—':fmtDelta(d,e57M.kind)));
        tr.title='Same shape with each vertex on the E57 point at the clicked pixel (E57 nearest to the rendered surface, from the Inspector); Δ = E57 − LRP';tb.append(tr);}
    }
    table.append(tb);list.replaceChildren(table);
    const note=el('p','np-muted','Lengths in project units, areas in square project units; Δ = row − LRP, in the same units. "check" = LRP vertices with the ambiguity warning; "recomputed" = points recomputed at the recorded camera pose.');list.append(note);
  }
  setTimeout(()=>{place();const s=$('np1DrawSource');if(s){s.value=opt.source;s.onchange=()=>{opt.source=s.value;save?.();};}
    // not inside operation(): redrawAll calls measureAt, which has its own operation for each click
    $('np1Redraw').onclick=()=>{if(!running){running=true;redrawAll().catch(e=>message('Redraw: '+e.message)).finally(()=>{running=false;});}};$('np1DrawDxf').onclick=()=>$('dxf')?.click();render();},0);
  setInterval(()=>{if(!state.busy)render();},1500);

  // ------------------------------------------------------------ DXF with layers per method and type
  function exportDxf(points,shapes){
    const layers=new Map();const layer=(method,kind)=>{const d=BY_METHOD[method];const name=(d?.layer||(method==='SE'?'SSE':'Other'))+'_'+kind;if(!layers.has(name))layers.set(name,colorOf(method)||'#ffffff');return name;};
    const ents=[];
    for(const p of points)if(Array.isArray(p.xyz))ents.push({kind:'POINT',layer:layer(p.method,'points'),p:p.xyz});
    for(const s of shapes){
      if(s.type==='Multipoint')continue;  // the vertices are already points
      if(s.type==='Curve'){let c=s.curve;if(!c){try{c=cubicThrough(s.vertices);}catch{c=null;}}if(c)ents.push({kind:'SPLINE',layer:layer(s.method,'curves'),c});continue;}
      ents.push({kind:'POLYLINE',layer:layer(s.method,s.type==='Polygon'?'polygons':'lines'),v:s.vertices,closed:s.type==='Polygon'});
    }
    return dxfText(layers,ents);
  }
  return {drawingMethods,syncShapes,redrawAll,render,exportDxf,vertexInfo,get options(){return opt;},get fellBack(){return fellBack;},recordIdsFor};
}

// ---------------------------------------------------------------- DXF writer (R2004, text)
// nearest ACI color (for programs that do not read true color) + 24-bit true color (group 420) on the layer;
// the entities have color BYLAYER (62 = 256)
function aciTable(){
  const t=[[0,0,0],[255,0,0],[255,255,0],[0,255,0],[0,255,255],[0,0,255],[255,0,255],[255,255,255],[128,128,128],[192,192,192]];
  // AutoCAD ACI palette: 24 hues every 15°, brightness 1 / 0.65 / 0.5 / 0.3 / 0.15, odd indices at 50% saturation
  const hsv=(h,s,v)=>{const c=v*s,x=c*(1-Math.abs((h/60)%2-1)),m=v-c;const [r,g,b]=h<60?[c,x,0]:h<120?[x,c,0]:h<180?[0,c,x]:h<240?[0,x,c]:h<300?[x,0,c]:[c,0,x];return [r+m,g+m,b+m].map(u=>Math.floor(u*255+1e-9));};
  for(let i=10;i<250;i++){const h=Math.floor((i-10)/10)*15,k=(i-10)%10,v=[1,1,.65,.65,.5,.5,.3,.3,.15,.15][k],s=k%2?.5:1;t[i]=hsv(h,s,v);}
  [51,91,132,173,214,255].forEach((g,j)=>{t[250+j]=[g,g,g];});
  return t;
}
const ACI=aciTable();
function nearestAci(hex){const c=[1,3,5].map(i=>parseInt(hex.slice(i,i+2),16));let best=7,bd=Infinity;for(let i=1;i<256;i++){const d=ACI[i].reduce((s,v,k)=>s+(v-c[k])**2,0);if(d<bd){bd=d;best=i;}}return best;}
function dxfText(layers,ents){
  const L=[],put=(c,v)=>{if(typeof v==='number'&&!Number.isFinite(v))throw Error('DXF contains a non-finite coordinate.');L.push(String(c),String(v));};
  const xyz=(p,c=10)=>{put(c,p[0]);put(c+10,p[1]);put(c+20,p[2]);};
  let next=0x20;const h=()=>(next++).toString(16).toUpperCase();
  const ltypes=h(),layersT=h(),blocks=h(),model=h(),paper=h(),dict=h(),plotDict=h(),plotStyle=h();
  const table=(name,id,count)=>{put(0,'TABLE');put(2,name);put(5,id);put(330,'0');put(100,'AcDbSymbolTable');put(70,count);};
  const record=(type,owner,sub,id=h())=>{put(0,type);put(5,id);put(330,owner);put(100,'AcDbSymbolTableRecord');put(100,sub);};
  put(0,'SECTION');put(2,'HEADER');put(9,'$ACADVER');put(1,'AC1018');put(9,'$HANDSEED');const seed=L.length+1;put(5,'0');put(9,'$INSUNITS');put(70,6);put(0,'ENDSEC');
  put(0,'SECTION');put(2,'TABLES');table('LTYPE',ltypes,3);
  for(const n of ['ByLayer','ByBlock','CONTINUOUS']){record('LTYPE',ltypes,'AcDbLinetypeTableRecord');put(2,n);put(70,0);put(3,n==='CONTINUOUS'?'Solid line':'');put(72,65);put(73,0);put(40,0);}put(0,'ENDTAB');
  table('LAYER',layersT,layers.size+1);record('LAYER',layersT,'AcDbLayerTableRecord');put(2,'0');put(70,0);put(62,7);put(6,'CONTINUOUS');put(290,1);put(370,-3);put(390,plotStyle);
  for(const [name,hex] of layers){record('LAYER',layersT,'AcDbLayerTableRecord');put(2,name);put(70,0);put(62,nearestAci(hex));put(420,parseInt(hex.slice(1),16));put(6,'CONTINUOUS');put(290,1);put(370,-3);put(390,plotStyle);}
  put(0,'ENDTAB');const styles=h();table('STYLE',styles,1);record('STYLE',styles,'AcDbTextStyleTableRecord');put(2,'Standard');put(70,0);put(40,0);put(41,1);put(50,0);put(71,0);put(42,2.5);put(3,'txt.shx');put(4,'');put(0,'ENDTAB');
  for(const n of ['VPORT','VIEW','UCS','DIMSTYLE']){table(n,h(),0);if(n==='DIMSTYLE'){put(100,'AcDbDimStyleTable');put(71,0);}put(0,'ENDTAB');}
  const appids=h();table('APPID',appids,1);record('APPID',appids,'AcDbRegAppTableRecord');put(2,'ACAD');put(70,0);put(0,'ENDTAB');table('BLOCK_RECORD',blocks,2);
  for(const [n,id] of [['*Model_Space',model],['*Paper_Space',paper]]){record('BLOCK_RECORD',blocks,'AcDbBlockTableRecord',id);put(2,n);put(70,0);}
  put(0,'ENDTAB');put(0,'ENDSEC');put(0,'SECTION');put(2,'BLOCKS');
  for(const [n,o] of [['*Model_Space',model],['*Paper_Space',paper]]){put(0,'BLOCK');put(5,h());put(330,o);put(100,'AcDbEntity');put(8,'0');put(100,'AcDbBlockBegin');put(2,n);put(70,0);xyz([0,0,0]);put(3,n);put(1,'');put(0,'ENDBLK');put(5,h());put(330,o);put(100,'AcDbEntity');put(8,'0');put(100,'AcDbBlockEnd');}
  put(0,'ENDSEC');put(0,'SECTION');put(2,'ENTITIES');
  const base=(type,layer,owner=model)=>{const id=h();put(0,type);put(5,id);put(330,owner);put(100,'AcDbEntity');put(8,layer);put(62,256);return id;};
  for(const e of ents){
    if(e.kind==='POINT'){base('POINT',e.layer);put(100,'AcDbPoint');xyz(e.p);}
    else if(e.kind==='POLYLINE'){const o=base('POLYLINE',e.layer);put(100,'AcDb3dPolyline');put(66,1);xyz([0,0,0]);put(70,8|(e.closed?1:0));
      for(const p of e.v){base('VERTEX',e.layer,o);put(100,'AcDbVertex');put(100,'AcDb3dPolylineVertex');xyz(p);put(70,32);}base('SEQEND',e.layer,o);}
    else if(e.kind==='SPLINE'){const c=e.c;base('SPLINE',e.layer);put(100,'AcDbSpline');put(70,0);put(71,c.degree);put(72,c.knots.length);put(73,c.controlPoints.length);put(74,0);put(42,1e-9);put(43,1e-9);put(44,1e-9);
      for(const k of c.knots)put(40,k);for(const p of c.controlPoints)xyz(p);}
  }
  put(0,'ENDSEC');put(0,'SECTION');put(2,'OBJECTS');put(0,'DICTIONARY');put(5,dict);put(330,'0');put(100,'AcDbDictionary');put(281,1);put(3,'ACAD_PLOTSTYLENAME');put(350,plotDict);
  put(0,'ACDBDICTIONARYWDFLT');put(5,plotDict);put(330,dict);put(100,'AcDbDictionary');put(281,1);put(3,'Normal');put(350,plotStyle);put(100,'AcDbDictionaryWithDefault');put(340,plotStyle);
  put(0,'ACDBPLACEHOLDER');put(5,plotStyle);put(330,plotDict);put(0,'ENDSEC');put(0,'EOF');L[seed]=h();return L.join('\r\n')+'\r\n';
}
