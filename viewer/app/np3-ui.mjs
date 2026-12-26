// Single toolbar and ordered menus.
// Only presentation, like np2-ui.mjs: no method, record or id changes. The removed elements
// get the class np2-removed (they stay in the DOM for the code and the tests); the moved ones keep ids and handlers.
// Toolbar: on the left, brand and Project menu (scene and reference) with the reference name and the dot; in the center,
// the methods with their ⚙; then T, Inspector, Record and Sessions; on the right, icons only, Undo, Clear, View and «?».
// In a narrow window the toolbar does not wrap: first short method labels, then the less used entries in the «…» menu.
import {tipOf} from './method-names.mjs';
import {gearIcon} from './np1-ui.mjs';
const $=id=>document.getElementById(id);
function el(tag,attrs={},...kids){
  const n=document.createElement(tag);
  for(const [k,v] of Object.entries(attrs)){if(v==null)continue;if(k==='class')n.className=v;else if(k==='text')n.textContent=v;else if(k==='html')n.innerHTML=v;else n.setAttribute(k,v);}
  n.append(...kids.filter(Boolean));return n;
}
const SVG=p=>`<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const ICON={
  undo:SVG('<path d="M9 14 4 9l5-5"/><path d="M4 9h10.5a5.5 5.5 0 0 1 0 11H11"/>'),
  clear:SVG('<path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/>'),
  view:SVG('<path d="M2 12s3.5-7 10-7 10 7 10 7-3.5 7-10 7S2 12 2 12z"/><circle cx="12" cy="12" r="3"/>'),
  inspect:SVG('<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>'),
  exp:SVG('<path d="M12 3v12"/><path d="m7 10 5 5 5-5"/><path d="M4 20h16"/>'),
  gear:SVG('<circle cx="12" cy="12" r="3"/><path d="M12 2.5v3M12 18.5v3M2.5 12h3M18.5 12h3M5.3 5.3l2.1 2.1M16.6 16.6l2.1 2.1M5.3 18.7l2.1-2.1M16.6 7.4l2.1-2.1"/>'),
  more:SVG('<circle cx="5" cy="12" r="1.4" fill="currentColor"/><circle cx="12" cy="12" r="1.4" fill="currentColor"/><circle cx="19" cy="12" r="1.4" fill="currentColor"/>')
};

export function installNp3Ui(state,{message}){
  const bar=$('toolbar'),row1=bar?.querySelector('.np-row1'),row2=bar?.querySelector('.np-row2'),parking=$('np1Parking');
  if(!bar||!row1||bar.classList.contains('np3'))return null;
  bar.classList.add('np3');  // np1-ui.mjs fitRows: with this toolbar it does not rearrange the two rows
  const removed=[];
  const remove=(n,why)=>{if(!n||n.classList.contains('np2-removed'))return;n.classList.add('np2-removed');removed.push({what:(n.textContent||n.id||'').replace(/\s+/g,' ').trim().slice(0,60),id:n.id||null,why});};
  const park=n=>{if(n&&parking)parking.append(n);};
  const head=text=>el('div',{class:'np-menu-head',text});
  function menu(id,label,items,title,{icon=null}={}){
    const d=el('details',{class:'np-menu',id});
    const s=el('summary',{title,'aria-label':icon?title:null});
    if(icon){s.classList.add('np3-icon');s.innerHTML=icon;}else s.append(el('span',{class:'np-menu-label',text:label}));
    d.append(s);const body=el('div',{class:'np-menu-body'});items.filter(Boolean).forEach(x=>body.append(x));d.append(body);
    body.addEventListener('click',e=>{if(e.target.closest('button'))d.open=false;});
    return d;
  }
  const relabel=(id,text,title)=>{const b=$(id);if(!b)return null;b.textContent=text;if(title!=null)b.title=title;return b;};
  const group=(cls,...kids)=>el('div',{class:'np-group '+cls,role:'group'},...kids);

  // ---------------------------------------------------------------- on the left: brand and Project
  const brand=bar.querySelector('.np-brand');
  const sceneBody=$('np1MenuScene')?.querySelector('.np-menu-body'),refBody=$('np1MenuReference')?.querySelector('.np-menu-body');
  // Project, Scene, Reference, in the order of the work
  const move=(...ids)=>ids.map(id=>$(id)).filter(Boolean),upField=$('upAxisSelect')?.closest('label');
  relabel('newProject','New project','Start from scratch: no scene, no reference, default options. The project you leave stays available in Resume last project.');
  relabel('restore','Open project…','Open a saved project (.ssmet)');relabel('save','Save project…','Save scene, references, ε, options and measured points to a file');
  relabel('open','Open Gaussian PLY…','Open a Gaussian Splatting scene');
  const known=new Set(['newProject','restore','resumeProject','save','open']);
  const sceneRest=[...(sceneBody?.children||[])].filter(n=>!n.classList.contains('np-menu-head')&&!known.has(n.id));
  const refRest=[...(refBody?.children||[])].filter(n=>!n.classList.contains('np-menu-head')&&!n.classList.contains('rp-mesh')&&!n.classList.contains('rp-compare'));
  const items=[head('Project'),...move('newProject','restore','resumeProject','save'),head('Scene'),...move('open'),...sceneRest,
    head('Reference point cloud (E57)'),...refRest,head('Reference mesh (OBJ)'),...(refBody?.querySelectorAll('.rp-mesh')||[]),
    head('Comparison'),...(refBody?.querySelectorAll('.rp-compare')||[])];  // RayPick 1.0
  const project=menu('np3MenuProject','Project',items,'Project files, scene and references');
  for(const id of ['np1MenuScene','np1MenuReference']){const d=$(id);if(d){park(d.closest('.np-group')||d);remove(d,'merged into Project');}}
  const refChip=$('np1RefChip'),badge=$('referenceBadge');
  const projectGroup=group('np3-project',project,refChip,badge);

  // ---------------------------------------------------------------- in the center: methods and ⚙
  const tools=bar.querySelector('.wbTools');
  const lrpGear=$('np1GearLrp');if(lrpGear){lrpGear.classList.remove('np2-removed');lrpGear.hidden=false;}

  // ---------------------------------------------------------------- T, Inspector, Record and Sessions
  const tolGroup=bar.querySelector('.np-tol');
  const insp=$('inspector');
  if(insp)park(insp);  // the button stays in the document, hidden, for the code that reads it
  const inspectGroup=null;
  const oldInspect=bar.querySelector('.np-group[aria-label="Inspect"]');if(oldInspect&&!oldInspect.children.length)park(oldInspect);
  // Sessions: Open session (Review results, with the statistics inside), Replay session, Run target list (list of targets and
  // target series). Review LRP layers is in Options → Experimental; Session statistics and Target series can still be
  // reached from Open session and from Run target list.
  const explain=(b,text)=>{if(!b)return null;const t=b.textContent;b.replaceChildren(el('span',{text:t}),el('small',{text}));b.classList.add('rp-two');b.title=text;return b;};
  const openS=explain(relabel('np2ResultsOpen','Open session…'),'Shows a saved session: points, distances, statistics');
  const replayS=explain(relabel('sessionReplay','Replay session…'),'Puts back the cameras of a session and repeats its clicks');
  const runS=explain(relabel('np1TargetsOpen','Run target list…'),'Automatic clicks from a list of targets (JSON)');
  const sessions=menu('np3MenuSessions','Sessions',[openS,head('Testing'),replayS,runS],'Open a saved session; replay a session or run a target list (testing)');
  for(const id of ['np1StatsOpen','np1CampaignOpen','np1ReviewOpen']){const b=$(id);if(b){b.classList.add('np3-moved');park(b);}}
  const oldReplay=$('np1MenuReplay');if(oldReplay){park(oldReplay);remove(oldReplay,'replaced by Sessions');}
  const sessionGroup=bar.querySelector('.np-session');
  if(sessionGroup)sessionGroup.append(sessions);
  const rec=$('sessionRecord');if(rec){rec.classList.add('np3-record');rec.title='Starts a recorded measurement session, saved to file click by click. Blind acquisition, in the next window, hides the results while you measure.';}
  for(const [tool,key] of [['nuovo','Nuovo picker'],['Picker','S'],['SE','SE'],['Centres','Centres'],['Complete','AT'],['MedianDepth','MedianDepth']]){const b=bar.querySelector('button[data-tool="'+tool+'"]');if(b)b.title=tipOf(key);}

  // ---------------------------------------------------------------- on the right, only icons: Undo, Clear, View, ?
  const undo=$('undoEdit'),clear=$('clear');
  if(undo){undo.innerHTML=ICON.undo;undo.setAttribute('aria-label','Undo');undo.title='Nothing to undo';undo.hidden=false;}
  if(clear){clear.innerHTML=ICON.clear;clear.setAttribute('aria-label','Clear');clear.title='Clear all measured points (asks first; the scene and the references stay)';}
  const editGroup=group('np3-icons',undo,clear);
  // eye = what is drawn on the scene; Export (with its name) next to Record and Sessions; gear = Options
  const labels=$('np1Labels'),image=$('np2ExportView'),records=$('recordsButton'),options=$('np1OptionsOpen');
  const tick=(id,key,text,title)=>{const c=el('input',{type:'checkbox',id});c.checked=!!state.view3d?.opt[key];c.onchange=()=>state.view3d?.set(key,c.checked);const l=el('label',{class:'np-check',title},c);l.append(' '+text);return l;};
  const view=menu('np3MenuView','View',[head('3D labels'),labels,tick('rpShowRay','ray','Show ray','Clicked ray and camera of the selected measurement'),tick('rpShowCoords','coordinates','Show 3D coordinates','X / Y / Z of every method for the selected measurement')],'3D labels',{icon:ICON.view});
  if(image){image.textContent='View image (PNG)…';image.title='Saves the 3D view as a picture, without the buttons';}
  if(records){records.textContent='Records & exports…';records.title='Measured points (CSV), full session, records of the clicks';}
  const exportMenu=menu('rpMenuExport','Export',[records,image],'Export points, image and records');
  {const s=exportMenu.querySelector('summary');s.classList.add('rp-icontext');s.insertAdjacentHTML('afterbegin',ICON.exp);}
  if(options){const g=gearIcon();g.setAttribute('width','18');g.setAttribute('height','18');options.replaceChildren(g);options.title='Options';options.setAttribute('aria-label','Options');}
  if(sessionGroup)sessionGroup.append(exportMenu);
  const oldView=$('np1MenuView');if(oldView){park(oldView);remove(oldView,'View with icon');}
  const diag=$('diagnosticsButton');if(diag){park(diag);remove(diag,'Side panel item removed; arrow on the panel edge');}
  const oldExport=$('np1MenuExport');if(oldExport){park(oldExport.closest('.np-group')||oldExport);remove(oldExport,'Export menu removed (View image in View)');}
  {const b=$('points');if(b){park(b);remove(b,'Export point list removed');}}  // csv: in the Export panel (raypick-export.mjs)
  const viewGroup=group('np3-icons',view,options);
  const help=$('np2HelpButton');const helpGroup=help?group('np3-icons',help):null;
  // no drawing functions (Points menu, Finish drawing); Select is not needed with Ctrl + click
  for(const id of ['np1MenuDraw','finishDrawing','select']){const n=$(id);if(n){park(n.closest('.np-group')&&n.id==='np1MenuDraw'?n.closest('.np-group'):n);remove(n,id==='select'?'Select not needed with Ctrl + click':'no drawing functions');}}
  const cancel=$('cancel');

  // ---------------------------------------------------------------- «…» and the single row
  const more=menu('np3MenuMore','…',[],'More',{icon:ICON.more});more.classList.add('np3-more');more.hidden=true;
  const moreGroup=group('np3-icons np3-moregroup',more);
  const spacer=el('span',{class:'np-spacer'});
  const order=[brand,projectGroup,tools,tolGroup,inspectGroup,sessionGroup,spacer,cancel,editGroup,viewGroup,helpGroup,moreGroup].filter(Boolean);
  for(const n of [...row1.children])if(!order.includes(n))park(n);
  row1.replaceChildren(...order);
  if(row2){for(const n of [...row2.children])park(n);row2.hidden=true;row2.classList.add('np2-removed');}
  // the less used entries move into «…» in this order; each one returns to its place when there is space
  const movable=[helpGroup,editGroup,viewGroup,sessions,exportMenu,projectGroup].filter(Boolean);
  const home=new Map(movable.map(n=>{const m=document.createComment('np3');n.before(m);return [n,m];}));
  const overflow=()=>row1.scrollWidth>row1.clientWidth+1;
  function fit(){
    bar.classList.remove('np-compact-1','np-compact-2','np3-compact-3');
    for(const n of movable)home.get(n).after(n);
    more.hidden=true;more.open=false;moreGroup.hidden=true;
    if(!overflow())return;
    bar.classList.add('np-compact-1');if(!overflow())return;
    bar.classList.add('np-compact-2');if(!overflow())return;
    bar.classList.add('np3-compact-3');if(!overflow())return;  // T without «units», brand without text
    moreGroup.hidden=false;more.hidden=false;
    const body=more.querySelector('.np-menu-body');
    for(const n of movable){if(!overflow())break;body.append(n);}
  }
  // only when the width or a text really changes; the reference name is rewritten every second with the same
  // text, and each time the «…» menu was closed under the mouse
  const state3=()=>[row1.clientWidth,$('sessionStatus')?.textContent,$('sessionStatus')?.hidden,refChip?.textContent,document.fonts?.status].join('|');
  let queued=false,done3='';const queue=()=>{if(queued||state3()===done3)return;queued=true;setTimeout(()=>{queued=false;done3=state3();fit();},30);};
  addEventListener('resize',()=>{done3=state3();fit();});
  new ResizeObserver(queue).observe(row1);
  // texts that change width without a change of the window: recording status, reference name
  for(const n of [$('sessionStatus'),refChip].filter(Boolean))new MutationObserver(queue).observe(n,{childList:true,characterData:true,subtree:true});
  document.fonts?.ready?.then(queue);queue();

  // ---------------------------------------------------------------- arrow on the edge of the side panel
  const dock=$('depthDock');
  if(dock){
    const arrow=el('button',{type:'button',id:'np3DockArrow',class:'np3-dock-arrow'});
    const sync=()=>{const open=!dock.hidden;arrow.textContent=open?'‹':'›';arrow.title=open?'Hide the side panel':'Show the side panel';arrow.setAttribute('aria-label',arrow.title);arrow.classList.toggle('np3-closed',!open);};
    arrow.onclick=()=>{$('diagnosticsButton')?.click();sync();};
    document.body.append(arrow);sync();
    new MutationObserver(sync).observe(dock,{attributes:true,attributeFilter:['hidden']});
    const hide=$('collapseDepth');if(hide)remove(hide,'the arrow on the edge closes the panel');
  }

  // ---------------------------------------------------------------- statistics inside Open session
  const res=$('np2Results');
  if(res&&!$('np3ResStats')){
    const b=el('button',{type:'button',id:'np3ResStats',class:'np3-res-stats',title:'Statistics of this session',text:'Statistics'});
    b.onclick=()=>{
      // the folder of the open session: the statistics are computed at once (same calculation as Session statistics),
      // in the statistics window, brought in front of the session panel
      const f=($('np2ResFolder')?.value||'').trim(),sf=$('np1StatsFolder');if(sf)sf.value=f;
      state.stats?.show(null,{pick:false});const sp=$('np1Stats');if(sp)sp.style.zIndex='400';
      void state.stats?.compute(f);
    };
    res.querySelector('header')?.insertBefore(b,res.querySelector('header .np-float-x'));
  }
  window.np3Removed=removed;
  return {removed,fit};
}
