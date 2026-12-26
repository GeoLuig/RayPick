// Axis triad of the FILE at the bottom left of the scene.
// Display only: it reads the camera matrix and the model matrix, and writes nothing in the scene, the clicks or the
// records. X red, Y green, Z blue; the axis that points up (Up axis) is thicker and the label names it. A click on the
// triad opens the Scene menu at the Up axis field.
const COL={X:'#e5484d',Y:'#3fb950',Z:'#4c8dff'};
export function installAxes(state,{entity,camera}){
  const host=document.getElementById('viewer');if(!host)return null;
  const box=document.createElement('button');box.type='button';box.id='np2Axes';box.className='np2-axes';
  box.title='File axes (X red, Y green, Z blue). Click to change the up axis.';
  const cv=document.createElement('canvas');const lab=document.createElement('span');lab.className='np2-axes-up';
  box.append(cv,lab);box.hidden=true;host.append(box);  // no empty box before the first scene
  box.addEventListener('click',()=>{const d=(document.getElementById('np3MenuProject')||document.getElementById('np1MenuScene'));if(d){d.open=true;document.getElementById('upAxisSelect')?.focus();}});
  const S=84,dpr=()=>Math.max(1,window.devicePixelRatio||1);let last='',raf=0;
  function draw(){
    raf=requestAnimationFrame(draw);
    let V,M;try{V=camera()?.viewMatrix?.data;M=entity()?.getWorldTransform()?.data;}catch(e){return;}
    if(!V||!M)return;
    const up=state.upActual||state.sceneUp||'+Z';
    const key=Array.from(V.slice(0,11)).map(x=>x.toFixed(4)).join()+'|'+Array.from(M.slice(0,11)).map(x=>x.toFixed(4)).join()+'|'+up;
    if(key===last)return;last=key;box.hidden=false;
    const r=dpr();if(cv.width!==Math.round(S*r)){cv.width=Math.round(S*r);cv.height=Math.round(S*r);cv.style.width=S+'px';cv.style.height=S+'px';}
    const g=cv.getContext('2d');g.setTransform(r,0,0,r,0,0);g.clearRect(0,0,S,S);
    const ax=[];
    for(let i=0;i<3;i++){
      // column i of the model matrix (axis i of the file in the world), then in the view (rotation only)
      let w=[M[4*i],M[4*i+1],M[4*i+2]];const n=Math.hypot(...w)||1;w=w.map(x=>x/n);
      const vx=V[0]*w[0]+V[4]*w[1]+V[8]*w[2],vy=V[1]*w[0]+V[5]*w[1]+V[9]*w[2],vz=V[2]*w[0]+V[6]*w[1]+V[10]*w[2];
      ax.push({name:'XYZ'[i],vx,vy,vz});
    }
    ax.sort((a,b)=>a.vz-b.vz);// farthest first
    const c=S/2,L=S*0.34;
    for(const a of ax){
      const isUp=up.slice(-1)===a.name,x=c+a.vx*L,y=c-a.vy*L;
      g.strokeStyle=COL[a.name];g.fillStyle=COL[a.name];g.globalAlpha=a.vz<-0.2?0.55:1;
      g.lineWidth=isUp?3.2:1.8;g.beginPath();g.moveTo(c,c);g.lineTo(x,y);g.stroke();
      g.font=(isUp?'700 ':'600 ')+'11px system-ui,sans-serif';g.textAlign='center';g.textBaseline='middle';
      g.fillText(a.name,c+a.vx*(L+9),c-a.vy*(L+9));
    }
    g.globalAlpha=1;
    lab.textContent='Up '+up.replace('-','−')+' (file axes)';
  }
  draw();
  return {stop(){cancelAnimationFrame(raf);box.remove();},redraw(){last='';}};
}
