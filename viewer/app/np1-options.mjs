// Options.
// Every entry has a short explanation and the default value. The logic is not duplicated: every entry acts on the original
// control (same id, same handler, same saving in the project and in the session) by setting its value and
// firing the input/change events, as the user would do. If the original control does not exist yet (for example the
// Gaussian centers panel has not been built), the entry uses the registry of the project options
// (saveOptions/restoreOptions).
// The options of a method are only in the small panel of its ⚙, next to the button of the method in the toolbar
// (openMethod). The Options window holds the general settings (T, Inspector, digits, labels, drawing, cloud) and a
// summary that points to the ⚙ of the methods: no option is in two places.
import {saveOptions,restoreOptions,METHODS} from './np1-ui.mjs';
import {tipOfTool} from './method-names.mjs';
const $=id=>document.getElementById(id);
const tipName=k=>(tipOfTool(k)||'').split('. ')[0]+'.';
const q=sel=>()=>document.querySelector(sel);
const gc=k=>q(`#centreInspectorPanel [data-k="${k}"]`);
const INK=Object.fromEntries(METHODS.map(m=>[m.key,m.color]));

// kind: select | check | number | range. def: default (undefined = the one written in the HTML of the control).
// opt: path in the registry of the options, used when there is no original control. choices: texts shown (the recorded values stay
// those of the control). method: section of a method (its ⚙), not of the Options window. group: heading before the option;
// warn: the options of the group change the measured point. note: free text under a section.
const WARN='Changing these changes the measured point; the article uses the defaults.';
const SURFACES={id:'np1LrpMode',opt:['lrp','layers','mode'],kind:'select',label:'Alternative surfaces along the ray',help:'Shows the other surfaces met by the clicked ray, in the scene and in the panel; Tab switches from one to the next. Always off in a blind session.',def:'off',
  choices:[['off','Off (first surface only)'],['light','Show and switch with Tab']]};
