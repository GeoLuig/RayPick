import assert from 'node:assert/strict';
import fs from 'node:fs';
import {createHash} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {stableMortonIndices} from '../viewer/app/morton-order.mjs';

function fromEngine(file) {
    const code=fs.readFileSync(file,'utf8');
    const start=code.indexOf('calcMortonOrder() {');
    const end=code.indexOf('\n\t// reorder the splat data',start);
    assert(start>=0 && end>start);
    return new Function('stableMortonIndices','return ({'+code.slice(start,end)+'}).calcMortonOrder')(stableMortonIndices);
}
const base=fileURLToPath(new URL('../viewer/app/vendor/',import.meta.url));
const original=fromEngine(base+'viewer-original.mjs'),fast=fromEngine(base+'viewer.mjs');
const hashes=a=>createHash('sha256').update(Buffer.from(a.buffer,a.byteOffset,a.byteLength)).digest('hex');
const compare=(x,y,z)=>{
    const points={x,y,z},self={numSplats:x.length,getProp:k=>points[k]};
    const start=performance.now(),ret=original.call(self),mid=performance.now(),newOrder=fast.call(self),end=performance.now();
    assert.deepEqual(newOrder,ret);
    return {centres:x.length,original_ms:mid-start,radix_ms:end-mid,sha256:hashes(ret)};
};
for(const codes of [[],[0],[5,5,1,5,2],[1073741823,0,255,256,65536,16777216,1073741823]]) {
    const a=Uint32Array.from(codes);
    assert.deepEqual(Array.from(stableMortonIndices(a)),[...a.keys()].sort((i,j)=>a[i]-a[j]));
}
console.log('Synthetic stable Morton ties and range PASS');
if(process.argv[2]){
    const fd=fs.openSync(process.argv[2],'r');
    try{
        const header=Buffer.alloc(32768);
        fs.readSync(fd,header,0,header.length,0);
        const prefix=header.indexOf('end_header\n')+11;
        assert(prefix>11);
        const lines=header.toString('utf8',0,prefix).split('\n');
        const fields=lines.filter(l=>l.startsWith('property ')).map(l=>l.split(' '));
        assert(fields.every(v=>v[1]==='float'));
        const rows=Number(lines.find(l=>l.startsWith('element vertex')).split(' ')[2]);
        const xyz=Array.from({length:3},()=>new Float32Array(rows));
        const stride=fields.length*4, bytes=Buffer.alloc(stride*32768);
        for(let off=0;off<rows;off+=32768){
            const count=Math.min(32768,rows-off),needed=count*stride;
            assert.equal(fs.readSync(fd,bytes,0,needed,prefix+off*stride),needed);
            for(let i=0;i<count;i++)
                for(let j=0;j<3;j++)xyz[j][off+i]=bytes.readFloatLE(i*stride+j*4);
        }
        console.log(JSON.stringify(compare(...xyz)));
    }finally{fs.closeSync(fd)}
}
