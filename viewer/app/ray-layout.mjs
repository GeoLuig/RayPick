export function installRayLayout(redraw){const panel=document.getElementById('opacityPanel'),scroll=document.getElementById('opScroll'),grip=document.getElementById('opResize');let drag;
 const width=n=>{panel.style.width=Math.max(280,Math.min(innerWidth-24,n))+'px';redraw();};
 document.getElementById('opNarrow').onclick=()=>width(panel.getBoundingClientRect().width-100);document.getElementById('opWiden').onclick=()=>width(panel.getBoundingClientRect().width+100);
 for(const [id,dx] of [['opScrollLeft',-220],['opScrollRight',220]])document.getElementById(id).onclick=()=>scroll.scrollBy({left:dx,behavior:'smooth'});
 grip.onpointerdown=e=>{if(e.button!==0)return;e.preventDefault();drag={x:e.clientX,width:panel.getBoundingClientRect().width,id:e.pointerId};grip.setPointerCapture(e.pointerId);};grip.onpointermove=e=>{if(drag)width(drag.width+drag.x-e.clientX);};grip.onpointerup=grip.onpointercancel=()=>drag=null;window.addEventListener('resize',()=>width(panel.getBoundingClientRect().width));
}
