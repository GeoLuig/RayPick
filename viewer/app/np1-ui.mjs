// Interface layer.
// Arranges the existing commands (same ids and handlers) in a compact bar with menus, orders the side panel and
// adds the table of results per click with an interactive chart along the ray. Presentation only: the keys of the
// recorded data ('Nuovo picker', 'S', 'Centres', 'AT') do not change; only the displayed names are translated here.
import {renderRayView} from './np1-ray.mjs';
const REFERENCE_MODES=[['auto','All loaded references'],['e57','Point cloud (E57)'],['mesh','Mesh (OBJ)'],['both','E57 and mesh'],['none','None']];
const $=id=>document.getElementById(id);
const SVG='http://www.w3.org/2000/svg';

// The interface shows only the abbreviations (method-names.mjs, the single table); the full name is in the
// tooltip. The data keys do not change.
import {METHOD_NAMES,shortOf,fullOf,tipOf,toShort} from './method-names.mjs';
import {failureText,ServiceDown} from './service-guard.mjs';
export const LRP_NAME='LRP',LRP_SHORT='LRP';
export const LRP_TIP=tipOf('Nuovo picker');
export const GC_COLOR='#7dffd4';
const method=(key,color,onRay)=>({key,name:shortOf(key),short:shortOf(key),full:fullOf(key),color,onRay,tip:tipOf(key)});
export const METHODS=[
  method('Nuovo picker','#ff5c8a',true),
  method('S','#ffbd28',true),
  method('SE','#ff7f24',true),
  method('Centres',GC_COLOR,false),
  method('AT','#45cfff',false),
  method('MedianDepth','#9aa6ff',true)
];
export const LEGACY_METHODS=[{...method('MaxContribution','#ff8f3f',true),tip:fullOf('MaxContribution')}];
const BY_KEY=Object.fromEntries(METHODS.map(x=>[x.key,x]));
// added methods (folder picking_methods, added-methods.mjs): from here they enter Inspector, cards, statistics, exports
export function registerMethod({key,abbreviation,name,color}){
  if(BY_KEY[key])return BY_KEY[key];
  METHOD_NAMES[key]={short:abbreviation,full:name,tool:key};
  const m={key,name:abbreviation,short:abbreviation,full:name,color,onRay:true,tip:name+' — added method (folder picking_methods)',added:true};METHODS.push(m);BY_KEY[key]=m;return m;
}
export const displayName=key=>({GS:'GS Depth Probe'})[key]||shortOf(key);
export const shortName=key=>shortOf(key);
export const displayText=text=>toShort(text);
// Composite labels such as "P012 · Nuovo picker" or "P013-SuperSplat Picker" → abbreviation
export const displayLabel=text=>toShort(text).replace(/(P\d+)-/,'$1 · ');

// ---------------------------------------------------------------- one project tolerance T, four classes
// A single project T judges the results (the algorithms do not use it to choose the point). Same classes and colours in
// Inspector, table, chart along the ray, LRP card, GS Centers and ring of the selected marker.
// Four separate classes of the ratio d / T: green ≤ T, yellow T–2.5 T, red 2.5 T–5 T, purple > 5 T;
// the same as in statistiche_sessione.py. In the scene the measured point of each method takes the
// colour of its class when there is a reference (metrology.mjs, markerTone).
export const T_CLASSES=[
  {key:'good',max:1,color:'#43d269',ink:'#8fe8a8',label:'≤ T',n:1},
  {key:'fair',max:2.5,color:'#f2ea4b',ink:'#f4ec7a',label:'T–2.5 T',n:2},
  {key:'bad',max:5,color:'#e5443f',ink:'#ff8f8a',label:'2.5 T–5 T',n:3},
  {key:'beyond',max:Infinity,color:'#b36bff',ink:'#cfa3ff',label:'> 5 T',n:4}
];
export const FAILED_TONE='#8a9399';  // FAILED: grey, only in the statistics
export const BEYOND_TEXT='Beyond 5 T from the reference point cloud: probably the wrong layer or a floater';
export const CLASS_LEGEND='green ≤ T · yellow T–2.5 T · red 2.5 T–5 T · violet > 5 T';
export function projectT(){const v=Number($('projectT')?.value);return Number.isFinite(v)&&v>0?v:null;}
// numbers with the decimals of T plus one (T = 0.002 → 4 decimals; T = 0.015 → 4; T = 0.01 → 3)
export function tDecimals(T){if(!(T>0))return 3;const s=String(Number(T.toPrecision(6)));if(/e/.test(s))return Math.max(0,-Math.floor(Math.log10(T)));const i=s.indexOf('.');return i<0?0:s.length-i-1;}
export function tDigits(T=projectT()){return Number.isFinite(T)&&T>0?Math.min(6,tDecimals(T)+1):4;}
export function distanceClass(d,T=projectT()){
  if(!Number.isFinite(d)||!(T>0))return null;
  const ratio=d/T,c=T_CLASSES.find(c=>ratio<=c.max);return {...c,ratio,T};
}
// a distance in ε with one decimal, always with its unit; signed = distance to the mesh along the ray.
// The class (color) is always computed on the value before rounding: 1.04 ε reads «1.0 ε» and is yellow.
export function epsText(ratio,signed=false){
  if(!Number.isFinite(ratio))return '—';
  const v=Math.abs(ratio).toFixed(Math.abs(ratio)<100?1:0);
  return (signed&&Number(v)?(ratio<0?'−':'+'):'')+v+' ε';
}
// the second surface in plain words, and what the support S is
export const SUPPORT_TIP='share of the weight of the window (light divided by the screen area of the Gaussians) that is compatible with the selected layer. The warning appears when it is below 0.3 or when a second surface has at least half the evidence of the first.';
export const SURFACE_TIP='Another surface met by the clicked ray: its distance from the LRP point along the ray, and its evidence as a fraction of the evidence of the first surface';
export const surfaceText=(delta,evidence,T)=>epsText(Math.abs(delta)/T)+(delta<0?' in front':' behind')+' · '+(evidence<0.5?'weaker':'strong')+' ('+(Number.isFinite(evidence)?evidence.toFixed(2):'—')+')';
// bar of the table on a logarithmic scale: T at about 29%, 2.5 T at 52%, 10 T full
export const ratioBar=r=>Math.max(2,Math.min(100,Math.log10(1+r)/Math.log10(11)*100));