const START=[['nuovo','LRP',true],['Picker','SSV',true],['SE','SSE',false],['Centres','GC',true],['Complete','AT',false],['MedianDepth','MED',true]];
const SECTIONS=[
  {title:'Display',text:'What is drawn over the scene. These choices are remembered at the next start.',fields:[
    {id:'np1Labels',kind:'select',label:'3D labels',help:'Click number and method next to the points.',def:'selected'},
    {opt:['view','ray'],kind:'check',label:'Show ray',help:'Selected measurement: clicked ray, camera of the click and points of all methods along the ray. Hidden while recording.',def:true},
    {opt:['view','coordinates'],kind:'check',label:'Show 3D coordinates',help:'X / Y / Z of every method for the selected measurement, with a Copy button.',def:false},
    SURFACES]},
  {title:'Reference point cloud (E57)',text:'How the reference point cloud is drawn with the Gaussian splat; the distances do not depend on it.',fields:[
    {id:'np1CloudShow',opt:['cloud','show'],kind:'check',label:'Show reference point cloud',help:'Same as the point cloud button of the layer bar.',def:false},
    {id:'np1CloudCompare',opt:['cloud','compare'],kind:'select',label:'Compare',help:'Swipe: a divider between the Gaussian splat and the point cloud.',def:'none'},
    {id:'np1CloudColor',opt:['cloud','color'],kind:'select',label:'Color',help:'RGB or intensity, when present in the E57.',def:'rgb'},
    {id:'np1CloudSize',opt:['cloud','size'],kind:'range',label:'Point size (px)',help:'Size of the points on the screen.',def:2,min:1,max:8,step:1},
    {id:'np1CloudDetail',opt:['cloud','detail'],kind:'select',label:'Detail',help:'Adaptive: tiles near the camera load up to full density. Overview: a uniform sample only.',def:'adaptive'}]},
  {title:'Reference mesh (OBJ)',text:'The mesh is shown shaded in gray, unless its color is loaded here.',fields:[
    {id:'rpMeshColor',opt:['mesh','color'],kind:'check',label:'Load mesh color',help:'Reads the vertex colors or the textures (MTL) of the mesh; the layer bar then switches between shaded and colors.',def:false}]},
  {title:'Measurement',text:'The up axis of the scene is in the Project menu.',fields:[
    {id:'projectT',kind:'number',label:'Target metric threshold ε',help:'Distance from the reference within which you consider a measured point acceptable, in the units of the scene file. It only grades the results; no method uses it to compute the point.',def:null,step:'any',min:0.0001},
    {opt:['click','dragPx'],kind:'number',label:'Mouse movement that still counts as a click (px)',help:'If the mouse moves less than this between press and release, the point is measured at the pixel where you pressed. Beyond it, the press drags the view.',def:4,min:1,max:20,step:1}]},
  {title:'Methods',text:'Methods that are on when RayPick starts, with a new project and with a new scene. The buttons of the toolbar switch them at any time.',summary:true,
    fields:START.map(([k,t,d])=>({opt:['startup',k],kind:'check',label:t+' on at startup',help:k==='SE'?'SuperSplat Editor measure tool.':tipName(k),def:d}))},
  {title:'Advanced',text:'Rarely needed.',fields:[
    {id:'rpQuality',opt:['quality','level'],kind:'select',label:'Rendering quality (SuperSplat Viewer)',help:'Number of Gaussians and resolution of the picture. It can change the points of SSV, SSE and AT; the article uses Max. Back to Max at every start.',def:'max',
      choices:[['performance','Performance'],['default','Default'],['high','High'],['max','Max']]}],
    extra:()=>{const b=document.createElement('button');b.type='button';b.id='np3ReviewLayers';b.textContent='Review LRP surfaces…';b.title='Judge, click by click, the surfaces found by the LRP in a recorded session';
      b.onclick=()=>{$('np1Options')?.close();$('np1ReviewOpen')?.click();};return [b];}},
  {method:'lrp',key:'Nuovo picker',title:'LRP',text:'When the ray meets more than one surface, the LRP can show the others and let you switch with Tab.',fields:[
    SURFACES,
    {id:'np1LrpWhen',opt:['lrp','layers','when'],kind:'select',label:'Offer them',help:'The warning appears when the support is below 0.3 or when a second surface has at least half the evidence of the first.',def:'warning',
      choices:[['warning','Only when the ambiguity warning appears'],['any','Always']]}]},
  {method:'centres',key:'Centres',title:'GC',text:'Takes the center of the Gaussian whose marker is nearest to the click.',fields:[
    {group:'What to show',ctl:gc('points'),opt:['gsCenters','points'],kind:'check',label:'Centers around the chosen one',help:'Small dots, fading with the distance from the chosen center.',def:false},
    {ctl:gc('count'),opt:['gsCenters','count'],kind:'number',label:'How many centers',help:'Nearest centers drawn, listed and used for the Gaussian shape; the measured point does not depend on it.',def:30,min:1,max:200,step:1},
    {ctl:gc('ellipsoid'),opt:['gsCenters','ellipsoid'],kind:'check',label:'Gaussian shape',help:'Ellipsoid fitted to these centers: how they are scattered around the click, not the accuracy of the point.',def:false},
    {ctl:gc('axes'),opt:['gsCenters','axes'],kind:'check',label:'Axes of the shape',help:'Solid: longest. Dashed: middle. Dotted: shortest.',def:false},
    {ctl:gc('transparency'),opt:['gsCenters','transparency'],invert:100,kind:'range',label:'Opacity of the shape (%)',help:'The centers are drawn on top and stay visible.',def:18,min:0,max:60,step:2},
    {ctl:gc('size'),opt:['gsCenters','size'],kind:'number',label:'Size of the centers (px)',help:'Dots of the centers around the chosen one.',def:3,min:1,max:20,step:1},
    {ctl:gc('selectedSize'),opt:['gsCenters','selectedSize'],kind:'number',label:'Ring of the chosen center (px)',help:'Size of the ring on the screen only.',def:7,min:1,max:30,step:1},
    {ctl:gc('hover'),opt:['gsCenters','hover'],kind:'check',label:'Preview under the mouse',help:'Shows the center under the pointer before the click; nothing is measured.',def:false},
    {group:'How the point is computed',warn:true,ctl:gc('tolerance'),opt:['gsCenters','tolerance'],kind:'number',label:'Picking tolerance (px)',help:'Search radius around the clicked pixel; without a center inside it there is no point.',def:15,min:1,max:60,step:1},
    {group:'Advanced',advanced:true,ctl:gc('mode'),opt:['gsCenters','mode'],kind:'select',label:'Click',help:'Preview only: the click shows the center without recording it.',def:'Measure',choices:[['Measure','Measure'],['Preview','Preview only']]},
    {advanced:true,ctl:gc('reference'),opt:['gsCenters','reference'],kind:'check',label:'Distance to the point cloud',help:'Computes the distance of the chosen center to the reference point cloud.',def:true},
    {advanced:true,ctl:gc('rate'),opt:['gsCenters','rate'],kind:'number',label:'Preview updates per second',help:'Only with the preview under the mouse.',def:30,min:5,max:60,step:1},
    {advanced:true,ctl:gc('move'),opt:['gsCenters','move'],kind:'number',label:'Mouse movement before a new preview (px)',help:'Only with the preview under the mouse.',def:1,min:0,max:10,step:1}]},
  {method:'at',key:'AT',title:'AT',text:'Renders a few nearby views and triangulates the clicked point; slow (about 1 to 3 s per click).',fields:[
    {group:'How the point is computed',warn:true,id:'atSolution',kind:'select',label:'Solution',help:'On the clicked ray: the point stays on the ray and only its depth is computed. Free 3D point: the point can leave the ray.'},
    {id:'atOrbitMax',kind:'select',label:'Maximum orbit (degrees)',help:'Largest rotation of the nearby views around the point.'},
    {id:'atTranslationMax',kind:'select',label:'Maximum translation (px)',help:'Largest sideways shift of the nearby views, in pixels of the image.'},
    {id:'branches',kind:'select',label:'Directions',help:'Directions in which the view turns around the point.'},
    {group:'Advanced',advanced:true,id:'fastLocal',kind:'check',label:'Fast local views',help:'Renders only a window around the point: faster, PLY scenes only. Not used in the article.'}]}
];

