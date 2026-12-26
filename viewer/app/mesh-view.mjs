// Reference mesh: opening, display in the same PlayCanvas scene as the Gaussian splat, measurement of M0.
//  - Reading: mesh-worker.js with @loaders.gl/obj 4.5.5; geometry in pc.Mesh, normals from the file or pc.calculateNormals.
//  - Same node: the mesh is a child of the Gaussian entity (source file frame, origin of the scene removed in float64), so
//    the up axis and the navigation act on both.
//  - Two layers outside "World": one before it (mesh under the splat, with mutual occlusion) and one after it that clears
//    the image first (mesh or background only: the splat is hidden from view but still rendered, so clicks measure it).
//    The picker passes read only "World"; during every render to texture (AutoTriangulate views, probes) both layers are off.
//  - M0 (first face met by the clicked ray), normal, distance and sign come from the local service (mesh_reference.py).
import {registerOptions,projectT} from './np1-ui.mjs';
const $=id=>document.getElementById(id);
const CHUNK=3_000_000;                 // vertices of one GPU buffer
export const MAX_DISPLAY_FACES=6_000_000;
let base=null;
const url=async()=>base??=(await fetch('/probe-endpoint.json').then(r=>r.json())).url+'/mesh/';
export async function meshPost(op,body={}){
  const r=await fetch(await url()+op,{method:'POST',body:JSON.stringify(body)}),j=await r.json();
  if(!r.ok||j.error&&j.state===undefined)throw Error(j.error||'Mesh service unavailable.');return j;
}
const GLSL={vs:`attribute vec3 vertex_position;attribute vec3 vertex_normal;
#ifdef COLOR
attribute vec4 vertex_color;varying vec3 vColor;
#endif
#ifdef MAP
attribute vec2 vertex_texCoord0;varying vec2 vUv;
#endif
uniform mat4 matrix_model,matrix_viewProjection;varying vec3 vNormal,vPos;
void main(){vec4 p=matrix_model*vec4(vertex_position,1.);vPos=p.xyz;vNormal=mat3(matrix_model)*vertex_normal;
#ifdef COLOR
vColor=vertex_color.rgb;
#endif
#ifdef MAP
vUv=vertex_texCoord0;
#endif
gl_Position=matrix_viewProjection*p;}`,fs:`precision highp float;uniform vec3 view_position;uniform vec3 uKey;varying vec3 vNormal,vPos;
#ifdef COLOR
varying vec3 vColor;
#endif
#ifdef MAP
varying vec2 vUv;uniform sampler2D uMap;
#endif
void main(){vec3 v=normalize(view_position-vPos),n=normalize(vNormal);if(dot(n,v)<0.)n=-n;
float l=.16+.50*dot(n,v)+.36*max(dot(n,uKey),0.);vec3 c=vec3(.80,.81,.82)*l;
#ifdef COLOR
c=vColor;
#endif
#ifdef MAP
c=texture2D(uMap,vec2(vUv.x,1.-vUv.y)).rgb;
#endif
gl_FragColor=vec4(c,1.);}`};
const WGSL={vs:`attribute vertex_position:vec3f;attribute vertex_normal:vec3f;
#ifdef COLOR
attribute vertex_color:vec4f;varying vColor:vec3f;
#endif
#ifdef MAP
attribute vertex_texCoord0:vec2f;varying vUv:vec2f;
#endif
uniform matrix_model:mat4x4f;uniform matrix_viewProjection:mat4x4f;varying vNormal:vec3f;varying vPos:vec3f;
@vertex fn vertexMain(input:VertexInput)->VertexOutput{var output:VertexOutput;let p=uniform.matrix_model*vec4f(input.vertex_position,1.0);
output.vPos=p.xyz;output.vNormal=(uniform.matrix_model*vec4f(input.vertex_normal,0.0)).xyz;
#ifdef COLOR
output.vColor=input.vertex_color.rgb;
#endif
#ifdef MAP
output.vUv=input.vertex_texCoord0;
#endif
output.position=uniform.matrix_viewProjection*p;return output;}`,fs:`uniform view_position:vec3f;uniform uKey:vec3f;varying vNormal:vec3f;varying vPos:vec3f;
#ifdef COLOR
varying vColor:vec3f;
#endif
#ifdef MAP
varying vUv:vec2f;
var uMap:texture_2d<f32>;
var uMapSampler:sampler;
#endif
@fragment fn fragmentMain(input:FragmentInput)->FragmentOutput{var output:FragmentOutput;
let v=normalize(uniform.view_position-input.vPos);var n=normalize(input.vNormal);if(dot(n,v)<0.0){n=-n;}
let l=0.16+0.50*dot(n,v)+0.36*max(dot(n,uniform.uKey),0.0);var c=vec3f(0.80,0.81,0.82)*l;
#ifdef COLOR
c=input.vColor;
#endif
#ifdef MAP
c=textureSample(uMap,uMapSampler,vec2f(input.vUv.x,1.0-input.vUv.y)).rgb;
#endif
output.color=vec4f(c,1.0);return output;}`};