// ---------------------------------------------------------------- project options (save / open project)
// Each module registers its own options; the project saves them in a generic options block, which can be
// extended with new keys without changing the existing format.
const optionProviders=new Map();
export function registerOptions(key,provider){optionProviders.set(key,provider);}
export function saveOptions(){
  const out={};for(const [k,p] of optionProviders){try{const v=p.save();if(v!==undefined)out[k]=v;}catch(e){console.warn('Options '+k,e);}}
  return out;
}
export function restoreOptions(options){
  if(!options||typeof options!=='object')return;
  for(const [k,p] of optionProviders)if(k in options){try{p.restore(options[k]);}catch(e){console.warn('Options '+k,e);}}
}

// ---------------------------------------------------------------- autosave warning
export function autosaveStatus(ok,detail=''){
  const chip=$('np1Autosave');if(!chip)return;
  chip.hidden=!!ok;
  if(ok)return;
  // the real reason (a stopped service is not a project too large)
  const why=/too large|413/i.test(String(detail?.message??detail))?'the project is too large for the automatic recovery copy':detail instanceof ServiceDown?'the viewer service stopped':'the recovery copy could not be written';
  const s=chip.querySelector('span');if(s)s.textContent=' · '+why+'. Save project… ';
  chip.title='Automatic recovery copy not saved ('+(detail?.message??detail)+'). Use Project → Save project… to keep your work in a file.';
}

// ---------------------------------------------------------------- first E57 load: KD-tree index and display structure
// Appears only when the index is not in the cache (reading and building steps); at the next openings the host loads
// the index from disk and the panel stays closed.
const BUILD_STAGES=[
  [/fingerprint|source and cache/i,'Checking the file',0,.04],
  [/Reading reference cloud|Converting/i,'Reading the E57 (format conversion)',.04,.30],
  [/Reading reference coordinates/i,'Reading coordinates',.30,.62],
  [/Building KD-tree/i,'Building the KD-tree index',.62,.80],
  [/Saving KD-tree/i,'Saving the KD-tree index',.80,.86],
  [/Reading coordinates for the display/i,'Reading coordinates (display structure; the KD-tree is already cached)',.30,.80],
  [/Saving the display/i,'Saving the display structure',.93,.99],
  [/display/i,'Building the display structure',.86,.93]
];
export function isBuildPhase(phase){return /Reading reference|Building KD-tree|Saving KD-tree|display structure|Converting/i.test(String(phase||''));}
export const cloudJob={
  started:0,
  show(job){
    const box=$('np1CloudJob');if(!box)return;
    if(box.hidden){box.hidden=false;this.started=performance.now();}
    const phase=String(job.phase||''),stage=BUILD_STAGES.find(s=>s[0].test(phase));
    let value=stage?stage[2]:0;
    const total=Number(job.total),points=Number(job.points);
    if(stage&&Number.isFinite(total)&&total>0&&Number.isFinite(points))value=stage[2]+(stage[3]-stage[2])*Math.min(1,points/total);
    else if(Number.isFinite(job.fraction))value=stage?stage[2]+(stage[3]-stage[2])*Math.min(1,job.fraction):job.fraction;
    $('np1CloudBar').value=value;
    $('np1CloudStage').textContent=(stage?stage[1]:phase)+(Number.isFinite(points)&&points>0?' · '+points.toLocaleString('en-US')+(Number.isFinite(total)&&total>0?' / '+total.toLocaleString('en-US'):'')+' points':'');
    $('np1CloudTime').textContent=Math.round((performance.now()-this.started)/1000)+' s';
  },
  hide(){const box=$('np1CloudJob');if(box)box.hidden=true;}
};

function el(tag,attrs={},...children){
  const n=document.createElement(tag);
  for(const [k,v] of Object.entries(attrs)){if(v==null)continue;if(k==='class')n.className=v;else if(k==='text')n.textContent=v;else n.setAttribute(k,v);}
  n.append(...children.filter(Boolean));return n;
}
function svg(tag,attrs={},parent){const n=document.createElementNS(SVG,tag);for(const [k,v] of Object.entries(attrs))n.setAttribute(k,v);parent?.append(n);return n;}
// Program icon: a crosshair over Gaussians. The same drawing is used for the bar logo, the favicon (window and
// taskbar) and the executable (icon.svg, icon-*.png, .ico).
// The bar logo is 18 CSS px, so it uses the version for small sizes (16-24 px) of the same drawing: thicker
// strokes, less transparent Gaussians and a larger central point.
export const APP_ICON_SVG='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 64 64">'+
  '<rect width="64" height="64" rx="13" fill="#1C2836"/>'+
  '<ellipse cx="29" cy="34" rx="13" ry="6" fill="#3FB8C9" opacity="0.85" transform="rotate(-25 29 34)"/>'+
  '<ellipse cx="36" cy="30" rx="11" ry="5" fill="#3FB8C9" opacity="1" transform="rotate(30 36 30)"/>'+
  '<circle cx="32" cy="32" r="18" fill="none" stroke="#F2F4F7" stroke-width="4.2"/>'+
  '<line x1="32" y1="6" x2="32" y2="14" stroke="#F2F4F7" stroke-width="4.2" stroke-linecap="round"/>'+
  '<line x1="32" y1="50" x2="32" y2="58" stroke="#F2F4F7" stroke-width="4.2" stroke-linecap="round"/>'+
  '<line x1="6" y1="32" x2="14" y2="32" stroke="#F2F4F7" stroke-width="4.2" stroke-linecap="round"/>'+
  '<line x1="50" y1="32" x2="58" y2="32" stroke="#F2F4F7" stroke-width="4.2" stroke-linecap="round"/>'+
  '<circle cx="32" cy="32" r="6" fill="#F5A623"/></svg>';