const pathGet=(o,p)=>p.reduce((a,k)=>a?.[k],o);
function control(f){return f.ctl?f.ctl():$(f.id);}
function htmlDefault(c){
  if(!c)return undefined;
  if(c.tagName==='SELECT'){const o=[...c.options].find(o=>o.defaultSelected)??c.options[0];return o?.value;}
  if(c.type==='checkbox')return c.defaultChecked;
  return c.defaultValue===''?undefined:c.defaultValue;
}
function read(f){
  const c=control(f);
  if(c){if(f.kind==='toggle')return c.getAttribute('aria-pressed')==='true';if(c.type==='checkbox')return c.checked;return c.value;}
  if(f.opt){const v=pathGet(saveOptions(),f.opt);return f.invert!=null&&Number.isFinite(v)?f.invert-v:v;}
  return undefined;
}
function write(f,v){
  const c=control(f);
  if(c){
    if(f.kind==='toggle'){if((c.getAttribute('aria-pressed')==='true')!==!!v)c.click();return;}
    if(c.type==='checkbox'){if(c.checked===!!v)return;c.checked=!!v;}
    else{if(String(c.value)===String(v))return;c.value=String(v);}
    c.dispatchEvent(new Event('input',{bubbles:true}));c.dispatchEvent(new Event('change',{bubbles:true}));
    return;
  }
  if(f.opt){
    const all=saveOptions(),cur=structuredClone(all[f.opt[0]]??{});let o=cur;
    for(const k of f.opt.slice(1,-1))o=o[k]??={};
    o[f.opt.at(-1)]=f.invert!=null?f.invert-Number(v):(f.kind==='number'||f.kind==='range')?Number(v):v;
    restoreOptions({[f.opt[0]]:cur});
  }
}
const defaultOf=f=>f.def!==undefined?f.def:htmlDefault(control(f));
const same=(a,b)=>a==null||b==null?a==b:String(a)===String(b);
const changedIn=s=>s.fields.filter(f=>{const d=defaultOf(f);return f.id!=='projectT'&&d!=null&&(control(f)||f.opt)&&!same(read(f),d);}).length;
const count=n=>n+' option'+(n===1?'':'s')+' changed from the default';
function choiceText(f,v){
  const ch=f.choices?.find(x=>x[0]===String(v));if(ch)return ch[1];
  const o=control(f)?[...control(f).options].find(o=>o.value===String(v)):null;
  return (o?.textContent??String(v)).replace(/\s*\(default\)\s*$/,'');
}
function valueText(f,v){
  if(f.kind==='check'||f.kind==='toggle')return v?'on':'off';
  if(f.kind==='select')return choiceText(f,v);
  return v==null?'set per project':String(v);
}

