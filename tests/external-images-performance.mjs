import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {setTimeout} from 'node:timers/promises';
import {createImageSession} from '../src/external-images.mjs';

// Compare the identical fake transport against the pinned baseline resolver.
const base=process.argv[2] || 'b671620';
const source=execFileSync('git',['show',base+':src/external-images.mjs'],{encoding:'utf8'});
const svg=new URL('../src/svg-images.mjs',import.meta.url).href;
const {createImageSession:before}=await import('data:text/javascript;base64,'+
  Buffer.from(source.replace("'./svg-images.mjs'",JSON.stringify(svg))).toString('base64'));
const images=new Map(Array.from({length:6},(_,i)=>['https://example.org/'+i+'.png',1]));
async function measure(factory) {
  let busy=0, peak=0;
  const resolve=factory(async url=>{
    peak=Math.max(peak,++busy);
    await setTimeout(100);
    busy--;
    return {size:1,data:url.href};
  });
  const time=performance.now();
  const result=await resolve('benchmark',images);
  assert.deepEqual({...result.assets},Object.fromEntries([...images.keys()].map(key=>[key,key])));
  return {ms:performance.now()-time,peak};
}
const runs=[];
for(let i=0;i<5;i++)runs.push({before:await measure(before),after:await measure(createImageSession)});
const median=key=>runs.map(row=>row[key].ms).sort((a,b)=>a-b)[2].toFixed(1);
assert.ok(runs.every(row=>row.before.peak===1 && row.after.peak===3));
console.log(JSON.stringify({baseline:base,runs:runs.map(({before,after})=>({beforeMs:+before.ms.toFixed(1),afterMs:+after.ms.toFixed(1)})),
  beforeMedianMs:+median('before'),afterMedianMs:+median('after'),peakBefore:1,peakAfter:3}));
