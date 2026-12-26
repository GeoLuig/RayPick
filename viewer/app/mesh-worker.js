// RayPick 1.0 — reading of the reference mesh for display (classic worker). The OBJ and MTL parsers are those of
// @loaders.gl/obj 4.5.5 (vendor/loaders.gl-obj-4.5.5). Here the text is only prepared for them, line by line:
//  - vertices are reduced to the centre of the mesh in float64 before the parser writes them in float32 (UTM coordinates);
//  - with "Load mesh color" off, vertex colours and texture coordinates are dropped;
//  - o, g, s, usemtl, mtllib, l, p are taken out, so the parser gives one list of triangles in file order; the triangles of
//    every usemtl are counted here.
/* global loaders */
importScripts('vendor/loaders.gl-obj-4.5.5/dist.min.js');
const L=self.loaders;

async function prepare(url,center,color,progress){
  const r=await fetch(url);if(!r.ok)throw Error('mesh file '+r.status);
  const total=Number(r.headers.get('Content-Length'))||0,reader=r.body.pipeThrough(new TextDecoderStream()).getReader();
  const out=[],groups=[];let rest='',done=0,faces=0,verts=0,colored=0,noNormal=0,noUv=0,chunk=[],material='';
  const [cx,cy,cz]=center,num=v=>String(Math.fround(v));
  const face=s=>{
    const q=s.trim().split(/\s+/);const n=q.length;if(n<3)return;
    let t='f';
    for(const a of q){const [v,vt,vn]=a.split('/');if(!vn)noNormal++;if(!vt)noUv++;t+=' '+(color&&vt?v+'/'+vt+(vn?'/'+vn:''):vn?v+'//'+vn:v);}
    faces+=n-2;chunk.push(t);
  };
  const line=s=>{
    const a=s.charCodeAt(0),b=s.charCodeAt(1);
    if(a===118){                                         // v
      if(b===32||b===9){const p=s.slice(2).trim().split(/\s+/);verts++;
        let t='v '+num(p[0]-cx)+' '+num(p[1]-cy)+' '+num(p[2]-cz);
        if(p.length>=6){colored++;if(color)t+=' '+p[3]+' '+p[4]+' '+p[5];}chunk.push(t);}
      else if(b===110)chunk.push(s);                      // vn
      else if(b===116&&color)chunk.push(s);               // vt
    }else if(a===102&&(b===32||b===9))face(s.slice(2));
    else if(a===117&&s.startsWith('usemtl')){material=s.slice(6).trim();groups.push({material,start:faces});}
  };
  for(;;){
    const {done:end,value}=await reader.read();
    const text=rest+(value||'');let i=0;
    for(;;){const j=text.indexOf('\n',i);if(j<0)break;line(text.charCodeAt(j-1)===13?text.slice(i,j-1):text.slice(i,j));i=j+1;}
    rest=text.slice(i);done+=value?.length||0;
    if(chunk.length>20000){out.push(chunk.join('\n'));chunk=[];progress(total?done/total:0);}
    if(end){if(rest)line(rest);break;}
  }
  out.push(chunk.join('\n'),'');
  if(!groups.length||groups[0].start>0)groups.unshift({material:'',start:0});
  groups.forEach((g,i)=>{g.count=(groups[i+1]?.start??faces)-g.start;});
  return {text:out.join('\n'),faces,verts,groups:groups.filter(g=>g.count>0),hasColor:verts>0&&colored===verts,hasNormals:!noNormal,hasUv:!noUv};
}

self.onmessage=async e=>{
  const {url,center,color,mtl}=e.data;
  try{
    const p=await prepare(url,center,color,f=>self.postMessage({progress:f}));
    const read=(text)=>L.OBJLoader.parseTextSync(text).attributes;
    // the parser leaves holes when some faces have no vn / vt: those attributes are then not used
    let text=p.text;
    const vertexColor=color&&p.hasColor;
    // with vertex colours the parser repeats them once per vt and vn: faces are reduced to the vertex index
    if(vertexColor)text=text.replace(/^f .*$/gm,f=>f.replace(/\/[^ ]*/g,''));
    const a=read(text),n=a.POSITION.value.length/3;
    if(n!==p.faces*3)throw Error('OBJ parser returned '+n/3+' triangles instead of '+p.faces);
    const out={position:a.POSITION.value,faces:p.faces,groups:p.groups,fileHasColor:p.hasColor,fileHasUv:p.hasUv};
    if(!vertexColor&&p.hasNormals&&a.NORMAL?.value.length===3*n)out.normal=a.NORMAL.value;
    if(vertexColor&&a.COLOR_0?.value.length===3*n){
      const c=a.COLOR_0.value,u=new Uint8Array(4*n);let m=0;for(let i=0;i<c.length;i++)if(c[i]>m)m=c[i];
      const k=m>1?1:255;for(let i=0;i<n;i++){u[4*i]=c[3*i]*k;u[4*i+1]=c[3*i+1]*k;u[4*i+2]=c[3*i+2]*k;u[4*i+3]=255;}out.color=u;
    }
    if(color&&!vertexColor&&p.hasUv&&a.TEXCOORD_0?.value.length===2*n){
      out.uv=a.TEXCOORD_0.value;out.materials=[];
      for(const m of mtl||[]){const r=await fetch(m);if(r.ok)out.materials.push(...L.MTLLoader.parseTextSync(await r.text()));}
    }
    self.postMessage({done:out},[out.position,out.normal,out.color,out.uv].filter(Boolean).map(x=>x.buffer));
  }catch(err){self.postMessage({error:err.message||String(err)});}
};