// Rows of a section: name and explanation, control, default. compact: the default goes below the control
// (narrow panel of the ⚙). Every row writes to the original control and then calls after().
function buildRows(s,grid,rows,{compact=false,after}={}){
  const top=grid;let adv=null;
  for(const f of s.fields){
    if(f.group){
      if(f.advanced){adv=document.createElement('details');adv.className='rp-opt-adv';const sm=document.createElement('summary');sm.textContent=f.group;grid=document.createElement('div');grid.className=top.className;adv.append(sm,grid);top.append(adv);}
      else{grid=top;const g=document.createElement('h4');g.className='rp-opt-group';g.textContent=f.group;top.append(g);
        if(f.warn){const w=document.createElement('p');w.className='rp-opt-warn';w.textContent=WARN;top.append(w);}}
    }
    const c=control(f);if(!c&&!f.opt&&f.kind!=='toggle')continue;  // control not available in this version
    const name=document.createElement('div');name.className='np-opt-name';
    const t=document.createElement('label');t.textContent=f.label;name.append(t);
    if(f.help){const hh=document.createElement('div');hh.className='np-opt-help';hh.textContent=f.help;name.append(hh);}
    let input;
    if(f.kind==='select'){
      input=document.createElement('select');
      const items=c?[...c.options].map(o=>[o.value,choiceText(f,o.value)]):(f.choices||[]);
      for(const [v,txt] of items)input.add(new Option(txt,v));
    }else{
      input=document.createElement('input');
      input.type=f.kind==='check'||f.kind==='toggle'?'checkbox':f.kind==='range'?'range':'number';
      for(const k of ['min','max','step'])if(f[k]!=null)input[k]=String(f[k]);
    }
    input.id=(compact?'np1Pop-':'np1Opt-')+(f.id||f.opt.join('-'));t.htmlFor=input.id;
    const out=document.createElement('span');out.className='np-opt-val';
    const def=document.createElement('span');def.className='np-opt-def';
    const cell=document.createElement('div');cell.className='np-opt-ctl';cell.append(input);if(f.kind==='range')cell.append(out);
    const ev=f.kind==='range'?'input':'change';
    input.addEventListener(ev,()=>{
      const v=input.type==='checkbox'?input.checked:input.value;
      if(f.kind==='number'&&!(input.validity.valid&&input.value!==''))return;
      write(f,v);after?.();
    });
    if(compact){const box=document.createElement('div');box.className='np-opt-cellbox';box.append(cell,def);grid.append(name,box);}
    else grid.append(name,cell,def);
    rows.push({f,input,out,def,row:name});
  }
}
function refreshRows(rows){
  for(const r of rows){
    const v=read(r.f),d=defaultOf(r.f);
    if(r.input.type==='checkbox')r.input.checked=!!v;else if(v!=null&&document.activeElement!==r.input)r.input.value=String(v);
    if(r.f.kind==='range')r.out.textContent=String(r.input.value);
    r.def.textContent=r.f.id==='projectT'?'set for each scene':'default: '+valueText(r.f,d);
    const changed=r.f.id!=='projectT'&&d!=null&&!same(v,d);
    r.row.classList.toggle('np-opt-changed',changed);r.def.classList.toggle('np-opt-changed',changed);
    r.def.title=changed?'Changed from the default':'';
  }
  return rows.filter(r=>r.row.classList.contains('np-opt-changed')).length;
}

