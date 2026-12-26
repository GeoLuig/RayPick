export const methodNames={Picker:'SSV',Orbit:'AutoTriangulate Orbit',Translation:'AutoTriangulate Translate',Complete:'AT'};
export const defaultColors={Picker:'#ffbd28',Orbit:'#22cc55',Translation:'#3388ff',Complete:'#45cfff'};
export const layerName=method=>'METROLOGY_'+method.toUpperCase();

export function basis(i,p,u,knots,count){
 if(u===1)return i===count-1?1:0;
 if(p===0)return u>=knots[i]&&u<knots[i+1]?1:0;
 const a=knots[i+p]-knots[i],b=knots[i+p+1]-knots[i+1];
 return (a?(u-knots[i])/a*basis(i,p-1,u,knots,count):0)+(b?(knots[i+p+1]-u)/b*basis(i+1,p-1,u,knots,count):0);
}

// Global chord-length interpolation, clamped non-rational NURBS, degree 3, unit weights.
export function cubicThrough(points){
 if(points.length<4)throw Error('A degree-3 curve requires at least four points.');
 if(points.length>256)throw Error('This interpolating curve supports up to 256 points.');
 const n=points.length,lengths=[0];let total=0;
 for(let i=1;i<n;i++){const d=Math.hypot(...points[i].map((v,k)=>v-points[i-1][k]));if(d<1e-10)throw Error('Consecutive curve points must be distinct.');total+=d;lengths.push(total);}
 const parameters=lengths.map(v=>v/total),knots=[0,0,0,0];
 for(let j=1;j<=n-4;j++)knots.push((parameters[j]+parameters[j+1]+parameters[j+2])/3);
 knots.push(1,1,1,1);
 const anchor=points[0],matrix=parameters.map((u,row)=>[
  ...Array.from({length:n},(_,i)=>basis(i,3,u,knots,n)),...points[row].map((v,k)=>v-anchor[k])
 ]);
 for(let col=0;col<n;col++){
  let pivot=col;for(let row=col+1;row<n;row++)if(Math.abs(matrix[row][col])>Math.abs(matrix[pivot][col]))pivot=row;
  if(Math.abs(matrix[pivot][col])<1e-12)throw Error('Curve points produce a singular interpolation.');
  [matrix[col],matrix[pivot]]=[matrix[pivot],matrix[col]];
  const d=matrix[col][col];for(let k=col;k<n+3;k++)matrix[col][k]/=d;
  for(let row=0;row<n;row++)if(row!==col){const m=matrix[row][col];for(let k=col;k<n+3;k++)matrix[row][k]-=m*matrix[col][k];}
 }
 return {degree:3,knots,weights:Array(n).fill(1),controlPoints:matrix.map(row=>row.slice(n).map((v,k)=>v+anchor[k])),parameters};
}

export function evaluateCurve(curve,u){
 const n=curve.controlPoints.length,weights=curve.weights||Array(n).fill(1),anchor=curve.controlPoints[0],result=[0,0,0];let denominator=0;
 for(let i=0;i<n;i++){const f=basis(i,curve.degree,u,curve.knots,n)*weights[i];denominator+=f;for(let k=0;k<3;k++)result[k]+=f*(curve.controlPoints[i][k]-anchor[k]);}
 return result.map((v,k)=>anchor[k]+v/denominator);
}