// same panel as the first loading of a point cloud; the bar follows the bytes read (mesh_reference.py)
const mb=n=>(n/1048576).toFixed(n<10485760?1:0);
const meshJob={
  box:null,started:0,
  show(job){
    if(!this.box){
      this.box=document.createElement('div');this.box.id='rpMeshJob';this.box.className='np-cloudjob';this.box.setAttribute('role','status');this.box.hidden=true;
      this.box.innerHTML='<strong></strong><p></p><progress max="1" value="0"></progress><div class="np-cloudjob-row"><span></span><span class="np-muted">0 s</span></div><button type="button">Cancel</button>';
      this.box.querySelector('button').onclick=()=>$('cancel')?.click();document.body.append(this.box);
    }
    const now=performance.now();if(!this.started)this.started=now;
    if(now-this.started<250)return;   // a small mesh opens without a flash of the panel
    this.box.hidden=false;const [phase,time]=this.box.querySelectorAll('.np-cloudjob-row span');
    this.box.querySelector('strong').textContent=job.cached?'Mesh already in the cache':'Mesh loaded for the first time';
    this.box.querySelector('p').textContent=job.cached?'The file was read before: only the ray-casting tree is built.':'Checking the file, reading it and building the ray-casting tree. The file is read once: later openings use the cache.';
    if(Number.isFinite(job.value))this.box.querySelector('progress').value=job.value;
    phase.textContent=(job.phase||'Opening')+(Number.isFinite(job.done)&&job.total>0?' · '+mb(job.done)+' / '+mb(job.total)+' MB':'');
    time.textContent=Math.round((now-this.started)/1000)+' s';
  },
  hide(){this.started=0;if(this.box){this.box.hidden=true;this.box.querySelector('progress').value=0;}}
};

