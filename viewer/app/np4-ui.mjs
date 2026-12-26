// Display only,
// as in the other interface modules: no method, computation, record or file key changes.
// - The boxes over the view at the top left (mode row, blind recording, closing of the session)
//   are in one column (#np4Stack) and never overlap; each one keeps its id, handlers and content.
// - Inspector icon (A of three; the other two are below).
// - "About" window (click on the logo): the only place in the interface with the version.
// - In the visible texts the target threshold is called ε ("target deviation"): the labels change in the
//   document (texts and titles), the file keys (T, T_choice, …) and the field values do not.
export const APP_NAME='RayPick',APP_VERSION='1.0',APP_BUILD='2026-12-26';
import {appIcon} from './np1-ui.mjs';
const $=id=>document.getElementById(id);
const SVG=p=>`<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
// three icons in the style of the other toolbar icons (24 x 24, stroke 1.9, round ends)
export const INSPECTOR_ICONS={
  // A: profile of the layers along the ray (three peaks of different height) with the inspection cursor
  A:SVG('<path d="M3 19h18"/><path d="M5 19c1.2 0 1.6-5 2.6-5s1.4 5 2.6 5"/><path d="M10.5 19c1.4 0 1.8-12 3.2-12s1.8 12 3.2 12"/><path d="M17 19c.9 0 1.2-3 2-3s1.1 3 2 3"/><path d="M13.7 3v3"/>'),
  // B: crosshair over three overlapping layers
  B:SVG('<path d="M4 17.5 12 21l8-3.5"/><path d="M4 13.5 12 17l8-3.5"/><circle cx="12" cy="7.5" r="4"/><path d="M12 2v2M12 11v2M6.5 7.5h1.5M16 7.5h1.5"/>'),
  // C: probe on the ray: tip, rod and two marks like a caliper
  C:SVG('<path d="M3 21 10 14"/><path d="m10 14 2.5-2.5 3 3L13 17z"/><path d="M15.5 8.5 19 5"/><path d="M14 4h6v6"/><path d="M8 18.5l-1.5-1.5M5.8 20.7l-1.5-1.5"/>')
};

// replacements in the visible texts. First the phrases, then the letter T alone as the symbol of the threshold (never
// inside words: AT, TIFF, «Tab», …), then the multiples written without a space (2.5T, 5T).
const PHRASES=[[/\b[Pp]roject tolerance T\b/g,m=>(m[0]==='P'?'T':'t')+'arget metric threshold ε'],[/\bproject tolerance\b/g,'target metric threshold'],
  [/\bProject tolerance\b/g,'Target metric threshold'],[/\btolerance T\b/g,'target metric threshold ε'],[/\bclass of T\b/g,'class of ε'],
  // other texts with "Tolerance" for the threshold
  [/\bTolerance T\b/g,'Target metric threshold ε'],[/\bdefault tolerance\b/g,'default target metric threshold'],[/\bvalid tolerance\b/g,'valid target metric threshold ε'],
  [/\(tolerance, /g,'(target metric threshold ε, '],[/^(\s*)Tolerance(\s*)$/,'$1Target metric threshold ε$2']];
const SYMBOL=/(^|[^A-Za-z0-9_<>\/\\.-])T(?=$|[^A-Za-z0-9_>(\\])/g,GLUED=/(\d)T\b/g;
function relabel(s){
  if(!s||s.indexOf('T')<0&&s.indexOf('tolerance')<0)return s;  // «Tolerance» contains T: skipped
  let o=s;for(const [a,b] of PHRASES)o=o.replace(a,b);
  return o.replace(GLUED,'$1ε').replace(SYMBOL,'$1ε');
}
const SKIP=new Set(['SCRIPT','STYLE','TEXTAREA','INPUT','CODE','PRE','KBD','OPTION_VALUE']);
function relabelAttrs(n){
  if(n?.nodeType!==1||SKIP.has(n.tagName)||n.closest('[data-np4-keep]'))return;
  for(const a of ['title','aria-label','placeholder']){const v=n.getAttribute(a);if(v){const t=relabel(v);if(t!==v)n.setAttribute(a,t);}}
}
function relabelTree(root){
  if(!root)return;
  if(root.nodeType===3){const p=root.parentElement;if(p&&!SKIP.has(p.tagName)&&!p.closest('[data-np4-keep]')){const t=relabel(root.nodeValue);if(t!==root.nodeValue)root.nodeValue=t;}return;}
  if(root.nodeType!==1||SKIP.has(root.tagName)||root.closest?.('[data-np4-keep]'))return;
  relabelAttrs(root);
  for(const c of root.childNodes)relabelTree(c);
}

// citation and addresses shown in About
const PREPRINT='https://doi.org/10.5281/zenodo.25659678',PROJECT_PAGE='https://geoluig.github.io/light-return-picker/';
const CITATION='Barazzetti, L. (2026). Reading the ray: the Light-Return Picker for single-click 3D point measurement on trained Gaussian Splatting models. Preprint. Zenodo. ';

export function installNp4Ui(state,{message}){
  if(document.body.classList.contains('np4'))return null;
  document.body.classList.add('np4');
  // ---------------------------------------------------------------- logo and About
  const brand=document.querySelector('.np-brand');
  if(brand){brand.title='About RayPick';const v=brand.querySelector('.np-ver');if(v){v.textContent='';v.hidden=true;}brand.style.cursor='pointer';
    const about=document.createElement('dialog');about.id='np4About';about.className='np4-about';
    about.innerHTML=`<form method="dialog"><header><span class="np-logo"></span><strong>${APP_NAME} ${APP_VERSION}</strong><button value="close" class="np-float-x" title="Close">×</button></header>
