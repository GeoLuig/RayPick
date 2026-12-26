// Target series integrated in the viewer.
// Loads a target file (JSON with id, C, r or target, z_laser, T for each target), moves the camera
// to the pose of each target and clicks at the center with the active methods (automatic mode), or leaves the click to
// the user (operator mode, for manual campaigns). It records the session; every click has the extra field "campaign"
// (file, target, index, total, mode, T of the file). The other keys of the records do not change.
import {projectT} from './np1-ui.mjs';
const $=id=>document.getElementById(id);
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

export function installCampaign(state,{message,measureAt}){
  let targets=[],file='',running=false,stop=false,skip=false,index=-1,done=0,failed=0,started=0;
  const opt={mode:'auto',record:true,settle:1500,program:false};  // program: series started by a script (program folder)
  const panel=document.createElement('section');panel.id='np1Campaign';panel.className='np-campaign';panel.hidden=true;
  panel.innerHTML=`<header><strong>Target series</strong><button type="button" id="np1CampClose" title="Close the panel (a running series stops)">×</button></header>
<p class="np-muted" id="np1CampFile">No file loaded.</p>
<div class="np-camp-row"><button type="button" id="np1CampLoad">Load targets…</button><input type="file" id="np1CampInput" accept=".json,application/json" hidden></div>
<label class="np-field">Mode <select id="np1CampMode"><option value="auto">Automatic: the camera goes to each target and clicks the centre</option><option value="operator">Operator: the camera goes to each target, you click</option></select></label>
<label class="np-check"><input type="checkbox" id="np1CampRecord" checked> Record the session</label>
<p class="np-camp-t" id="np1CampT" hidden></p>
<div class="np-camp-row"><button type="button" id="np1CampStart" class="np-primary">Start</button><button type="button" id="np1CampSkip" disabled>Skip target</button><button type="button" id="np1CampStop" disabled>Stop</button></div>
<progress id="np1CampBar" max="1" value="0"></progress>
<p id="np1CampState" class="np-camp-state">Load a target file.</p>`;
  document.body.append(panel);
  const cross=document.createElement('div');cross.id='np1CampCross';cross.hidden=true;cross.title='Target: click the feature under the cross';document.body.append(cross);

  const say=t=>{$('np1CampState').textContent=t;};
  function sync(){
    $('np1CampStart').disabled=running||!targets.length;$('np1CampSkip').disabled=!running;$('np1CampStop').disabled=!running;
    $('np1CampLoad').disabled=running;$('np1CampMode').disabled=running;$('np1CampRecord').disabled=running;
    $('np1CampBar').max=Math.max(1,targets.length);$('np1CampBar').value=done;
  }
  function parse(text,name){
    const data=JSON.parse(text);const list=Array.isArray(data)?data:data.targets||data.mire;
    if(!Array.isArray(list)||!list.length)throw Error('No targets in the file.');
    const vec=v=>Array.isArray(v)&&v.length===3&&v.every(Number.isFinite);
    const out=list.map((q,i)=>{
      const C=q.C,r=q.r,t=q.target||q.t;
      if(!vec(C)||!(vec(t)||vec(r)))throw Error('Target '+(q.id||i+1)+': C and target (or r) required.');
      const target=vec(t)?t:C.map((c,k)=>c+r[k]*(Number(q.z_laser)||1));
      return {id:String(q.id??('T'+(i+1))),C,target,T:Number.isFinite(q.T)?q.T:null};
    });
    targets=out;file=name;done=0;failed=0;index=-1;
    const Ts=[...new Set(out.map(q=>q.T).filter(v=>v!=null))];
    $('np1CampFile').textContent=`${name} · ${out.length} targets`;
    const tBox=$('np1CampT'),pT=projectT();
    if(Ts.length===1&&pT&&Math.abs(Ts[0]-pT)>1e-12){
      tBox.hidden=false;tBox.replaceChildren(`The targets use T = ${Ts[0]}; the project T is ${pT}. `);
      const b=document.createElement('button');b.type='button';b.textContent="Use the targets' T";
      b.onclick=()=>{const i=$('projectT');i.value=String(Ts[0]);i.dispatchEvent(new Event('input'));i.dispatchEvent(new Event('change'));tBox.hidden=true;};tBox.append(b);
    }else tBox.hidden=true;
    say('Ready: '+out.length+' targets. Open the matching scene and its E57, choose the methods, then Start.');sync();
  }
  // pose of the target: camera at the center C, looking at the target point
  function pose(q){
    const v=state.viewer,m=v.metrology.viewer.cameraManager;
    const E=state.toWorld(q.C),W=state.toWorld(q.target),f=W.map((x,i)=>x-E[i]),d=Math.hypot(...f);for(let i=0;i<3;i++)f[i]/=d;
    m.camera.position.set(...E);m.camera.angles.set(Math.asin(f[1])*180/Math.PI,Math.atan2(-f[0],-f[2])*180/Math.PI,0);m.camera.distance=d;m.snap();v.app.renderNextFrame=true;
  }
  async function settle(){const t=performance.now()+30000;await sleep(250);while((state.busy||!(state.session?.idle??true))&&performance.now()<t)await sleep(100);}
  function showCross(on){
    cross.hidden=!on;if(!on)return;
    const r=state.viewer.app.graphicsDevice.canvas.getBoundingClientRect();Object.assign(cross.style,{left:(r.left+r.width/2-14)+'px',top:(r.top+r.height/2-14)+'px'});
  }
  async function run(){
    if(running||!targets.length)return;
    if(!state.viewer?.state.loaded){say('Open the scene first.');return;}
    running=true;stop=false;done=0;failed=0;started=performance.now();sync();
    state.atQueue?.hold(true);  // the AutoTriangulate queue does not move the camera during the series
    let opened=false,why='';
    try{
      while(state.busy)await sleep(100);
      if(opt.record&&!state.session?.active){
        // started by the user: same window as Record (folder, name, proposed note); by a script: program folder
        if(!(await state.session.start(`Target series ${file} (${opt.mode}, ${targets.length} targets)`,{ask:!opt.program,program:opt.program}))){stop=true;throw Error('recording cancelled, the series did not start');}
        opened=true;await sleep(800);}
      pose(targets[0]);await sleep(opt.settle);  // the first pose after loading is applied twice
      for(index=0;index<targets.length&&!stop;index++){
        const q=targets[index];skip=false;
        state.campaignTag={file,target:q.id,index:index+1,total:targets.length,mode:opt.mode,T:q.T};
        pose(q);await sleep(opt.settle);
        say(`${index+1}/${targets.length} · ${q.id}`+(opt.mode==='operator'?' · click the feature under the cross (or Skip)':''));
        const before=state.records.save().records.length;
        if(opt.mode==='auto'){
          const r=state.viewer.app.graphicsDevice.canvas.getBoundingClientRect();
          try{await measureAt(r.width/2,r.height/2);}catch(e){/* the outcome stays in the record */}
          await settle();
        }else{
          showCross(true);
          // waits for a recorded click on this target, or Skip / Stop
          while(!stop&&!skip){
            const recs=state.records.save().records;
            const mine=recs.slice(before).find(o=>o.campaign?.index===index+1&&o.finished);
            if(mine)break;
            await sleep(150);
          }
          showCross(false);await settle();
        }
        if(skip){say(`${index+1}/${targets.length} · ${q.id} skipped`);}
        else done++;
        const last=state.records.current();if(last?.campaign?.index===index+1&&Object.values(last.results||{}).some(p=>p?.status==='FAILED'))failed++;
        $('np1CampBar').value=index+1;
      }
    }catch(e){why=e.message;say('Stopped: '+e.message);}
    finally{
      state.campaignTag=null;showCross(false);
      if(opened)await state.session.stop();
      running=false;sync();state.atQueue?.hold(false);
      const s=Math.round((performance.now()-started)/1000);
      say((stop?'Stopped':'Finished')+`: ${done} of ${targets.length} targets clicked`+(failed?`, ${failed} with a failed method`:'')+` · ${s} s`+(opened?' · session saved':'')+(why?' · '+why:''));
      message('Target series '+(stop?'stopped':'finished')+': '+done+'/'+targets.length);
    }
  }
  $('np1CampLoad').onclick=()=>$('np1CampInput').click();
  $('np1CampInput').onchange=async e=>{const f=e.target.files?.[0];e.target.value='';if(!f)return;try{parse(await f.text(),f.name);}catch(err){say('Cannot read the file: '+err.message);}};
  $('np1CampMode').onchange=e=>{opt.mode=e.target.value;};
  $('np1CampRecord').onchange=e=>{opt.record=e.target.checked;};
  $('np1CampStart').onclick=()=>{void run();};
  $('np1CampSkip').onclick=()=>{skip=true;};
  $('np1CampStop').onclick=()=>{stop=true;skip=true;};
  $('np1CampClose').onclick=()=>{if(running){stop=true;skip=true;}panel.hidden=true;};
  return {open(){panel.hidden=false;sync();},load:(text,name)=>parse(text,name),run,get running(){return running;},stopNow(){stop=true;skip=true;},set(v){Object.assign(opt,v);$('np1CampMode').value=opt.mode;$('np1CampRecord').checked=opt.record;}};
}
