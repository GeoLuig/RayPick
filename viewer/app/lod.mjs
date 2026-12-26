const wait=ms=>new Promise(r=>setTimeout(r,ms));
export const splatNode=v=>v.app.root.findOne(n=>!!n.gsplat);
export const isLod=v=>!!splatNode(v)?.gsplat.resource?.octree;
export function manager(v,node=v.metrology.global.camera){return v.app.renderer.gsplatDirector.camerasMap.get(node.camera.camera)?.layersMap.get(v.app.scene.layers.getLayerByName('World'))?.gsplatManager;}
export function lodSnapshot(v,node=v.metrology.global.camera){
 const gs=splatNode(v).gsplat,octree=gs.resource?.octree,m=manager(v,node),instances=[...(m?.world?._octreeInstances?.values()||[])],nodes=instances.flatMap(i=>i.nodeInfos.map((n,index)=>{const data=octree.nodes[index].lods[n.currentLod];return {index,level:n.currentLod,file:data?.fileIndex??null,count:data?.count||0,offset:data?.offset||0};}).filter(n=>n.level>=0)),active=new Set(nodes.map(n=>n.file));
 return {kind:octree?'octree':'static',levels:octree?.lodLevels||1,fixedLevel:octree&&gs.lodRangeMin===gs.lodRangeMax?gs.lodRangeMin:null,pending:instances.reduce((n,i)=>n+i.pendingLoadCount,0),residentSplats:octree?nodes.reduce((n,p)=>n+p.count,0):gs.resource?.gsplatData?.numSplats??null,nodes,files:octree?[...octree.fileResources.entries()].filter(([index])=>active.has(index)).map(([index,r])=>({index,url:octree.files[index]?.url,level:octree.files[index]?.lodLevel,resource:r.id,count:r.gsplatData?.numSplats??r.numSplats})).sort((a,b)=>a.index-b.index):[]};
}
export async function settleLod(v,node=v.metrology.global.camera,{cancelled=()=>false,progress=()=>{},timeout=120000}={}){
 const until=performance.now()+timeout;let stable=0,previous='';
 while(performance.now()<until){if(cancelled())throw Error('LOD loading cancelled.');v.app.fire('framerender');v.app.render();const snapshot=lodSnapshot(v,node),key=JSON.stringify(snapshot);if(snapshot.pending===0&&snapshot.files.length>0&&snapshot.nodes.length>0&&key===previous)stable++;else stable=0;if(stable>=3)return snapshot;previous=key;progress('Waiting for fixed LOD '+snapshot.fixedLevel+' · '+snapshot.pending+' loads');await wait(30);}
 throw Error('LOD did not become stable. Choose a coarser fixed level.');
}
export function setLod(v,level){const gs=splatNode(v).gsplat;if(!gs.resource.octree)return;const count=gs.resource.octree.lodLevels;if(!Number.isInteger(level)||level<0||level>=count)throw Error('Invalid LOD level.');gs.lodRangeMin=level;gs.lodRangeMax=level;v.app.scene.gsplat.splatBudget=0;v.app.renderNextFrame=true;}
export async function prepareLod(v,options={}){if(!isLod(v))return lodSnapshot(v);const gs=splatNode(v).gsplat;if(gs.lodRangeMin!==gs.lodRangeMax)throw Error('Choose a fixed LOD before scientific capture.');return settleLod(v,v.metrology.global.camera,options);}