<p>Single-click measurement of 3D points on Gaussian Splatting models with the Light-Return Picker (LRP), next to other picking methods, checked against a reference point cloud (E57), a reference mesh (OBJ) or both.</p>
<dl class="rp-about">
<dt>Author</dt><dd>Luigi Barazzetti, Politecnico di Milano</dd>
<dt>License</dt><dd>MIT</dd>
<dt>Code</dt><dd><a href="https://github.com/GeoLuig/RayPick" target="_blank" rel="noreferrer">github.com/GeoLuig/RayPick</a></dd>
<dt>Citation</dt><dd><span id="rpCitation" class="rp-citation">${CITATION}<a href="${PREPRINT}" target="_blank" rel="noreferrer">${PREPRINT}</a></span> <button type="button" id="rpCopyCitation">Copy</button></dd>
<dt>Project page</dt><dd><a href="${PROJECT_PAGE}" target="_blank" rel="noreferrer">${PROJECT_PAGE}</a><br>with the Gaussian Splatting Picker Benchmark (GSPB)</dd></dl>
<h3>Based on</h3>
<p><a href="https://github.com/playcanvas/supersplat-viewer" target="_blank" rel="noreferrer">SuperSplat Viewer</a> 1.42.0 (commit 027e8fe) and the <a href="https://github.com/playcanvas/engine" target="_blank" rel="noreferrer">PlayCanvas engine</a> 2.23.3 (revision b7655d8), both by PlayCanvas, MIT license. SSV is the picker of the viewer; SSE is the measure tool of <a href="https://github.com/playcanvas/supersplat" target="_blank" rel="noreferrer">SuperSplat Editor</a> 3.10.1 (MIT), compiled from its source without changes.</p>
<h3>Third-party software</h3>
<table class="rp-libs"><tbody id="rpLibs"></tbody></table>
<pre id="rpLicense" hidden></pre>
<footer><span class="np-muted">Build ${APP_BUILD}</span><button value="close" class="np-primary">Close</button></footer></form>`;
    {const b=about.querySelector('#rpCopyCitation');b.onclick=async()=>{
      try{await navigator.clipboard.writeText(CITATION+PREPRINT);b.textContent='Copied';}
      catch{getSelection().selectAllChildren(about.querySelector('#rpCitation'));b.textContent='Press Ctrl+C';}  // clipboard not allowed: the text is selected
      setTimeout(()=>b.textContent='Copy',2000);};}
    about.querySelector('.np-logo')?.replaceWith(appIcon(20));
    // the texts are the files of the folder «licenses», served by the app
    const LIBS=[['SuperSplat Viewer 1.42.0, SuperSplat Editor 3.10.1','MIT','SuperSplat-MIT.txt'],['PlayCanvas 2.23.3','MIT','PlayCanvas-MIT.txt'],
      ['libE57Format (reads the E57 files)','Boost 1.0','libE57Format-BSL-1.0.txt'],['pye57 0.5.0 (compiled module only)','MIT','pye57-MIT.txt'],['CRC++ (inside libE57Format)','BSD','CRCpp-BSD.txt'],['pybind11 (inside pye57)','BSD','pybind11-BSD.txt'],['Xerces-C++ 3.2.5','Apache 2.0','Xerces-C-Apache-2.0.txt'],['nanoflann 2.0.1 (k-d tree of the point cloud)','BSD','nanoflann-BSD.txt'],
      ['Open3D 0.18.0 (ray and mesh)','MIT','Open3D-MIT.txt'],['@loaders.gl/obj 4.5.5 (reads the OBJ files)','MIT','loaders.gl-MIT.txt'],
      ['OpenCV 4.11.0','Apache 2.0','OpenCV-Apache-2.0.txt'],['OpenCvSharp','Apache 2.0','OpenCvSharp-Apache-2.0.txt'],
      ['NumPy 1.24.3','BSD','NumPy-BSD.txt'],['Python 3.11.9','PSF','Python-PSF.txt'],['Other notices of SuperSplat Viewer','','SuperSplat-Viewer-THIRD_PARTY_NOTICES.md']];
    const pre=about.querySelector('#rpLicense');
    about.querySelector('#rpLibs').append(...LIBS.map(([n,l,file])=>{const tr=document.createElement('tr'),a=document.createElement('td'),b=document.createElement('td'),c=document.createElement('td'),v=document.createElement('button');
      a.textContent=n;b.textContent=l;v.type='button';v.textContent='License text';v.onclick=async()=>{pre.hidden=false;pre.textContent='…';try{const r=await fetch('/licenses/'+file);if(!r.ok)throw Error('HTTP '+r.status);pre.textContent=file+'\n\n'+await r.text();}catch(e){pre.textContent=file+' (folder licenses of the app): '+e.message;}pre.scrollIntoView({block:'nearest'});};
      c.append(v);tr.append(a,b,c);return tr;}));
    document.body.append(about);
    brand.addEventListener('click',()=>{if(!about.open)about.showModal();});
  }
  // ---------------------------------------------------------------- column of the boxes at the top left
  const stack=document.createElement('div');stack.id='np4Stack';stack.className='np4-stack';document.body.append(stack);
  const ORDER=['np2ModeBadge','np1BlindBar','np1Closing','rpLayers'];
  // fixed order: mode row, blind recording, closing of the session. A node is moved only if it is not already
  // in its place: each move is a mutation that the observer below sees again (this avoids a loop).
  const gather=()=>{const want=ORDER.map(id=>$(id)).filter(Boolean);
    if(want.length===stack.children.length&&want.every((n,i)=>stack.children[i]===n))return;
    for(const n of want)stack.append(n);};
  gather();
  // one line for the two buttons kept from the SuperSplat Viewer
  for(const [c,t] of [['.sse-orbitCamera','Orbit mode (1)'],['.sse-flyCamera','Fly mode (2): W A S D and mouse']]){const b=document.querySelector(c);if(b){b.title=t;b.setAttribute('aria-label',t);}}
  // ---------------------------------------------------------------- labels with ε
  relabelTree(document.body);
  let busy=false;
  new MutationObserver(list=>{
    if(busy)return;busy=true;
    try{
      for(const r of list){
        if(r.type==='characterData')relabelTree(r.target);
        else if(r.type==='attributes')relabelAttrs(r.target);
        else{if(r.target===stack)continue;for(const n of r.addedNodes){relabelTree(n);if(n.nodeType===1&&ORDER.some(id=>n.id===id||n.querySelector?.('#'+id)))gather();}}
      }
    }finally{busy=false;}
  }).observe(document.body,{subtree:true,childList:true,characterData:true,attributes:true,attributeFilter:['title','aria-label','placeholder']});
  // ---------------------------------------------------------------- toolbar in a narrow window
  // Below 1100 px the toolbar uses smaller spaces and margins (narrow class in the style sheet), then it is fitted again
  // (short labels, items in the "…" menu). The height does not change: the toolbar stays at 51 px.
  const bar=$('toolbar');
  const narrow=()=>{const on=innerWidth<1100;if(bar&&bar.classList.contains('np4-narrow')!==on){bar.classList.toggle('np4-narrow',on);state.np3ui?.fit?.();}};
  addEventListener('resize',narrow);narrow();
  window.np4={version:APP_VERSION,icons:INSPECTOR_ICONS,relabel};
  return {stack,relabel};
}