export function appIcon(size=18){
  const s=new DOMParser().parseFromString(APP_ICON_SVG,'image/svg+xml').documentElement;
  s.setAttribute('width',size);s.setAttribute('height',size);s.setAttribute('class','np-logo');s.setAttribute('aria-hidden','true');
  return document.importNode(s,true);
}
// ⚙ is drawn (the character changes from font to font): wheel with 8 teeth, colour = currentColor (that of the method)
export function gearIcon(){
  let d='';const n=8,R=6.6,r=4.9;
  for(let i=0;i<n*4;i++){const a=(i/(n*4))*2*Math.PI-Math.PI/2,rad=(i%4<2)?R:r;d+=(i?'L':'M')+(7+rad*Math.cos(a)).toFixed(2)+','+(7+rad*Math.sin(a)).toFixed(2);}
  d+='ZM9.2,7A2.2,2.2 0 1 0 4.8,7A2.2,2.2 0 1 0 9.2,7Z';
  const s=svg('svg',{viewBox:'0 0 14 14',width:'14',height:'14','aria-hidden':'true'});svg('path',{d,'fill-rule':'evenodd',fill:'currentColor'},s);return s;
}
const sub=(a,b)=>a.map((x,i)=>x-b[i]),dot=(a,b)=>a.reduce((s,x,i)=>s+x*b[i],0);
const isVec=p=>Array.isArray(p)&&p.length===3&&p.every(Number.isFinite);

export function installNp1Ui(state,{message}){
  buildToolbar(state);
  const panel=buildPanel(state);
  return panel;
}