export function installOptions(state,{message}={}){
  // ---------------------------------------------------------------- View → Options… (general settings)
  const dialog=document.createElement('dialog');dialog.id='np1Options';dialog.className='np-options';
  dialog.innerHTML=`<form method="dialog"><header><strong>Options</strong><button value="close" title="Close">Close</button></header>
<div class="np-opt-body" id="np1OptBody"></div>
<footer><span class="np-muted" id="np1OptNote"></span><button type="button" id="np1OptDefaults" title="Every option back to its default, the settings of the methods included; ε is not changed">Restore defaults</button></footer></form>`;
  document.body.append(dialog);
  const body=dialog.querySelector('#np1OptBody'),rows=[];let summary=null;
  function build(){
    body.replaceChildren();rows.length=0;
    for(const s of SECTIONS.filter(s=>!s.method)){
      const sec=document.createElement('section');sec.className='np-opt-sec';
      const h=document.createElement('h3');h.textContent=s.title;
      const reset=document.createElement('button');reset.type='button';reset.className='np-opt-reset';reset.textContent='Defaults';reset.title='Options of this section back to their defaults';if(s.fields.every(f=>f.id==='projectT'))reset.hidden=true;
      reset.onclick=()=>{for(const f of s.fields){const d=defaultOf(f);if(d!=null&&f.id!=='projectT')write(f,d);}refresh();note(s.title+': defaults restored.');};
      h.append(reset);
      const p=document.createElement('p');p.className='np-muted np-opt-text';p.textContent=s.text;
      const grid=document.createElement('div');grid.className='np-opt-grid';
      buildRows(s,grid,rows,{after:refresh});
      if(s.extra)grid.append(...s.extra());  // entries that are not options
      sec.append(h,p,grid);
      if(s.summary){summary=document.createElement('div');summary.className='np-opt-methods';sec.append(summary);}
      body.append(sec);
    }
  }
  function refreshSummary(){
    if(!summary)return;summary.replaceChildren();
    for(const s of SECTIONS.filter(s=>s.method)){
      const n=changedIn(s),row=document.createElement('div');row.className='np-opt-mrow';row.style.setProperty('--ink',INK[s.key]||'#9aa4ad');
      const dot=document.createElement('span');dot.className='np-dot';
      const name=document.createElement('strong');name.textContent=s.title+' settings';
      const st=document.createElement('span');st.className='np-muted'+(n?' np-opt-changed':'');st.textContent=n?count(n):'all at their default';
      const b=document.createElement('button');b.type='button';b.textContent='Open';b.title='Close this window and open the '+s.title+' settings (the ⚙ next to its button)';
      b.onclick=()=>{dialog.close();openMethod(s.method,$(GEAR[s.method]));};
      row.append(dot,name,st,b);summary.append(row);
    }
  }
  function refresh(){
    const n=refreshRows(rows)+SECTIONS.filter(s=>s.method).reduce((a,s)=>a+changedIn(s),0);
    refreshSummary();
    dialog.querySelector('#np1OptNote').textContent=n?count(n):'All options at their default';
  }
  let noteTimer;function note(t){message?.(t);clearTimeout(noteTimer);}
  dialog.querySelector('#np1OptDefaults').onclick=()=>{
    for(const s of SECTIONS)for(const f of s.fields){const d=defaultOf(f);if(d!=null&&f.id!=='projectT'&&(control(f)||f.opt))write(f,d);}
    refresh();refreshPop();note('Options: defaults restored, settings of the methods included (ε unchanged).');
  };
  function open(){closePop();build();refresh();if(!dialog.open)dialog.showModal();}

  // ---------------------------------------------------------------- small panel of the ⚙ of a method
  const GEAR={lrp:'np1GearLrp',centres:'centerOptions',at:'atSettings'};
  const pop=document.createElement('div');pop.id='np1MethodPop';pop.className='np-pop';pop.setAttribute('role','dialog');pop.hidden=true;
  document.body.append(pop);
  let popRows=[],popFor=null,popAnchor=null;
  function closePop(){
    if(pop.hidden)return;pop.hidden=true;popRows=[];
    popAnchor?.setAttribute('aria-expanded','false');popAnchor?.closest('.np-method')?.classList.remove('np-open');popFor=null;popAnchor=null;
  }
  function refreshPop(){if(!pop.hidden){const n=refreshRows(popRows);pop.querySelector('.np-pop-note').textContent=n?count(n):'all at their default';}}
  function place(){
    if(pop.hidden||!popAnchor)return;
    const a=(popAnchor.closest('.np-method')||popAnchor).getBoundingClientRect(),w=pop.offsetWidth;
    pop.style.left=Math.max(8,Math.min(innerWidth-w-8,a.left))+'px';
    const top=a.bottom+8;pop.style.top=top+'px';pop.style.maxHeight=Math.max(160,innerHeight-top-12)+'px';
  }
  function openMethod(key,anchor){
    const s=SECTIONS.find(s=>s.method===key);if(!s)return;
    if(popFor===key){closePop();return;}  // second click on the ⚙: close
    closePop();
    if(key==='centres'&&!$('centreInspectorPanel'))state.workbench?.showGraphs?.();
    pop.replaceChildren();pop.style.setProperty('--ink',INK[s.key]||'#9aa4ad');
    const head=document.createElement('header');
    const dot=document.createElement('span');dot.className='np-dot';
    const t=document.createElement('strong');t.textContent=s.title+' settings';
    const reset=document.createElement('button');reset.type='button';reset.textContent='Defaults';reset.title='Settings of this method back to their defaults';
    reset.onclick=()=>{for(const f of s.fields){const d=defaultOf(f);if(d!=null&&(control(f)||f.opt))write(f,d);}refreshPop();note(s.title+': defaults restored.');};
    const close=document.createElement('button');close.type='button';close.className='np-pop-x';close.textContent='×';close.title='Close';close.onclick=()=>closePop();
    head.append(dot,t,reset,close);
    const p=document.createElement('p');p.className='np-muted np-opt-text';p.textContent=s.text;
    const grid=document.createElement('div');grid.className='np-opt-grid np-pop-grid';
    popRows=[];buildRows(s,grid,popRows,{compact:true,after:refreshPop});
    const foot=document.createElement('footer');foot.className='np-pop-foot';
    const n=document.createElement('span');n.className='np-muted np-pop-note';
    const more=document.createElement('span');more.className='np-muted';more.textContent='';
    foot.append(n,more);
    pop.append(head,p,grid,foot);pop.hidden=false;popFor=key;popAnchor=anchor||$(GEAR[key]);
    popAnchor?.setAttribute('aria-expanded','true');popAnchor?.closest('.np-method')?.classList.add('np-open');
    refreshPop();place();
  }
  document.addEventListener('pointerdown',e=>{if(!pop.hidden&&!pop.contains(e.target)&&!e.target.closest?.('.np-gear'))closePop();},true);
  document.addEventListener('keydown',e=>{if(e.key==='Escape'&&!pop.hidden){closePop();e.stopPropagation();}},true);
  addEventListener('resize',place);

  // opened by the gear of the toolbar (np3-ui.mjs)
  const b=document.createElement('button');b.type='button';b.id='np1OptionsOpen';b.textContent='Options…';b.title='Options';b.onclick=()=>open();
  ($('np1MenuView')?.querySelector('.np-menu-body')||document.body).append(b);
  {const general=$('generalOptions');if(general)general.hidden=true;}
  return {open,openMethod,closeMethod:closePop,refresh,sections:SECTIONS,read,defaults:()=>Object.fromEntries(SECTIONS.flatMap(s=>s.fields).map(f=>[f.id||f.opt?.join('.'),defaultOf(f)]))};
}