export function installMeshView(state,{message,save,refresh}){
  const opt={show:true,gs:true,color:false,mode:'shaded'};   // color = general option "Load mesh color" (off by default)
  let data=null,gpu=null,token=0,loading=null,notes='',shown=null;
  state.mesh=null;
  const loaded=()=>!!state.mesh&&state.meshDatasetId===state.current?.id;
  state.meshLoaded=loaded;
  state.sameMesh=o=>loaded()&&!!o?.mesh?.id&&o.mesh.id===state.mesh.id&&o.dataset===state.current?.id;
  const changed=()=>{state.layersUi?.sync();window.dispatchEvent(new CustomEvent('np1-reference',{detail:{summary:''}}));refresh?.();if(state.viewer)state.viewer.app.renderNextFrame=true;};

  // ------------------------------------------------------------------ opening
  async function open(paths,{quiet=false}={}){
    if(paths?.some(p=>/\.ply$/i.test(p)))throw Error('This is a PLY file: use Open Gaussian PLY for Gaussian Splatting models.');
    if(!state.current||!state.viewer?.state.loaded)throw Error('Open a Gaussian Splatting scene first: the mesh is shown in the coordinates of that scene.');
    if(state.session?.active)throw Error('Stop the recording first: the mesh of a session does not change while it is recorded.');
    const mine=++token;
    if(!quiet)message('Opening the mesh…');
    let s;
    try{
      s=await meshPost('open',{paths});
      while(s.state==='loading'){if(state.cancel)throw Error('Mesh opening cancelled.');meshJob.show(s);await new Promise(r=>setTimeout(r,150));if(mine!==token)return;s=await meshPost('status');}
      if(s.state!=='ready')throw Error(s.error||'The mesh could not be opened.');
    }catch(e){if(mine===token)await close({notify:false});throw e;}
    finally{meshJob.hide();}
    if(mine!==token)return;
    clear();
    state.mesh={...s.info,version:s.version,tiles:s.tiles,paths,cache:s.cache,openSeconds:s.seconds};state.meshDatasetId=state.current.id;state.meshFailure=null;
    opt.show=true;notes='';
    // clicks already measured on this scene: M0 and distances are computed now
    for(const o of state.records?.all?.()||[])if(o.dataset===state.current.id&&o.mesh?.id!==state.mesh.id&&Array.isArray(o.C)&&Array.isArray(o.r))await measure(o);
    changed();save?.();
    const far=boxesApart();
    message('Mesh '+state.mesh.name+' · '+state.mesh.faces.toLocaleString('en-US')+' faces'+(s.from_cache?' · read from the cache':'')+' · distances to the mesh are ready'+(far?' · its box does not meet the box of the Gaussian scene: check that both use the same coordinates':''));
    shown=display(mine);  // in the background: the clicks can start, the distances do not need the picture
  }
  // after a restart of the measurement service the same mesh is read again there (the picture is still in the GPU)
  async function reload(){
    let s=await meshPost('open',{paths:state.mesh.paths});
    while(s.state==='loading'){await new Promise(r=>setTimeout(r,200));s=await meshPost('status');}
    if(s.state!=='ready')throw Error('Mesh not loaded again: '+(s.error||s.state));
    state.mesh={...state.mesh,version:s.version,tiles:s.tiles};if(!data)shown=display();
  }
  function boxesApart(){
    try{const b=entity().gsplat.customAabb??entity().gsplat.resource.aabb,o=state.frame?.origin||[0,0,0],c=[b.center.x,b.center.y,b.center.z],h=[b.halfExtents.x,b.halfExtents.y,b.halfExtents.z];
      return [0,1,2].some(i=>state.mesh.min[i]>c[i]+h[i]+o[i]||state.mesh.max[i]<c[i]-h[i]+o[i]);}catch{return false;}
  }
  const entity=()=>state.viewer.app.root.findOne(n=>!!n.gsplat);
  async function close({notify=true}={}){
    if(notify&&state.session?.active)throw Error('Stop the recording first.');
    token++;clear();data=null;state.mesh=null;state.meshDatasetId=null;loading=null;
    await meshPost('close').catch(()=>{});changed();save?.();if(notify)message('Mesh removed from the project (the cache next to the data is kept).');
  }

  // ------------------------------------------------------------------ reading for display
  async function display(mine=token){
    const m=state.mesh;if(!m)return;
    if(m.faces>MAX_DISPLAY_FACES){notes='Mesh too large to show ('+m.faces.toLocaleString('en-US')+' faces): the distances work.';message(notes);changed();return;}
    loading={name:m.name};changed();
    try{
      const b=await url(),file=i=>b+'file?v='+m.version+'&i='+i,tiles=[],color=opt.color;
      for(const [k,t] of m.tiles.entries()){
        const r=await new Promise((resolve,reject)=>{
          const w=new Worker('mesh-worker.js');
          w.onerror=e=>{w.terminate();reject(Error('mesh reader: '+(e.message||'could not start')));};
          w.onmessage=({data:d})=>{
            if(mine!==token){w.terminate();return reject(Error('superseded'));}
            if(d.progress!=null){if(!state.busy)message('Reading the mesh for display · '+t.name+' · '+Math.round(100*(k+d.progress)/m.tiles.length)+' %');return;}
            w.terminate();d.error?reject(Error(d.error)):resolve(d.done);};
          w.postMessage({url:file(t.obj),center:m.center,color,mtl:t.mtl.map(file)});
        });
        r.images=Object.fromEntries(Object.entries(t.images).map(([n,i])=>[n,file(i)]));tiles.push(r);
      }
      if(mine!==token)return;
      data={tiles,color:color&&tiles.some(t=>t.color||t.uv&&t.materials?.length),fileColor:tiles.some(t=>t.fileHasColor||t.fileHasUv)};
      if(color&&!data.color)notes='The mesh has no color to load (no vertex colors, no textures).';
      opt.mode=data.color?'color':'shaded';
      await build(mine);
      if(mine===token&&!state.busy)message('Mesh shown · '+m.name+(notes?' · '+notes:''));
    }catch(e){if(e.message!=='superseded'){notes='Mesh not shown: '+e.message;message(notes);console.warn('mesh display',e);}}
    finally{if(mine===token)loading=null;changed();}
  }

  // ------------------------------------------------------------------ PlayCanvas
  function layersOf(v){
    if(v.rayPickLayers)return v.rayPickLayers;
    const e=v.metrology.engine,comp=v.app.scene.layers,cam=v.metrology.global.camera.camera;
    const under=new e.Layer({name:'RayPick mesh'}),over=new e.Layer({name:'RayPick mesh only',clearColorBuffer:true,clearDepthBuffer:true,enabled:false});
    comp.insertOpaque(under,0);comp.pushOpaque(over);cam.layers=[...cam.layers,under.id,over.id];
    v.app.on('prerender',()=>{if(state.viewer===v)sync(v);});
    return v.rayPickLayers={under,over};
  }
  function sync(v){
    const L=v.rayPickLayers;if(!L)return;
    const screen=!v.metrology.global.camera.camera.renderTarget,mesh=screen&&opt.show&&!!gpu&&gpu.v===v,only=screen&&!opt.gs;
    if(L.under.enabled!==(mesh&&!only))L.under.enabled=mesh&&!only;
    if(L.over.enabled!==only)L.over.enabled=only;
    if(gpu){for(const i of gpu.shaded)i.visible=mesh&&opt.mode!=='color';for(const i of gpu.colored)i.visible=mesh&&opt.mode==='color';
      const f=v.metrology.global.camera,r=f.right,u=f.up,w=f.forward,k=[-.45*r.x+.65*u.x-.6*w.x,-.45*r.y+.65*u.y-.6*w.y,-.45*r.z+.65*u.z-.6*w.z],n=Math.hypot(...k);
      for(const m of gpu.materials)m.setParameter('uKey',k.map(x=>x/n));}
  }
  function material(e,name,defines,map){
    const m=new e.ShaderMaterial({uniqueName:'RayPickMesh'+name,vertexGLSL:GLSL.vs,fragmentGLSL:GLSL.fs,vertexWGSL:WGSL.vs,fragmentWGSL:WGSL.fs,
      attributes:{vertex_position:'POSITION',vertex_normal:'NORMAL',...(defines.COLOR?{vertex_color:'COLOR'}:{}),...(defines.MAP?{vertex_texCoord0:'TEXCOORD0'}:{})}});
    for(const k of Object.keys(defines))m.setDefine(k,'');
    m.cull=0;m.setParameter('uKey',[0,0,1]);if(map)m.setParameter('uMap',map);m.update();return m;
  }
  async function build(mine){
    release();const v=state.viewer;if(!v||!data||!state.mesh)return;
    const e=v.metrology.engine,device=v.app.graphicsDevice,L=layersOf(v),node=new e.Entity('Reference mesh',v.app);
    const o=state.frame?.origin||[0,0,0];entity().addChild(node);node.setLocalPosition(...state.mesh.center.map((x,i)=>x-o[i]));
    const g={v,node,shaded:[],colored:[],materials:[],meshes:[],textures:[]};
    const grey=material(e,'Grey',{});g.materials.push(grey);
    for(const t of data.tiles){
      const maps=new Map();
      if(t.uv)for(const m of t.materials){const u=t.images[m.diffuseTextureUrl];if(u&&!maps.has(m.name))try{
        let img=await createImageBitmap(await (await fetch(u)).blob());const max=Math.min(device.maxTextureSize||8192,8192),k=Math.min(1,max/Math.max(img.width,img.height));
        if(k<1)img=await createImageBitmap(img,{resizeWidth:Math.floor(img.width*k),resizeHeight:Math.floor(img.height*k),resizeQuality:'high'});
        const tex=new e.Texture(device,{name:'mesh '+m.name,width:img.width,height:img.height,format:e.PIXELFORMAT_RGBA8,mipmaps:true,addressU:0,addressV:0,anisotropy:8});
        tex.setSource(img);g.textures.push(tex);const mat=material(e,'Map',{MAP:1},tex);g.materials.push(mat);maps.set(m.name,mat);
      }catch(err){notes='A texture could not be read: '+m.diffuseTextureUrl;console.warn(err);}}
      let vertexColor=null;if(t.color){vertexColor=material(e,'Color',{COLOR:1});g.materials.push(vertexColor);}
      // one GPU mesh per group (material) and per CHUNK vertices
      const groups=maps.size?t.groups:[{material:'',start:0,count:t.faces}];
      for(const group of groups)for(let s=3*group.start,end=3*(group.start+group.count);s<end;s+=CHUNK){
        const f=Math.min(end,s+CHUNK),n=f-s,pos=t.position.subarray(3*s,3*f);
        let nor=t.normal?.subarray(3*s,3*f);
        if(!nor){const idx=new Uint32Array(n);for(let i=0;i<n;i++)idx[i]=i;nor=new Float32Array(e.calculateNormals(pos,idx));(t.computed??=[]).push([s,nor.length]);}
        const mesh=new e.Mesh(device);mesh.setPositions(pos);mesh.setNormals(nor);
        if(t.color)mesh.setColors32(t.color.subarray(4*s,4*f));if(t.uv&&maps.size)mesh.setUvs(0,t.uv.subarray(2*s,2*f));
        mesh.update(e.PRIMITIVE_TRIANGLES);g.meshes.push(mesh);
        const add=(mat,list)=>{const i=new e.MeshInstance(mesh,mat,node);i.castShadow=false;list.push(i);};
        add(grey,g.shaded);add(vertexColor||maps.get(group.material)||grey,g.colored);
        await new Promise(r=>setTimeout(r));if(mine!==token||state.viewer!==v){gpu=g;release();return;}
      }
    }
    const all=[...g.shaded,...g.colored];L.under.addMeshInstances(all,true);L.over.addMeshInstances(all,true);gpu=g;v.app.renderNextFrame=true;
  }
  function release(){
    const g=gpu;gpu=null;if(!g)return;
    try{const L=g.v.rayPickLayers,all=[...g.shaded,...g.colored];if(state.viewer===g.v){L.under.removeMeshInstances(all,true);L.over.removeMeshInstances(all,true);for(const i of all)i.destroy?.();for(const t of g.textures)t.destroy();g.node.destroy();g.v.app.renderNextFrame=true;}}catch(e){console.warn('mesh release',e);}
  }
  function clear(){release();data=null;notes='';}
  // a new viewer (scene opened again): the geometry already read goes back to the GPU
  async function attach(){const v=state.viewer;if(!v)return;layersOf(v);gpu=null;if(state.mesh&&data)await build(token);changed();}

  // ------------------------------------------------------------------ M0 and distances of a click
  async function measure(record,{only=null}={}){
    if(!loaded()||!record)return null;
    const T=Number(record.settings?.T),pts={};
    for(const [k,q] of Object.entries(record.results||{}))if(q?.status==='VALID'&&Array.isArray(q.xyz)&&(!only||only.includes(k)))pts[k]=q.xyz;
    const ref={id:state.mesh.id,name:state.mesh.name};
    try{
      const r=await meshPost('measure',{mesh:state.mesh.id,C:record.C,r:record.r,epsilon:T,points:pts});
      record.mesh={...ref,status:r.hit?'VALID':'NO_HIT',hit:r.hit,epsilon:r.epsilon,M0:r.M0};
      for(const [k,d] of Object.entries(r.points))if(record.results[k])record.results[k].mesh=d;
    }catch(e){record.mesh={...ref,status:'FAILED',hit:false,error:e.message};}
    return record.mesh;
  }

  function set(v){const was=opt.color;Object.assign(opt,v);if(opt.mode==='color'&&!data?.color)opt.mode='shaded';changed();save?.();
    if('color' in v&&v.color!==was&&state.mesh&&!loading)void display();}
  registerOptions('mesh',{save:()=>({show:opt.show,gs:opt.gs,color:opt.color,mode:opt.mode}),restore:v=>{if(!v)return;
    if(typeof v.show==='boolean')opt.show=v.show;if(typeof v.gs==='boolean')opt.gs=v.gs;if(typeof v.color==='boolean')opt.color=v.color;if(v.mode==='shaded'||v.mode==='color')opt.mode=v.mode;changed();}});
  async function choose(){const r=await (await fetch('/api/select-mesh')).json();if(r.error)throw Error(r.error);if(!r.cancelled)await open(r.paths);}
  return {options:opt,set,open,reload,choose,close,attach,measure,display,loaded,get data(){return data;},get gpu(){return gpu;},get loading(){return loading;},get notes(){return notes;},get shown(){return shown;},hasColor:()=>!!data?.color};
}