// ---------------------------------------------------------------- toolbar
function buildToolbar(state){
  const bar=$('toolbar');if(!bar||bar.dataset.np1)return;bar.dataset.np1='1';
  const take=id=>$(id);
  const label=(id,text,title)=>{const n=$(id);if(n){n.textContent=text;if(title)n.title=title;}return n;};
  const head=text=>el('div',{class:'np-menu-head',text});
  function menu(id,text,items,title){
    const d=el('details',{class:'np-menu',id});
    const s=el('summary',{title},el('span',{class:'np-menu-label',text}));d.append(s);
    const body=el('div',{class:'np-menu-body'});items.filter(Boolean).forEach(x=>body.append(x));d.append(body);
    // entries that open a dialog or start an action close the menu; fields (select, input) do not
    body.addEventListener('click',e=>{if(e.target.closest('button'))d.open=false;});
    return d;
  }
  document.addEventListener('pointerdown',e=>{for(const d of document.querySelectorAll('details.np-menu[open]'))if(!d.contains(e.target))d.open=false;});

  label('open','Open Gaussian Splatting (.ply)…','Open a Gaussian Splatting model (PLY)');
  label('axis',$('axis')?.textContent||'Source up: Z','Which axis is up in the source file (display only; coordinates stay in the source frame)');
  label('save','Save project…');label('restore','Open project…');
  label('reference','Open point cloud E57…','Open the reference point cloud (E57 file)');
  label('removeReference','Remove reference','Removes the point cloud from the project; the file stays on the disk');
  label('points','Point list');label('csv','Export points (CSV)');label('dxf','Export drawings (DXF)');
  label('draw-Curve','NURBS curve');label('drawingOptions','Drawing colors…');
  label('generalOptions','Display settings…','Number of digits shown (exports keep full precision)');
  // A single T: the separate Inspector threshold and the ring limits are not in the interface; the field
  // #threshold stays hidden and follows T (the click record still stores cloudThreshold).
  for(const id of ['threshold','greenQ','yellowQ']){const l=$(id)?.closest('label');if(l)l.hidden=true;}
  const hint=$('generalDialog')?.querySelector('.hint');if(hint)hint.textContent='Display only.';
  const syncT=()=>{const t=$('threshold'),p=$('projectT');if(t&&p&&Number(p.value)>0)t.value=p.value;};
  $('projectT')?.addEventListener('input',()=>{syncT();state.redraw?.();window.dispatchEvent(new Event('np1-tolerance'));});
  $('projectT')?.addEventListener('change',syncT);syncT();
  registerOptions('T',{save:()=>projectT(),restore:v=>{if(Number(v)>0){$('projectT').value=v;syncT();window.dispatchEvent(new Event('np1-tolerance'));}}});
  // the number of digits shown is saved in the project and recorded with each click, like the other options
  registerOptions('display',{save:()=>({digits:Number($('digits')?.value)}),restore:v=>{const d=Number(v?.digits);if(Number.isInteger(d)&&d>=0&&d<=12&&$('digits')){$('digits').value=d;$('digits').dispatchEvent(new Event('change'));}}});
  registerOptions('labels',{save:()=>state.labelMode||'selected',restore:v=>{if(['selected','all','none'].includes(v)){state.labelMode=v;const s=$('np1Labels');if(s)s.value=v;}}});
  // AutoTriangulate options (⚙ dialog): saved in the project
  const atKeys={orbitMax:'atOrbitMax',translationMax:'atTranslationMax',solution:'atSolution',directions:'branches'},atChecks={fastLocal:'fastLocal',adaptiveOrbit:'adaptiveOrbit'};
  registerOptions('autoTriangulate',{save:()=>Object.fromEntries([...Object.entries(atKeys).map(([k,id])=>[k,$(id)?.value]),...Object.entries(atChecks).map(([k,id])=>[k,!!$(id)?.checked])]),
    restore:v=>{if(!v)return;for(const [k,id] of Object.entries(atKeys)){const s=$(id);if(s&&v[k]!=null&&[...s.options].some(o=>o.value===String(v[k])))s.value=String(v[k]);}
      for(const [k,id] of Object.entries(atChecks)){const c=$(id);if(c&&typeof v[k]==='boolean')c.checked=v[k];}}});
  registerOptions('inspector',{save:()=>$('inspector')?.getAttribute('aria-pressed')==='true',restore:()=>{}});
  label('diagnosticsButton','Side panel');label('recordsButton','Records & exports');
  label('inspector','Inspector');  // removed from the interface; the hidden button keeps the old code working
  label('centerOptions','⚙','GC options');label('atSettings','⚙','AT options');
  // leftover texts of removed versions in the AutoTriangulate options
  {const o=$('atOrbitMax')?.querySelector('option[value="40"]');if(o)o.textContent='40';}
  // the 24° orbit applies to both solutions: the label must not suggest the joint solution, which is
  // not the default.
  {const o=$('atOrbitMax')?.querySelector('option[value="24"]');if(o)o.textContent='24';}
  {const h=[...($('atSolution')?.closest('form,dialog,div')?.querySelectorAll('p.hint')||[])].find(p=>/final adjustment is joint/.test(p.textContent));
    if(h)h.textContent=h.textContent.replace(/the final adjustment is joint\.?/,'the final solution is the one chosen below (on the clicked ray by default).');}
  const catalog=$('catalogScenes');if(catalog)catalog.title='Scenes listed in viewer/datasets.json';

  const scene=menu('np1MenuScene','Scene',[head('Scene'),take('open'),catalog?el('label',{class:'np-field'},'Catalog',catalog):null,take('axis'),take('lodControls'),
    head('Project'),take('newProject'),take('resumeProject'),take('save'),take('restore')],'Open a scene, catalog scenes, project files');
  const reference=menu('np1MenuReference','Reference',[head('Reference point cloud (E57)'),take('reference'),take('catalogReference'),take('removeReference'),...meshControls(state)],
    'Reference point cloud used to check every pick');
  const refChip=el('span',{class:'np-ref',id:'np1RefChip',title:'Reference scan'});
  const badge=$('referenceBadge');

  const tools=bar.querySelector('.wbTools');
  if(tools){tools.setAttribute('aria-label','Methods');const t=$('toolTolerance');if(t){t.firstChild.textContent='T ';t.title='Project tolerance T (project units, the units of the scene file). It judges every result against the reference point cloud: '+CLASS_LEGEND+'. The methods do not use T to choose the point.';}}

  // points, distance, polyline, polygon (area), NURBS curve; vertices taken from the LRP (Drawings panel)
  label('draw-Multipoint','Points','Points: each click adds a point');label('draw-Distance','Distance','Distance between two clicks (the second click finishes)');
  label('draw-Polyline','Polyline','Polyline: click the vertices, Enter or right-click to finish');label('draw-Polygon','Polygon (area)','Closed polygon with its area: click at least three vertices, Enter or right-click to finish');
  label('draw-Curve','NURBS curve','Degree-3 curve through at least four clicks');
  const draw=menu('np1MenuDraw','Draw',[head('Drawing'),take('draw-Multipoint'),take('draw-Distance'),take('draw-Polyline'),take('draw-Polygon'),take('draw-Curve'),take('drawingOptions')],'Points, distance, polyline, polygon and curve; vertices from the Light-Return Picker by default');
  const exportMenu=menu('np1MenuExport','Export',[head('Points and drawings'),take('points'),take('csv'),take('dxf')],'Lists and exports');
  const labels=el('select',{id:'np1Labels','aria-label':'3D labels',title:'Click number and method next to the points'},new Option('Selected measurement','selected'),new Option('All points','all'),new Option('None','none'));
  labels.value=state.labelMode||'selected';labels.onchange=()=>{state.labelMode=labels.value;state.redraw?.();};
  const view=menu('np1MenuView','View',[head('Panels'),take('diagnosticsButton'),take('recordsButton'),head('3D labels'),labels,head('Settings'),take('generalOptions')],'Panels, labels and display settings');
  const edit=el('div',{class:'np-group',role:'group','aria-label':'Edit'},take('select'),take('undoEdit'),take('clear'));
  const inspect=el('div',{class:'np-group',role:'group','aria-label':'Inspect'},take('inspector'));
  // "Replay" is a menu with the replay of a session and the series of targets (same width in the bar)
  const replayFile=$('sessionReplay')?.parentElement?.querySelector('input[type=file]')||document.querySelector('input[type=file][accept*=jsonl]');
  label('sessionReplay','Replay a recorded session…','Load a clicks.jsonl and repeat its clicks with the same camera and ray, recording a new session');
  const campaignButton=el('button',{type:'button',id:'np1CampaignOpen',title:'Load a target file and run it: the camera goes to each target pose and clicks (automatic) or waits for your click (operator), recording the session',text:'Target series…'});
  campaignButton.onclick=()=>state.campaign?.open();
  // "Replay from target list…" (session-recorder.mjs) below the replay of a session
  const replayMenu=menu('np1MenuReplay','Replay',[head('Sessions'),take('sessionReplay'),take('np1TargetsOpen'),head('Validation campaigns'),campaignButton],'Replay a session or run a target series');
  const session=el('div',{class:'np-group np-session',role:'group','aria-label':'Session'},take('sessionRecord'),take('sessionT'),take('sessionStatus'),replayMenu);  /* T next to Record */
  if(replayFile)session.append(replayFile);  // stays in the session group (test automation also looks for it there)
  const ring=$('ringStatus');if(ring)ring.hidden=true;  // the ring status is shown in the results table

  const brand=el('div',{class:'np-brand',title:'RayPick'},el('span',{class:'np-logo'}),el('strong',{text:'RayPick'}),el('span',{class:'np-ver',text:''}));
  // permanent warning if the automatic recovery copy cannot be saved (project too large). It is outside the bar
  // (fixed position): when it appears it must not change the bar height or the canvas size.
  const autosave=el('button',{type:'button',id:'np1Autosave',class:'np-warnbtn',hidden:''},el('strong',{text:'Autosave off'}),el('span',{text:' · Save project… '}));
  autosave.onclick=()=>$('save')?.click();document.body.append(autosave);
  // panel for the first loading of a new E57 cloud
  const job=el('div',{id:'np1CloudJob',class:'np-cloudjob',role:'status',hidden:''},
    el('strong',{text:'Point cloud loaded for the first time'}),
    el('p',{text:'Building the KD-tree index and the display structure. This is done once: later openings use the cache.'}),
    el('progress',{id:'np1CloudBar',max:'1',value:'0'}),
    el('div',{class:'np-cloudjob-row'},el('span',{id:'np1CloudStage',text:'Starting'}),el('span',{id:'np1CloudTime',class:'np-muted',text:'0 s'})),
    el('button',{type:'button',id:'np1CloudCancel',text:'Cancel'}));
  document.body.append(job);$('np1CloudCancel').onclick=()=>$('cancel')?.click();
  // Each method with options has its own ⚙ attached to the button, in the method colour; the ⚙ opens a small
  // panel with the options of that method only (openMethod). SuperSplat has no options.
  // Two left-aligned rows, groups with the same height and style; T with its unit.
  // Icon of the program (see APP_ICON_SVG).
  brand.querySelector('.np-logo')?.replaceWith(appIcon(18));
  if(tools){
    tools.classList.add('np-methods');
    const gears={nuovo:{id:'np1GearLrp',key:'lrp',name:LRP_NAME},Centres:{id:'centerOptions',key:'centres',name:'GC'},Complete:{id:'atSettings',key:'at',name:'AT'}};
    // with six methods row 1 does not fit in narrow windows (about 1020 CSS px): each button also has a short
    // label, used only when row 1 still wraps after all the final groups have moved to row 2 (fitRows)
    const SHORT_LABEL={};  // the buttons already have the abbreviations
    for(const b of [...tools.querySelectorAll('button[data-tool]')]){
      const pill=el('span',{class:'np-method'});pill.style.setProperty('--ink',b.style.getPropertyValue('--ink'));
      b.before(pill);pill.append(b);
      const long=b.textContent;b.replaceChildren(el('span',{class:'np-long',text:long}),el('span',{class:'np-short',text:SHORT_LABEL[b.dataset.tool]||long}));
      const g=gears[b.dataset.tool];if(!g)continue;
      const gear=$(g.id)||el('button',{type:'button',id:g.id});
      gear.className='np-gear';gear.hidden=false;gear.replaceChildren(gearIcon());
      gear.title=g.name+' settings';gear.setAttribute('aria-label',g.name+' settings');gear.setAttribute('aria-haspopup','dialog');gear.setAttribute('aria-expanded','false');
      gear.onclick=e=>{e.stopPropagation();state.options?.openMethod?.(g.key,gear);};
      gear.dataset.method=g.key;pill.append(gear);
    }
  }
  const tol=$('toolTolerance');
  const tolGroup=el('div',{class:'np-group np-tol',role:'group','aria-label':'Target metric threshold ε'});
  if(tol){tol.hidden=false;tolGroup.append(tol);if(!tol.querySelector('.np-unit'))tol.append(el('span',{class:'np-unit',text:'units',title:'Project units: the units of the scene file, never converted'}));
    tol.title='Target metric threshold ε: the distance from the reference within which you consider a measured point acceptable (in the units of the scene file). It is your choice, from the intended use of the survey; no picking method uses it to compute the point.';}
  const box=(...items)=>el('div',{class:'np-group',role:'group'},...items);
  // row 1 = data, methods, T, then Inspector, Export, View and at the end Record/Replay; row 2 =
  // only the tools that work on the scene (Draw, Select, Undo, Clear)
  const exportBox=box(exportMenu),viewBox=box(view),spacer1=el('span',{class:'np-spacer'}),spacer2=el('span',{class:'np-spacer'});
  const row1=el('div',{class:'np-row np-row1'},brand,box(scene),box(reference),box(refChip),badge,tools,tolGroup,inspect,exportBox,viewBox,spacer1,session);
  const row2=el('div',{class:'np-row np-row2'},box(draw),take('finishDrawing'),edit,take('cancel'),spacer2);
  // the emptied workbench groups go into a hidden container: they may hold elements still used by the code
  // (e.g. #ring, #ringStatus); the methods stay a group of their own
  const parking=el('div',{id:'np1Parking',hidden:''});
  for(const g of [...bar.querySelectorAll(':scope > .wbGroup')])if(g!==tools)parking.append(g);
  bar.prepend(row1,row2);bar.append(parking);
  bar.classList.add('np1');
  // The complete row 1 needs about 1620 CSS px and would wrap in a window of about 1440 px (three rows).
  // When row 1 is too narrow, its last groups (first Record/Replay, then View, Export, Inspector, T) move to the
  // right of row 2, in the same order; when there is space they all go back to row 1.
  // Two rows in wide and narrow windows; if two rows are not enough either, row 2 wraps.
  const tail=[tolGroup,inspect,exportBox,viewBox,session].filter(Boolean);
  // wrapped = a group that starts below the bottom of the first one (empty separators and centring do not count)
  const wraps=r=>{const kids=[...r.children].map(c=>c.getBoundingClientRect()).filter(b=>b.width>0&&b.height>0);
    return kids.length>1&&kids.some(b=>b.top>=kids[0].bottom-2);};
  function fitRows(){
    if(bar.classList.contains('np3'))return;  // a single bar (its own fit function)
    bar.classList.remove('np-compact-1','np-compact-2');
    for(const n of tail)if(n!==session)row1.insertBefore(n,spacer1);
    row1.append(session);
    let k=tail.length;
    while(k>0&&wraps(row1)){k--;spacer2.after(tail[k]);}
    bar.classList.toggle('np-rows-moved',k<tail.length);
    // if row 1 still wraps: short method labels; then a shorter E57 name and the logo without text
    if(!k&&wraps(row1)){bar.classList.add('np-compact-1');if(wraps(row1))bar.classList.add('np-compact-2');}
  }
  let fitQueued=false;
  // setTimeout and not requestAnimationFrame: outside the ResizeObserver loop, and active with the window in background
  const queueFit=()=>{if(fitQueued)return;fitQueued=true;setTimeout(()=>{fitQueued=false;fitRows();},30);};
  // when the window is resized the rows are arranged at once: the locked bar (workbench.mjs) measures its height
  // two frames later and must find the rows already arranged (otherwise it would take the height with row 1 wrapped)
  window.addEventListener('resize',()=>fitRows());
  // the width of the groups also changes without resizing the window (E57 name, recording state):
  // observe the two rows (height when they wrap) and the Record/Replay group; the fitting is idempotent
  {const ro=new ResizeObserver(queueFit);for(const n of [row1,row2,session])ro.observe(n);}
  queueFit();document.fonts?.ready?.then(queueFit);

  const updateRef=()=>{
    const r=state.reference,M=state.meshLoaded?.()?state.mesh:null;
    refChip.textContent=[r?(r.name||'E57'):null,M?M.name:null].filter(Boolean).join(' + ')||'No reference';
    refChip.dataset.tone=!r&&M?'ok':r?((state.referenceCompatible?.()??state.referenceVerified?.())?'ok':'warn'):'none';  // green only if COMPATIBLE
    refChip.title=r?`${r.name} · ${Number(r.count||0).toLocaleString('en-US')} points · ${String(r.validation?.status||'not verified').toLowerCase()}`:M?'':'Open an E57 or a mesh (OBJ) to check every pick';
    if(M)refChip.title+=(refChip.title?' · ':'')+'mesh '+M.name+' · '+M.faces.toLocaleString('en-US')+' faces';
  };
  window.addEventListener('np1-reference',()=>setTimeout(updateRef,50));setInterval(updateRef,1500);updateRef();
}

