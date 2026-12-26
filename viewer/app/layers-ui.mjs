// Layer bar: Show Gaussian, Show point cloud, Show mesh (independent; grey when the data are not in the
// project) and, only when the colour of the mesh has been loaded, shaded / colours.
const SVG=p=>`<svg viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${p}</svg>`;
const ICON={
  gs:SVG('<ellipse cx="9" cy="10" rx="6.2" ry="3.6" transform="rotate(-28 9 10)" fill="currentColor" fill-opacity=".28"/><ellipse cx="15.5" cy="14.5" rx="5.6" ry="3" transform="rotate(24 15.5 14.5)" fill="currentColor" fill-opacity=".28"/><ellipse cx="8.5" cy="17.5" rx="3.4" ry="1.9"/>'),
  cloud:SVG([[5,7],[10,5],[15,6.5],[19,10],[7,11.5],[12,10.5],[16,13.5],[4.5,16],[9.5,16],[13.5,18],[19,17.5]].map(([x,y])=>`<circle cx="${x}" cy="${y}" r="1.25" fill="currentColor" stroke="none"/>`).join('')),
  mesh:SVG('<path d="M3 17 8 6l8-2 5 9-7 7z"/><path d="m8 6 6 14M8 6l13 7M16 4l-2 16M3 17l18-4"/>'),
  shaded:SVG('<circle cx="12" cy="12" r="8"/><path d="M12 4a8 8 0 0 1 0 16z" fill="currentColor" fill-opacity=".45"/>'),
  color:SVG('<circle cx="12" cy="12" r="8"/><circle cx="12" cy="8" r="1.7" fill="#ff6b6b" stroke="none"/><circle cx="8.4" cy="14" r="1.7" fill="#ffd166" stroke="none"/><circle cx="15.6" cy="14" r="1.7" fill="#4dabf7" stroke="none"/>')
};
export function installLayersUi(state,{run}){
  const bar=document.createElement('div');bar.id='rpLayers';bar.setAttribute('role','toolbar');bar.setAttribute('aria-label','Layers');bar.setAttribute('aria-orientation','vertical');
  const add=(id,icon,click)=>{const b=document.createElement('button');b.type='button';b.id=id;b.innerHTML=icon;b.onclick=click;bar.append(b);return b;};
  const M=()=>state.meshView,C=()=>state.cloud;
  const gs=add('rpShowGaussian',ICON.gs,()=>{M().set({gs:!M().options.gs});if(!M().options.gs&&C()?.options.compare==='swipe')C().set({compare:'none'});});
  const cloud=add('rpShowCloud',ICON.cloud,()=>{C().set({show:!C().options.show});sync();});
  const mesh=add('rpShowMesh',ICON.mesh,()=>M().set({show:!M().options.show}));
  const mode=add('rpMeshMode',ICON.shaded,()=>M().set({mode:M().options.mode==='color'?'shaded':'color'}));mode.className='rp-mode';
  document.body.append(bar);
  let last='';
  function sync(){
    const has={gs:!!state.viewer?.state.loaded,cloud:!!state.referenceLoaded?.(),mesh:!!state.meshLoaded?.()},on={gs:!!M()?.options.gs,cloud:!!C()?.options.show,mesh:!!M()?.options.show};
    const shown=has.mesh&&!!M()?.gpu,loading=!!M()?.loading,busy=!!state.busy,key=JSON.stringify([has,on,shown,loading,busy,M()?.options.mode,M()?.hasColor(),M()?.notes]);
    if(key===last)return;last=key;
    const set=(b,name,k,enabled,none,extra='')=>{b.disabled=!enabled||busy;b.setAttribute('aria-pressed',String(enabled&&on[k]));b.title=enabled?name+(on[k]?' · on':' · off')+extra:none;b.setAttribute('aria-label',name);};
    set(gs,'Show Gaussian','gs',has.gs,'Show Gaussian: no Gaussian Splatting scene in the project',on.gs?'':' (clicks still measure the Gaussian Splatting model)');
    set(cloud,'Show point cloud','cloud',has.cloud,'Show point cloud: no E57 in the project');
    set(mesh,'Show mesh','mesh',shown,has.mesh?(loading?'Show mesh: reading the mesh…':'Show mesh: '+(M()?.notes||'not available for display')):'Show mesh: no mesh in the project');
    const color=shown&&M().hasColor();mode.hidden=!color;if(color){const c=M().options.mode==='color';mode.innerHTML=c?ICON.color:ICON.shaded;mode.disabled=busy;mode.title=c?'Mesh in color · click for shaded gray':'Mesh shaded in gray · click for its colors';mode.setAttribute('aria-label','Mesh: shaded or colours');}
  }
  setInterval(sync,300);sync();
  return {sync,bar};
}
