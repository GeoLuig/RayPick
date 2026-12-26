// «Export» panel: 1) every measured point (also without Record), 2) records of the clicks,
// 3) deletion. The old panel #ri stays as the container; its unused controls are kept hidden because other modules read them.
import {METHODS,distanceClass,projectT,displayLabel} from './np1-ui.mjs';
import {shortOf} from './method-names.mjs';
import {ask} from './raypick-view.mjs';
import {captureOfRecord} from './np1-baselines.mjs';
const $=id=>document.getElementById(id);
const dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0),sub=(a,b)=>a.map((x,i)=>x-b[i]);
const el=(tag,attrs={},...kids)=>{const n=document.createElement(tag);for(const [k,v] of Object.entries(attrs)){if(k==='text')n.textContent=v;else n.setAttribute(k,v);}n.append(...kids.filter(Boolean));return n;};
const cell=x=>x==null||x===''?'':'"'+String(x).replaceAll('"','""')+'"';
export const toCsv=rows=>rows.map(r=>r.map(cell).join(',')).join('\r\n');
export const POINT_COLUMNS=['id','click','method','x','y','z','depth','epsilon','e57_distance','e57_distance_over_epsilon','e57_class','mesh_distance','mesh_signed_distance','mesh_distance_over_epsilon','mesh_class',
  'scene','name','method_key','color','e57_delta_x','e57_delta_y','e57_delta_z','internal_sigma_x','internal_sigma_y','internal_sigma_z','rms_px','used_rays','captured_images','reference_mode'];
// class of the distance, from the value that is not rounded
const className=(d,T)=>{const c=Number.isFinite(d)?distanceClass(d,T):null;return c?['','<= epsilon','epsilon - 2.5 epsilon','2.5 epsilon - 5 epsilon','> 5 epsilon'][c.n]:null;};

