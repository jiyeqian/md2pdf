import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {Chrome,findChrome} from '../src/chrome.mjs';

const urls = process.argv.slice(2);
if (!urls.length) throw Error('Usage: node tests/perf-edit-latency.mjs http://127.0.0.1:3012/ ...');
const rounds = Number(process.env.MD2PDF_PERF_ROUNDS || 30);
const fixture = process.env.MD2PDF_PERF_FIXTURE === 'long'
  ? '\n\n' + Array.from({length:140},(_,n)=>'## Section '+n+'\n\nThe shared document includes a reasonably sized paragraph for layout performance. '.repeat(4)).join('\n\n')
  : '\n\nThis warmed short document is edited through CodeMirror. It has no images or remote dependencies.';
const chromeBinary=findChrome();
const stats=(samples)=>{const arr=[...samples].sort((a,b)=>a-b);const pct=p=>Number(arr[Math.max(0,Math.ceil(arr.length*p)-1)]?.toFixed(1));return {n:arr.length,median:pct(.5),p95:pct(.95)};};
console.log(JSON.stringify({chrome:spawnSync(chromeBinary,['--version'],{encoding:'utf8'}).stdout.trim(),node:process.version,arch:os.arch(),fixtureChars:fixture.length,rounds,kind:'warm edits in Chrome CDP; not production latency'}));
for (const url of urls) {
  const folder=await mkdtemp(path.join(os.tmpdir(),'md2pdf-edit-perf-'));
  const chrome=new Chrome(chromeBinary,folder);
  try {
    await chrome.start();
    await chrome.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
    const evaluate=async expression=>{
      const response=await chrome.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
      assert.equal(response.exceptionDetails,undefined,response.exceptionDetails?.exception?.description);
      return response.result.value;
    };
    await chrome.send('Page.addScriptToEvaluateOnNewDocument',{source:'if(window.top===window){window.perfTasks=[];try{new PerformanceObserver(list=>list.getEntries().forEach(t=>perfTasks.push({at:t.startTime,duration:t.duration}))).observe({type:"longtask",buffered:true});}catch{};addEventListener("md-app-ready",()=>window.perfBoot=performance.now(),{once:true});}'});
    await chrome.send('Page.navigate',{url});
    for(let i=0;i<450&&!await evaluate('Boolean(window.mdEditor&&window.__MD2PDF_APP_READY__)');i++) await new Promise(r=>setTimeout(r,40));
    assert.ok(await evaluate('Boolean(window.__MD2PDF_APP_READY__)'));
    const result=await evaluate('(async(fixture,rounds)=>{'
      +'mdEditor.setValue("# Warm-up"+fixture);'
      +'const wait=()=>new Promise((resolve,reject)=>{const limit=performance.now()+30000;function check(){if(window.__MD2PDF_PREVIEW_READY__)resolve(performance.now());else if(window.__MD2PDF_PREVIEW_ERROR__||performance.now()>limit)reject(Error("preview unavailable"));else requestAnimationFrame(check);}check();});'
      +'await wait(); let n=0;const measurements=[];const start=performance.now();'
      +'for(;n<rounds;n++){const before=performance.now();const at=mdEditor.getValue().length;mdEditor.applyEdit(at,at,"x",at+1);'
      +'const applied=performance.now();const frame=new Promise(r=>requestAnimationFrame(()=>r(performance.now())));'
      +'const ready=await wait();const firstFrame=await frame;measurements.push({ready:ready-before,frame:firstFrame-before,js:applied-before});}'
      +'return {boot:window.perfBoot,measurements,longTasks:perfTasks.filter(x=>x.at>start)};'
      +'})('+JSON.stringify(fixture)+','+rounds+')');
    const values=k=>result.measurements.map(x=>x[k]);
    console.log(JSON.stringify({url,boot:result.boot,previewMs:stats(values('ready')),nextFrameMs:stats(values('frame')),syncInputMs:stats(values('js')),longTasks:result.longTasks.length,maxLongTaskMs:Math.max(0,...result.longTasks.map(t=>t.duration))}));
  } finally {await chrome.stop();await rm(folder,{recursive:true,force:true});}
}
