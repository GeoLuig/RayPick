import {tipOfTool} from './method-names.mjs';
const $=id=>document.getElementById(id);
function button(id,label,parent){
    const b=document.createElement('button');b.type='button';b.id=id;b.textContent=label;parent.append(b);return b;
}
export function installWorkbench(m,{setMethods,setSelectMode,measureAt}){
    const toolbar=$('toolbar'),old=document.createElement('div');old.hidden=true;
    old.append(...toolbar.childNodes);toolbar.append(old);
    function group(title,ids=[]){
        const section=document.createElement('div');section.className='wbGroup';
        section.setAttribute('role','group');section.setAttribute('aria-label',title);
        ids.forEach(id=>section.append($(id)));toolbar.append(section);return section;
    }
    const data=group('Data',['open','reference','axis','removeReference']);

    const warning=old.querySelector('span[role=status]');if(warning)data.append(warning);
    $('open').textContent='Open GS';$('reference').textContent='Open E57';
    const inspectorArea=$('ri');inspectorArea.querySelector('header').firstChild.textContent='Measurements ';
    const project=group('Project',['save','restore','lodControls','cancel']);
    const tools=group('Measurement tools');tools.classList.add('wbTools');
    // distinct colors: Gaussian centers in aqua green (violet marks the distances beyond 5 T)
    // Median depth: baseline picker on the ray (np1-baselines.mjs),
    // with its own name and color and without ⚙ (it has no options); on by default
    // Max-contribution is not available: a saved project with that method on loses it when it is opened
    // SSV (SuperSplat Viewer picker) and SSE (SuperSplat
    // Editor 3.10.1, off by default) are next to each other; SSE has the orange of the Editor interface
    // (#ff6600), lightened to #ff7f24 to stay far from the red of the classes (minimum ΔE2000 21.6 from methods and classes)
    const swatches={nuovo:'#ff5c8a',Picker:'#ffbd28',SE:'#ff7f24',Centres:'#7dffd4',Complete:'#45cfff',MedianDepth:'#9aa6ff'};
    // the button uses the abbreviation LRP (same toolbar width); the full name is in the tooltip
    const names={nuovo:'LRP',Picker:'SSV',SE:'SSE',Centres:'GC',Complete:'AT',MedianDepth:'MED'};  // abbreviations; full name in tips
    const tips=Object.fromEntries(Object.keys(names).map(k=>[k,tipOfTool(k)]));  // see method-names.mjs
    for(const a of m.added||[]){names[a.key]=a.abbreviation;swatches[a.key]=a.color;tips[a.key]=a.name+': added method (picking_methods/'+a.file+')';}  // added methods
    const BASELINES=['MedianDepth'];
    let selected=new Set(['nuovo',...BASELINES]);
    function apply(restoring=false){
        if(m.selectMode)setSelectMode(false);
        if(m.ortho?.enabled)m.ortho.enable(false);
        const nuovo=selected.has('nuovo'),centres=selected.has('Centres');
        const plane=false,adaptive=false,r18=false;
        $('precisionMode').value='nuovo';
        $('compareSurface').checked=false;
        m.precision.enable(nuovo,false);
        if(centres!==m.centreInspector.enabled){
            if(centres)$('centreInspectorButton').onclick();else m.centreInspector.disable();
        }
        const methods=['Picker','Complete'].filter(k=>selected.has(k));
        m.gsActive=false;$('compareGS').checked=false;
        $('picker').setAttribute('aria-pressed',String(selected.size>0));
        if(m.viewer)m.viewer.metrology.global.metrologyMeasurement=selected.size>0;
        for(const b of tools.querySelectorAll('[data-tool]'))b.setAttribute('aria-pressed',String(selected.has(b.dataset.tool)));
        // SSE is not in `selected` (it is not one of the methods of the click: it is computed later, from the record); its button
        // only shows and changes m.editorSE.enabled, which the replay of a list also turns on and restores (session-recorder.mjs)
        $('pick-SE')?.setAttribute('aria-pressed',String(!!m.editorSE?.enabled));
        // T judges all the methods, so it is always visible (and the toolbar does not change height with the methods)
        // the ⚙ of each method always stays next to its button (options available also when the method
        // is off) and the toolbar does not change width when methods are turned on or off
        $('toolTolerance').hidden=false;$('atSettings').hidden=false;$('centerOptions').hidden=false;
        if(centres&&!restoring){graphVisibility(true);}  // the Gaussian centers panel is in the side panel
        if(restoring)m.methods=methods;else setMethods(methods);
    }
    for(const key of Object.keys(names)){
        const b=button('pick-'+key,names[key],tools);
        b.dataset.tool=key;b.style.setProperty('--ink',swatches[key]);b.title=tips[key];
        if(key==='SE'){b.onclick=()=>{if(m.busy||m.drawing||!m.editorSE)return;m.editorSE.enabled=!m.editorSE.enabled;};continue;}
        b.onclick=()=>{if(m.busy||m.drawing)return;if(selected.has(key))selected.delete(key);else selected.add(key);apply();};
    }
    const centerOptions=button('centerOptions','GS Centers options',tools);
    centerOptions.onclick=()=>{graphVisibility(true);const panel=$('centreInspectorPanel');if(panel){panel.hidden=false;panel.open=true;panel.querySelector('.np-gc-opts')?.scrollIntoView({block:'nearest'});}};
    for(const id of ['projectT','threshold','greenQ','yellowQ']){
        const input=$(id);input.type='text';input.inputMode='decimal';input.required=true;
        input.pattern='[0-9]*[.]?[0-9]+';input.size=7;
        input.addEventListener('input',()=>input.setCustomValidity(Number(input.value)>=0.0001?'':'Minimum 0.0001'));
    }
    const tol=document.createElement('label');tol.id='toolTolerance';tol.append('Tolerance ',$('projectT'));tools.append(tol);
    const compare=document.createElement('label');compare.hidden=true;compare.innerHTML='<input id="compareSurface" type="checkbox"> Compare Both';$('precisionSettings').append(compare);
    $('compareSurface').onchange=()=>{};
    $('showFrozen').closest('label').hidden=true;
    $('recordPrecision').parentElement.hidden=true;
    const at=button('atSettings','Options',tools);
    for(const id of ['fastLocal','adaptiveOrbit'])$('orbitDialog').querySelector('form').append($(id).closest('label'));
    at.onclick=()=>$('orbitDialog').showModal();
    const inspect=group('Inspector and Ring',['inspector','ring','generalOptions']);
    const ring=document.createElement('output');ring.id='ringStatus';ring.textContent='Ring · Select a measurement';inspect.append(ring);
    $('ring').hidden=true;$('ring').setAttribute('aria-pressed','true');$('ring').onclick=null;
    // there is no lens: code that asks for lensOn/pinLens gets "off"
    const lens={hide(){},pin(){},active:()=>false};
    const drawing=group('Drawing',['draw-Multipoint','draw-Polyline','draw-Curve','finishDrawing','drawingOptions']);
    const header=document.createElement('strong');header.textContent='Drawing';drawing.prepend(header);
    const progress=document.createElement('output');progress.id='methodProgress';progress.setAttribute('aria-live','polite');
    const results=group('Measurements',['points','csv','dxf','select','undoEdit','clear']);
    const recordsButton=button('recordsButton','Measurements',results);recordsButton.onclick=()=>{if(!graphOn)graphVisibility(true);$('ri').hidden=!$('ri').hidden;m.records.refresh();};
    const datalist=document.createElement('datalist');datalist.id='gsCounts';
    for(const k of [12,24,36,64,100,150,200])datalist.append(new Option(String(k),String(k)));
    document.body.append(datalist);
    for(const id of ['greenQ','yellowQ']){const l=document.createElement('label');l.append(id==='greenQ'?'Ring green limit':'Ring yellow limit',$(id));$('generalDialog').querySelector('form').append(l);}
    $('probeEnabled').closest('label').hidden=true;$('ringQ').closest('label').hidden=true;$('compareGS').closest('label').hidden=true;
    const limitsParagraph=$('ri').querySelector('p:has(+ select)');if(limitsParagraph)limitsParagraph.hidden=true;
    
    const graphs=document.createElement('aside');graphs.id='depthDock';
    graphs.innerHTML='<header><strong>Depth diagnostics</strong><button id="collapseDepth">Collapse</button></header><div id="graphActions"></div><div id="depthLegend"></div><div role="separator" aria-label="Resize diagnostics" id="dockHandle"></div>';
    document.body.append(graphs);
    graphs.querySelector('header').after(progress);
    // Keep the Inspector and graphs in the same scrollable rail, outside the navigation canvas.
    graphs.append(inspectorArea);
    const svg=$('recordPlot'),out=$('recordCursor');graphs.insertBefore(svg,$('depthLegend'));graphs.insertBefore(out,$('depthLegend'));
    $('graphActions').append($('focusRec'),$('compareRec'),$('fullRec'));
    const tracks=document.createElement('div');tracks.id='trackChoices';
    for(const [key,label] of [['alpha','A(D)'],['rise','ΔA(D)'],['rgb','RGB(D)']]){
        const check=document.createElement('input');check.type='checkbox';check.checked=true;
        const tag=document.createElement('label');tag.append(check,label);tracks.append(tag);
        check.onchange=()=>svg.classList.toggle('hide-'+key,!check.checked);
    }
    $('graphActions').after(tracks);graphs.append(inspectorArea);
    let graphOn=true;
    const db=button('diagnosticsButton','Diagnostics',results);
    function graphVisibility(show){graphOn=show;graphs.hidden=!show;db.setAttribute('aria-pressed',String(show));document.body.classList.toggle('withDepth',show);lens.hide();if(show)m.records.refresh();}
    db.onclick=()=>graphVisibility(!graphOn);$('collapseDepth').onclick=()=>graphVisibility(false);
    const handle=$('dockHandle');
    handle.onpointerdown=e=>{handle.setPointerCapture(e.pointerId);};
    handle.onpointermove=e=>{if(handle.hasPointerCapture(e.pointerId)){document.body.style.setProperty('--dock',Math.max(190,Math.min(innerWidth*.48,e.clientX))+'px');lens.hide();}};
    // The toolbar never changes the size of the scene between one click and the next. Until the first
    // click the scene follows the height of the toolbar; from the first click the measured height is kept, and it is measured
    // again only when the window changes. If the toolbar then grows (a button that appears, one more row), it overlaps the scene
    // instead of pushing it: the framebuffer stays the same.
    const winKey=()=>innerWidth+'x'+innerHeight+'@'+devicePixelRatio;let lockKey=null;
    const setTools=()=>{const keep=toolbar.style.minHeight;toolbar.style.minHeight='0px';const h=toolbar.offsetHeight;toolbar.style.minHeight=keep;document.body.style.setProperty('--toolsHeight',h+'px');};  // natural height, without the filling of the lock
    // the measurement is done in the next frame, outside the ResizeObserver: changing the style of the toolbar inside its
    // observer would give the message "ResizeObserver loop"
    let queued=false;const later=()=>{if(queued)return;queued=true;requestAnimationFrame(()=>{queued=false;setTools();});};
    // --toolsBottom always follows the real edge of the toolbar: the elements over the scene (Finish drawing, layer
    // signal, target series) stay visible also when the locked toolbar wraps over the scene
    let queuedBottom=false;const bottom=()=>{if(queuedBottom)return;queuedBottom=true;requestAnimationFrame(()=>{queuedBottom=false;document.body.style.setProperty('--toolsBottom',toolbar.offsetHeight+'px');});};
    const resize=new ResizeObserver(()=>{bottom();if(lockKey===null)later();else if(lockKey!==winKey()){lockKey=winKey();later();}});resize.observe(toolbar);
    addEventListener('resize',()=>{if(lockKey!==null)requestAnimationFrame(()=>requestAnimationFrame(()=>{lockKey=winKey();setTools();}));});
    m.lockToolbar=()=>{if(lockKey===null){setTools();lockKey=winKey();document.body.classList.add('np-tools-locked');}};
    graphVisibility(true);
    // a project (or the recovery copy) saved before the baseline pickers does not know them: they are turned on, so
    // every click of new recordings has them; if the user turns them off, the project remembers it (field baselines)
    return {selectedKeys:()=>Array.from(selected),pinLens:lens.pin,get lensOn(){return lens.active()},get graphsEnabled(){return graphOn},showGraphs(){},save:()=>({tools:[...selected],graphs:graphOn,baselines:1,spe:!!m.editorSE?.enabled}),restore:p=>{
        const w=p?.workbench;selected=new Set((w?.tools??[w?.tool||'nuovo']).filter(k=>names[k]));
        if(!selected.size)selected.add('nuovo');
        if(w?.baselines===undefined)for(const k of BASELINES)selected.add(k);
        selected.delete('SE');if(typeof w?.spe==='boolean'&&m.editorSE)m.editorSE.enabled=w.spe;  // SSE too is restored with the project
        $('ring').setAttribute('aria-pressed','true');$('ringQ').checked=true;apply(true);
        graphVisibility(p?.workbench?.graphs!==false);
    }};
}