// reference mesh and choice of the reference; they are moved later to the Project menu
function meshControls(state){
  const open=el('button',{type:'button',id:'openMesh',class:'rp-mesh',text:'Open mesh OBJ…'});
  open.onclick=()=>state.runOperation(()=>state.meshView.choose());
  const remove=el('button',{type:'button',id:'removeMesh',class:'rp-mesh',title:'Remove the mesh from the project (the file is not touched)',text:'Remove mesh'});
  remove.onclick=()=>state.runOperation(()=>state.meshView.close());
  const color=el('input',{type:'checkbox',id:'rpMeshColor'});color.onchange=()=>state.meshView.set({color:color.checked});
  const colorRow=el('label',{class:'np-check rp-mesh',title:'Read the vertex colors or the textures of the mesh when it is opened. Off: the mesh is shown shaded in gray'},color,' Load mesh color');
  const mode=el('select',{id:'rpReferenceMode'},...REFERENCE_MODES.map(([v,t])=>new Option(t,v)));mode.onchange=()=>state.modeUi.set(mode.value);
  const modeRow=el('label',{class:'np-field rp-compare',title:'Reference that judges the points in the tables, statistics and exports. Every loaded reference is measured and saved at each click'},'Distances to',mode);
  const sync=()=>{remove.hidden=!state.meshLoaded?.();color.checked=!!state.meshView?.options.color;open.title=state.current?'Open a reference mesh (OBJ). Several tiles can be selected together: they become one mesh':'Open a Gaussian Splatting model first';};
  setInterval(sync,500);setTimeout(sync,0);
  return [open,colorRow,remove,modeRow];
}

