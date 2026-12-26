// Image of the view without the interface. Export ▾ → View image (PNG).
// Only the 3D canvas (scene and objects drawn in the scene), without toolbar, panels, 2D markers, axes or messages, at
// the framebuffer resolution. The copy is taken at the end of a frame (frameend), when the buffer is still full.
const $=id=>document.getElementById(id);
export function installExport(state,{message}){
  async function capture(){
    const v=state.viewer;if(!v)throw Error('Open a scene first.');
    const app=v.app,canvas=app.graphicsDevice.canvas;
    return await new Promise((res,rej)=>{
      const t=setTimeout(()=>rej(Error('No frame rendered')),3000);
      app.once('frameend',()=>{clearTimeout(t);try{canvas.toBlob(b=>b?res({blob:b,w:canvas.width,h:canvas.height}):rej(Error('Empty image')),'image/png');}catch(e){rej(e);}});
      app.renderNextFrame=true;
    });
  }
  // download:false for the tests (no file written): returns size and bytes
  async function exportView({download=true,dataUrl=false}={}){
    const {blob,w,h}=await capture();
    const name=((state.current?.name||'scene').replace(/\.[^.]+$/,'').replace(/[^\w.-]+/g,'_'))+'_view_'+new Date().toISOString().slice(0,19).replace(/[:T]/g,'-')+'.png';
    if(download){const url=URL.createObjectURL(blob),a=document.createElement('a');a.href=url;a.download=name;a.click();setTimeout(()=>URL.revokeObjectURL(url),30000);message('View image saved: '+name+' ('+w+'×'+h+')');}
    if(dataUrl)return {name,w,h,bytes:blob.size,dataUrl:await new Promise(r=>{const f=new FileReader();f.onload=()=>r(f.result);f.readAsDataURL(blob);})};
    return {name,w,h,bytes:blob.size};
  }
  const b=document.createElement('button');b.type='button';b.id='np2ExportView';b.textContent='View image (PNG)';
  b.title='The 3D view only, without toolbar, panels, labels or messages, at the resolution of the rendering';
  b.onclick=()=>exportView().catch(e=>message('View image: '+e.message));
  const body=$('np1MenuExport')?.querySelector('.np-menu-body');if(body)body.append(b);
  return {exportView,capture};
}