export function installExport115(state,{download,resultIndex,message}){
  const file=(name,text,type)=>{state.lastExport={name,text};download(text,name,type);};
  // ---------------------------------------------------------------- 1) points
  function pointRows(){
    const index=resultIndex(),T=projectT(),rows=[POINT_COLUMNS];
    for(const p of state.points){
      const e=index.get(p.id),d=e?state.distances(e.o,e.q):{},e57=e?d.e57:state.useE57()&&state.sameReference(p)?p.reference?.distance:null,m=d.mesh;
      const delta=state.useE57()&&state.sameReference(e?.o??p)?p.reference?.delta:null,ratio=v=>Number.isFinite(v)&&T?v/T:null;
      const depth=e&&Array.isArray(p.xyz)?e.q.depth??dot(sub(p.xyz,e.o.C),e.o.r):null;
      rows.push([p.id,e?.o.id,e?shortOf(e.key):p.method,...p.xyz,depth,T,e57,ratio(e57),className(e57,T),m?.distance,m?.along_ray,ratio(m?.distance),className(m?.distance,T),
        p.datasetName,displayLabel(p.name||p.id+'-'+p.method,{short:true}),p.method,p.color||state.colors[p.method],...(delta||[null,null,null]),...(p.sigma||[null,null,null]),p.rms,p.used,p.images,state.modeUi.active()]);
    }
    return rows;
  }
  const exported=new Set();
  function exportPoints(){
    if(!state.points.length){message('No measured points to export yet.');return;}
    file('RayPick-points.csv',toCsv(pointRows()),'text/csv');for(const p of state.points)exported.add(p.id);
    message(state.points.length+' measured points exported (RayPick-points.csv).');
  }
  const unsaved=()=>state.points.filter(p=>!exported.has(p.id)).length;

  // ---------------------------------------------------------------- 2) records
  // light stopped by each Gaussian on the clicked pixel (the bars of the chart «SSV · opacity»), from the precision service
  async function gaussians(){
    const o=state.records.current();if(!o)return;
    try{
      const cap=captureOfRecord(o);if(!cap)throw Error('the camera of this click is not in the record (older measurement)');
      if(o.dataset!==state.current?.id)throw Error('this measurement belongs to another scene');
      const d=(await state.precision.profile(o,cap,['pixel'])).pixel;if(!d?.depth)throw Error('no Gaussian on the clicked ray');
      file('RayPick-'+o.id+'-gaussians.csv',toCsv([['click','order','depth','light','cumulative_opacity'],...d.depth.map((z,i)=>[o.id,i+1,z,d.light[i],d.cumulative[i]])]),'text/csv');
    }catch(e){message('Gaussians along the ray: '+e.message);}
  }
  // the charts of the side panel as they are on the screen, one under the other, with their styles written in the file
  const STYLE=['fill','stroke','stroke-width','stroke-dasharray','opacity','fill-opacity','stroke-opacity','font-family','font-size','font-weight','text-anchor','paint-order','stroke-linejoin','stroke-linecap','visibility','display'];
  function chart(){
    const o=state.records.current(),list=[...document.querySelectorAll('#np1Results svg.np-ray')].filter(s=>s.getBoundingClientRect().width>0);
    if(!list.length){message('The charts of this click are not ready yet.');return;}
    const NS='http://www.w3.org/2000/svg',W=Math.max(...list.map(s=>s.viewBox.baseVal.width||s.clientWidth)),out=document.createElementNS(NS,'svg');let y=26;
    const text=(t,yy)=>{const n=document.createElementNS(NS,'text');n.setAttribute('x','8');n.setAttribute('y',yy);n.setAttribute('fill','#e8ecef');n.setAttribute('font-family','Segoe UI, sans-serif');n.setAttribute('font-size','12');n.setAttribute('font-weight','600');n.textContent=t;return n;};
    out.append(text(o.id+' · '+(o.name||''),17));
    for(const s of list){
      const c=s.cloneNode(true),A=[s,...s.querySelectorAll('*')],B=[c,...c.querySelectorAll('*')];
      A.forEach((n,i)=>{const cs=getComputedStyle(n);B[i].setAttribute('style',STYLE.map(k=>k+':'+cs.getPropertyValue(k)).join(';'));B[i].removeAttribute('class');});
      const h=s.viewBox.baseVal.height||s.clientHeight;c.setAttribute('x','0');c.setAttribute('y',String(y+18));c.setAttribute('width',String(s.viewBox.baseVal.width||s.clientWidth));c.setAttribute('height',String(h));
      out.append(text(s.classList.contains('np-evid')?'LRP · evidence':s.classList.contains('np-opac')?'SSV · opacity':'Methods along the ray',y+12),c);y+=h+28;
    }
    out.setAttribute('xmlns',NS);out.setAttribute('width',W);out.setAttribute('height',y);out.setAttribute('viewBox',`0 0 ${W} ${y}`);
    const bg=document.createElementNS(NS,'rect');bg.setAttribute('width','100%');bg.setAttribute('height','100%');bg.setAttribute('fill','#12161c');out.prepend(bg);
    file('RayPick-'+o.id+'-ray-profile.svg',new XMLSerializer().serializeToString(out),'image/svg+xml');
  }

  // ---------------------------------------------------------------- panel
  const ri=$('ri'),header=ri.querySelector('header');
  const old=el('div',{id:'rpOldRecords',hidden:''});for(const n of [...ri.children])if(n!==header)old.append(n);ri.append(old);  // still in the document: the buttons below are found by id
  header.replaceChildren(el('strong',{text:'Export'}),Object.assign($('hideRecords')||el('button',{id:'hideRecords'}),{textContent:'×',title:'Close',className:'np-float-x'}));
  const put=(id,text,title,click)=>{const b=$(id)||el('button',{type:'button',id});b.type='button';b.hidden=false;b.classList.remove('np2-removed');b.textContent=text;b.title=title;if(click)b.onclick=click;return b;};
  const count=el('p',{class:'np-muted',id:'rpExportCount'});
  const points=el('section',{},el('h3',{text:'Measured points'}),count,el('div',{class:'rp-export-row'},
    put('csv','Export points (CSV)','One row per measured point, recorded or not: click, method, X Y Z, depth, epsilon and, with a reference, the distance, the distance over epsilon and the class',exportPoints),
    put('precisionJSON','Full session (JSON)','Every click with its camera, ray, options and results of all methods, and the list of the points')));
  const recs=el('section',{id:'rpExportRecords'},el('h3',{text:'Click records'}),
    el('div',{class:'rp-export-pick'},el('label',{title:'Click whose note, Gaussians and charts are exported'},'Click ',$('observations')),el('label',{title:'Free text saved with the click'},'Note ',$('noteRec'))),
    el('p',{class:'np-muted',text:'Selected click'}),
    el('div',{class:'rp-export-row'},
      put('rpGaussCsv','Gaussians along the ray (CSV)','Gaussians on the clicked pixel in order of depth: depth, light stopped by each one, cumulative opacity',gaussians),
      put('exportSvg','Ray profile (SVG)','The charts of the side panel for this click, as a drawing',chart)),
    el('p',{class:'np-muted',text:'All clicks'}),
    el('div',{class:'rp-export-row'},
      put('exportMethods','Methods (CSV)','One row per click and method: status, X Y Z, depth, distance from the ray, distances to the references; failed methods included'),
      put('exportGroups','Depth groups (CSV)','Groups of Gaussian centers found along each ray by the opacity profile: depth, opacity step, cumulative opacity'),
      put('cloudCsv','Nearest reference points (CSV)','Nearest point of the reference point cloud for each result (JSON in the third column)'),
      put('exportRec','Records (JSON)','All the records of the clicks with their settings')));
  const del=el('section',{id:'rpExportDelete'},put('deleteRec','Delete record…','Deletes the selected click and its markers',async()=>{
    const o=state.records.current();if(!o||state.busy)return;
    if(await ask('Delete '+o.id+' and its markers?',{ok:'Delete',danger:true,detail:'You can undo it with Ctrl+Z.'}))state.deleteKeys(new Set(['record:'+o.id,...state.records.ids(o).map(id=>'point:'+id)]));}));
  ri.replaceChildren(header,points,recs,del,old);ri.classList.add('np-floating','rp-export');document.body.append(ri);ri.hidden=true;
  $('csv').classList.add('np-primary');$('deleteRec').classList.add('rp-danger');
  function refresh(){
    if(ri.hidden)return;const n=state.points.length,k=state.records.all().length;
    count.textContent=n?n+' point'+(n===1?'':'s')+' in '+k+' click'+(k===1?'':'s')+(unsaved()?' · '+unsaved()+' not exported yet':' · all exported'):'No measured points yet.';
    $('csv').disabled=$('precisionJSON').disabled=!n&&!k;recs.hidden=del.hidden=!k;
  }
  const open=()=>{ri.hidden=false;state.records.refresh();refresh();};
  $('hideRecords').onclick=()=>{ri.hidden=true;};
  $('recordsButton').onclick=()=>{ri.hidden?open():ri.hidden=true;};
  $('csv').addEventListener('click',refresh);
  return {open,refresh,exportPoints,pointRows,unsaved,panel:ri};
}