// ---------------------------------------------------------------- side panel
function buildPanel(state){
  const dock=$('depthDock');if(!dock||dock.dataset.np1)return;dock.dataset.np1='1';
  const header=dock.querySelector('header');
  if(header){
    header.querySelector('strong').textContent='Measurement';
    const obs=$('observations');if(obs){obs.title='Select a measurement';header.querySelector('strong').after(obs);}
    const hide=$('collapseDepth');if(hide)hide.textContent='Hide';
  }
  const results=el('section',{id:'np1Results',class:'np-results','aria-label':'Results of the selected click'});
  const progress=$('methodProgress');(progress||header).after(results);
  const nums=$('precisionNumbers'),status=$('precisionStatus');
  if(nums)results.after(nums);if(status&&nums){status.classList.add('np-status');nums.after(status);}
  // optical profile (only with the GS probe) and reference check: collapsible sections
  const profile=el('details',{class:'np-section',id:'np1Profile'},el('summary',{text:'GS opacity profile along the ray'}));
  for(const id of ['graphActions','trackChoices','recordPlot','recordCursor','depthLegend']){const n=$(id);if(n)profile.append(n);}
  (status||nums||results).after(profile);
  // the old profile of the GS probe (J1…J8, axes without units) is replaced by the opacity chart above the
  // method lanes; its elements stay hidden for the code that uses them
  profile.hidden=true;
  // only the outcome of the check; offset, overlap and the other values stay in the project and in the session
  const ref=el('div',{class:'np-section rp-ref',id:'np1Ref',role:'status'},el('span',{id:'np1RefSummary',text:'Reference · none'}),el('div',{id:'np1RefBody',hidden:''}));
  profile.after(ref);
  const validation=$('referenceValidation');if(validation)$('np1RefBody').append(validation);
  const refLine=()=>{const r=state.reference,s=$('np1RefSummary');if(!s)return;if(!r&&state.meshLoaded?.()){s.textContent='Reference · mesh '+state.mesh.name;s.dataset.tone='ok';return;}if(!r){s.textContent='Reference · none';s.dataset.tone='none';return;}
    const v=r.validation||{},st=v.status||'UNVERIFIED';
    s.textContent=st==='COMPATIBLE'?'Reference ✓ compatible':st==='INCOMPATIBLE'?'Reference ✗ not compatible: '+(v.reason||'the point cloud and the scene do not overlap')+'. Distances are not shown.':v.check_ran===false?'Reference · check not run':'Reference · not verified'+(v.reason?': '+v.reason:'');
    s.dataset.tone=st==='COMPATIBLE'?'ok':st==='INCOMPATIBLE'?'bad':'warn';};
  window.addEventListener('np1-reference',()=>setTimeout(refLine,0));window.addEventListener('np1-tolerance',refLine);refLine();
  const ri=$('ri');if(ri){const h=ri.querySelector('header');if(h?.firstChild)h.firstChild.textContent='Records & exports ';}
  const summary=$('summaryRec');if(summary)summary.hidden=true;

  const view=new ResultsView(state,results);
  window.addEventListener('np1-tolerance',()=>{if(state.records)state.records.refresh();else view.render();});
  // records.mjs rewrites #summaryRec at each update: this is the signal to redraw the table
  if(summary)new MutationObserver(()=>view.render()).observe(summary,{childList:true,characterData:true,subtree:true});
  // only width changes cause a redraw (the height changes with the content and would create a loop)
  // the redraw waits for the next frame (inside the observer it would change the size of the large chart panel, also observed)
  // "ResizeObserver loop")
  let width=0;new ResizeObserver(([e])=>{const w=Math.round(e.contentRect.width);if(w!==width){width=w;requestAnimationFrame(()=>view.render());}}).observe(results);
  setInterval(()=>{const o=state.records?.current();if(o&&Object.values(o.results||{}).some(q=>q?.status==='PENDING'))view.render();},400);
  view.render();
  return view;
}