export function exportDxf(points,shapes,colors,layerDefinitions=defaultColors){
 const lines=[],put=(code,value)=>{if(typeof value==='number'&&!Number.isFinite(value))throw Error('DXF contains a non-finite coordinate.');lines.push(String(code),String(value));};
 const xyz=(p,code=10)=>{put(code,p[0]);put(code+10,p[1]);put(code+20,p[2]);};
 const color=c=>parseInt(c.slice(1),16);
 let nextHandle=0x10;const handle=()=>String((nextHandle++).toString(16)).toUpperCase();
 const ltypes=handle(),layers=handle(),blocks=handle(),model=handle(),paper=handle(),dictionary=handle(),plotDictionary=handle(),plotStyle=handle();
 const base=(type,method,c,owner=model)=>{const id=handle();put(0,type);put(5,id);put(330,owner);put(100,'AcDbEntity');put(8,layerName(method));put(420,color(c||colors[method]||'#ffffff'));return id;};
 const table=(name,id,count)=>{put(0,'TABLE');put(2,name);put(5,id);put(330,'0');put(100,'AcDbSymbolTable');put(70,count);};
 const record=(type,owner,subclass,id=handle())=>{put(0,type);put(5,id);put(330,owner);put(100,'AcDbSymbolTableRecord');put(100,subclass);};
 put(0,'SECTION');put(2,'HEADER');put(9,'$ACADVER');put(1,'AC1018');put(9,'$HANDSEED');const seedIndex=lines.length+1;put(5,'0');put(9,'$INSUNITS');put(70,0);put(0,'ENDSEC');
 put(0,'SECTION');put(2,'TABLES');table('LTYPE',ltypes,3);
 for(const name of ['ByLayer','ByBlock','CONTINUOUS']){record('LTYPE',ltypes,'AcDbLinetypeTableRecord');put(2,name);put(70,0);put(3,name==='CONTINUOUS'?'Solid line':'');put(72,65);put(73,0);put(40,0);}put(0,'ENDTAB');
 table('LAYER',layers,Object.keys(layerDefinitions).length+1);record('LAYER',layers,'AcDbLayerTableRecord');put(2,'0');put(70,0);put(62,7);put(6,'CONTINUOUS');put(290,1);put(370,-3);put(390,plotStyle);
 for(const method of Object.keys(layerDefinitions)){record('LAYER',layers,'AcDbLayerTableRecord');put(2,layerName(method));put(70,0);put(62,{Picker:1,Orbit:3,Translation:5,Complete:2}[method]??7);put(420,color(colors[method]));put(6,'CONTINUOUS');put(290,1);put(370,-3);put(390,plotStyle);}
 put(0,'ENDTAB');const styles=handle();table('STYLE',styles,1);record('STYLE',styles,'AcDbTextStyleTableRecord');put(2,'Standard');put(70,0);put(40,0);put(41,1);put(50,0);put(71,0);put(42,2.5);put(3,'txt.shx');put(4,'');put(0,'ENDTAB');
 for(const name of ['VPORT','VIEW','UCS','DIMSTYLE']){table(name,handle(),0);if(name==='DIMSTYLE'){put(100,'AcDbDimStyleTable');put(71,0);}put(0,'ENDTAB');}
 const appids=handle();table('APPID',appids,1);record('APPID',appids,'AcDbRegAppTableRecord');put(2,'ACAD');put(70,0);put(0,'ENDTAB');table('BLOCK_RECORD',blocks,2);
 for(const [name,id] of [['*Model_Space',model],['*Paper_Space',paper]]){record('BLOCK_RECORD',blocks,'AcDbBlockTableRecord',id);put(2,name);put(70,0);}
 put(0,'ENDTAB');put(0,'ENDSEC');put(0,'SECTION');put(2,'BLOCKS');
 for(const [name,owner] of [['*Model_Space',model],['*Paper_Space',paper]]){
  put(0,'BLOCK');put(5,handle());put(330,owner);put(100,'AcDbEntity');put(8,'0');put(100,'AcDbBlockBegin');put(2,name);put(70,0);xyz([0,0,0]);put(3,name);put(1,'');
  put(0,'ENDBLK');put(5,handle());put(330,owner);put(100,'AcDbEntity');put(8,'0');put(100,'AcDbBlockEnd');
 }
 put(0,'ENDSEC');put(0,'SECTION');put(2,'ENTITIES');
 for(const p of points){if(!layerDefinitions[p.method])continue;base('POINT',p.method,p.color);put(100,'AcDbPoint');xyz(p.xyz);}
 for(const shape of shapes){
  if(shape.type==='Multipoint')continue;
  if(shape.type==='Polyline'){
   const owner=base('POLYLINE',shape.method,shape.color);put(100,'AcDb3dPolyline');put(66,1);xyz([0,0,0]);put(70,8);
   for(const p of shape.vertices){base('VERTEX',shape.method,shape.color,owner);put(100,'AcDbVertex');put(100,'AcDb3dPolylineVertex');xyz(p);put(70,32);}
   base('SEQEND',shape.method,shape.color,owner);
  }else if(shape.type==='Curve'&&shape.curve){
   const c=shape.curve;base('SPLINE',shape.method,shape.color);put(100,'AcDbSpline');put(70,0);put(71,c.degree);put(72,c.knots.length);put(73,c.controlPoints.length);put(74,0);put(42,1e-9);put(43,1e-9);put(44,1e-9);
   for(const knot of c.knots)put(40,knot);for(const p of c.controlPoints)xyz(p);
  }
 }
 put(0,'ENDSEC');put(0,'SECTION');put(2,'OBJECTS');put(0,'DICTIONARY');put(5,dictionary);put(330,'0');put(100,'AcDbDictionary');put(281,1);put(3,'ACAD_PLOTSTYLENAME');put(350,plotDictionary);
 put(0,'ACDBDICTIONARYWDFLT');put(5,plotDictionary);put(330,dictionary);put(100,'AcDbDictionary');put(281,1);put(3,'Normal');put(350,plotStyle);put(100,'AcDbDictionaryWithDefault');put(340,plotStyle);
 put(0,'ACDBPLACEHOLDER');put(5,plotStyle);put(330,plotDictionary);
 put(0,'ENDSEC');put(0,'EOF');lines[seedIndex]=handle();return lines.join('\r\n')+'\r\n';
}