// ---------------------------------------------------------------- results table + ray chart
class ResultsView{
  constructor(state,host){this.state=state;this.host=host;this.range=null;this.for=null;this.drag=null;}
  digits(){return tDigits();}  // decimals of T + 1
  num(v){return Number.isFinite(v)?v.toFixed(this.digits()):'—';}
  rows(o){
    // results are judged with the current project T (a single T); the T recorded in the click stays in the record
    const T=projectT()??o.settings?.T,C=o.C,r=o.r,same=this.state.sameReference?.(o)&&this.state.useE57?.()!==false;
    const base=o.results?.['Nuovo picker'];
    const out=[];
    for(const m of METHODS){
      const q=o.results?.[m.key];if(!q||q.status==='NOT_RUN')continue;
      const row={m,q,status:q.status,failure:q.failure,error:q.error||q.reason||null,ms:q.durationMs};
      if(isVec(q.xyz)&&isVec(C)&&isVec(r)){const d=sub(q.xyz,C);row.depth=dot(d,r);row.lateral=Math.hypot(...sub(d,r.map(x=>x*row.depth)));}
      const ref=same?q.reference:null,D=this.state.distances?.(o,q)||{};
      if(Number.isFinite(D.e57))row.e57=D.e57;if(D.mesh){row.mesh=D.mesh.distance;row.meshSigned=D.mesh.along_ray;}row.main=Number.isFinite(row.e57)?row.e57:this.state.useE57?.()?undefined:row.mesh;
      if(isVec(ref?.reference)&&isVec(C)&&isVec(r)){const d=sub(ref.reference,C);row.refDepth=dot(d,r);}
      if(m.key==='Nuovo picker'){
        const dg=q.diagnostics||{};row.warning=!!dg.warning;row.warningText=dg.warning_text;row.choice=q.choice;row.layer=Number.isInteger(q.layerIndex)?q.layerIndex:null;
        if(isVec(dg.alternative_project_xyz)&&isVec(C)&&isVec(r))row.altDepth=dot(sub(dg.alternative_project_xyz,C),r);
        row.altRatio=dg.alternative_ratio;
      }
      row.offRay=Number.isFinite(row.lateral)&&Number.isFinite(T)&&row.lateral>T;
      out.push(row);
    }
    const nd=out.find(x=>x.m.key==='Nuovo picker')?.depth;
    for(const x of out)if(Number.isFinite(nd)&&Number.isFinite(x.depth)&&x.m.key!=='Nuovo picker')x.delta=x.depth-nd;
    return {rows:out,T,base};
  }
  tone(dist,T){return distanceClass(dist,T)?.key||'';}
  render(){
    const o=this.state.records?.current(),host=this.host;
    if(!o){host.replaceChildren(el('p',{class:'np-empty',text:'Ctrl + click to measure.'}));this.for=null;return;}
    if(this.for!==o.id){this.range=null;this.for=o.id;}
    this.state.lrp?.syncCurrent?.(o);
    // the LRP status line ("Measured P099.") is visible only if it refers to the selected measurement
    {const st=$('precisionStatus'),idm=st?.textContent.match(/\bP\d+\b/);if(st)st.hidden=!!idm&&idm[0]!==o.id;}  // the layer notice does not stay on a click different from the one shown
    const {rows,T}=this.rows(o);
    const st=this.state,onE57=st.useE57?.()!==false&&!!st.sameReference?.(o),onMesh=!!st.useMesh?.()&&!!st.sameMesh?.(o),M=onMesh?o.mesh:null;
    const recordedT=o.settings?.T,otherT=Number.isFinite(recordedT)&&Number.isFinite(T)&&Math.abs(recordedT-T)>1e-12;
    const top=el('div',{class:'np-results-head'},
      el('strong',{text:o.id}),el('span',{class:'np-muted',text:(o.name||'')}),
      otherT?el('span',{class:'np-chip warn',title:'Recorded with T = '+recordedT+'; judged with the project T',text:'T '+recordedT+' *'}):null,  // T is in the bar
      onMesh&&!M.hit?el('span',{class:'np-chip warn',title:M.error||'The clicked ray does not meet the mesh',text:'mesh: no point'}):null,
      onE57||onMesh?null:el('span',{class:'np-chip warn',title:'No reference in use: distances are not available',text:'no reference'}));
    // one card per method, closed at the start. Closed row: name, class, d (distance from the reference), d/T,
    // depth along the ray from the camera; open: status, Δ depth from the LRP, time, notices, and the button
    // that makes it the main result.
    const table=el('div',{class:'np2-cards'}),beyond=[];
    // one column per reference in use, in ε; no reference, no distance column
    const cols=[...(onE57?[{key:'e57',text:'E57',title:'Distance to the nearest point of the reference point cloud, in ε'}]:[]),
      ...(onMesh?[{key:'mesh',text:'mesh',title:'Distance to the point where the clicked ray meets the mesh, in ε: + behind the mesh, − in front of it'}]:[])];
    const grid=n=>{n.style.setProperty('--cols','minmax(0,1.2fr)'+' minmax(0,1fr)'.repeat(cols.length)+' minmax(0,1fr)');return n;};
    const cardsHead=grid(el('div',{class:'np2-cards-head'},el('span',{text:'Method'}),...cols.map(c=>el('span',{text:c.text,title:c.title})),el('span',{text:'depth',title:'distance of the point from the camera along the view, in project units'})));
    this.openCards??=new Set();
    const autoLayer=!!(o.acquisition&&(o.acquisition.autoLayer||o.acquisition.blind)&&this.state.session?.active);
    for(const x of rows){
      const cls=distanceClass(x.main,T),wait=['QUEUED','PENDING'].includes(x.status),failed=x.status!=='VALID'&&!wait;
      const card=el('details',{class:'np2-card'+(o.primary===x.m.key?' sel':'')});card.style.setProperty('--ink',x.m.color);
      if(this.openCards.has(x.m.key))card.open=true;
      card.addEventListener('toggle',()=>{if(card.open)this.openCards.add(x.m.key);else this.openCards.delete(x.m.key);});
      const value=key=>{const d=x[key],c=distanceClass(d,T),n=el('span',{class:'np2-cls',text:epsText(key==='mesh'&&Number.isFinite(d)?Math.sign(x.meshSigned||1)*d/T:d/T,key==='mesh'),title:c?c.label:null});n.style.setProperty('--cls',c?.color||'transparent');if(!c)n.classList.add('none');return n;};
      // a click without a point says why, never only «FAILED»
      const why=failed?displayText(x.error||''):null;
      const sum=grid(el('summary',{title:[x.m.tip||x.m.name,why].filter(Boolean).join('\n')},el('span',{class:'np2-name',text:x.m.short}),
        ...(wait||failed?[el('span',{class:'np2-v rp-why'+(x.failure==='program'?' program':''),text:x.status==='QUEUED'?'queued':wait?'…':failureText(x.q)})]:[...cols.map(c=>value(c.key)),el('span',{class:'np2-v',text:this.num(x.depth)})])));
      const body=el('div',{class:'np2-body'});
      const kv=(k,v)=>{if(v==null||v==='')return;body.append(el('span',{text:k}),el('span',{text:String(v)}));};
      if(failed){kv('result',failureText(x.q));kv('reason',why);}
      if(onE57&&Number.isFinite(x.e57))kv('distance to E57',this.num(x.e57));if(onMesh&&Number.isFinite(x.mesh)){kv('distance to mesh',this.num(x.mesh));kv('side',x.meshSigned<0?'in front of the mesh':'behind the mesh');}
      if(x.m.key!=='Nuovo picker')kv('depth − LRP',Number.isFinite(x.delta)?(x.delta>=0?'+':'')+this.num(x.delta):null);
      kv('time',Number.isFinite(x.ms)?Math.round(x.ms)+' ms':null);
      kv('off-ray',x.offRay?this.num(x.lateral):null);
      if(x.warning&&!autoLayer)kv('check','low support or 2nd surface');
      if(x.choice)kv('layer',x.layer>1?(x.layer===2?'3rd':(x.layer+1)+'th'):'2nd');
      if(cls?.key==='beyond')beyond.push(x);
      const main=el('button',{type:'button',class:'np2-main',text:o.primary===x.m.key?'Main result':'Make main',title:'Main result: the point labelled in the scene and used by the exports'});
      main.onclick=e=>{e.preventDefault();this.select(x.m.key);};body.append(main);
      card.append(sum,body);table.append(card);
    }
    if(!rows.length)table.append(el('p',{class:'np-muted',text:'No method active.'}));
    // beyond the red class (5 T) the message is clearly visible above the table, not only in the colour
    const warn=beyond.length?el('div',{class:'np-beyond',role:'alert',title:onE57?BEYOND_TEXT:BEYOND_TEXT.replace('reference point cloud','mesh')},el('strong',{text:'> 5 T · '}),
      el('span',{text:beyond.map(x=>x.m.short+' '+epsText(x.main/T)).join(', ')})):null;
    const chart=el('div',{class:'np-chart'});
    host.replaceChildren(...[top,warn,cardsHead,table,chart].filter(Boolean));
    renderRayView(this,o,rows,T,chart);
    this.state.precision?.fill?.(o);
  }
  select(key){
    const s=$('selectedMethod');if(!s||![...s.options].some(x=>x.value===key))return;
    s.value=key;s.dispatchEvent(new Event('change'));
  }
  // opacity chart and method lanes, same scale in mm
  cls(d,T){return distanceClass(d,T);}
}
