import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {spawnSync} from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import {Chrome,findChrome} from '../src/chrome.mjs';

const urls = process.argv.slice(2);
if (!urls.length) throw Error('Usage: node tests/perf-edit-latency.mjs http://127.0.0.1:3012/ ...');
const rounds = Number(process.env.MD2PDF_PERF_ROUNDS || 30);
const dense = process.env.MD2PDF_PERF_DENSE === '1';
const scheduleOnly = process.env.MD2PDF_PERF_SCHEDULE_ONLY === '1';
const target = Number(process.env.MD2PDF_PERF_TARGET_CHARS || 0);
if (!Number.isInteger(rounds) || rounds < 1) throw Error('MD2PDF_PERF_ROUNDS must be a positive integer');
if (target && (!Number.isInteger(target) || target < 12)) throw Error('MD2PDF_PERF_TARGET_CHARS must be an integer >= 12');
const fixture = process.env.MD2PDF_PERF_FIXTURE === 'long'
  ? '\n\n' + Array.from({length:140},(_,n)=>'## Section '+n+'\n\nThe shared document includes a reasonably sized paragraph for layout performance. '.repeat(4)).join('\n\n')
  : '\n\nThis warmed short document is edited through CodeMirror. It has no images or remote dependencies.';
const chromeBinary=findChrome();
const stats=(samples)=>{const arr=[...samples].sort((a,b)=>a-b);const pct=p=>Number(arr[Math.max(0,Math.ceil(arr.length*p)-1)]?.toFixed(1));return {n:arr.length,median:pct(.5),min:pct(0),max:pct(1),...(arr.length>=30?{p95:pct(.95)}:{})};};
console.log(JSON.stringify({chrome:spawnSync(chromeBinary,['--version'],{encoding:'utf8'}).stdout.trim(),node:process.version,arch:os.arch(),fixtureChars:fixture.length,targetChars:target||null,dense,scheduleOnly,rounds,kind:'warm edits in Chrome CDP; not production latency'}));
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
    await chrome.send('Page.addScriptToEvaluateOnNewDocument',{source:'if(window.top===window){window.perfTasks=[];window.perfDelays=[];const timer=window.setTimeout;window.setTimeout=function(callback,delay,...args){if(callback?.name==="renderPreview"){window.perfDelays.push(delay);window.perfOnSchedule?.();}return timer.call(this,callback,delay,...args)};try{new PerformanceObserver(list=>list.getEntries().forEach(t=>perfTasks.push({at:t.startTime,duration:t.duration}))).observe({type:"longtask",buffered:true});}catch{};document.addEventListener("md-editor-ready",()=>window.perfEditorReady=performance.now(),{once:true});addEventListener("md-app-ready",()=>window.perfBoot=performance.now(),{once:true});addEventListener("md-preview-ready",()=>window.perfPreviewReady=performance.now());}'});
    await chrome.send('Page.navigate',{url});
    for(let i=0;i<450&&!await evaluate('Boolean(window.mdEditor&&window.__MD2PDF_APP_READY__)');i++) await new Promise(r=>setTimeout(r,40));
    assert.ok(await evaluate('Boolean(window.__MD2PDF_APP_READY__)'));
    if(process.env.MD2PDF_PERF_SCENARIOS && !target) {
      const cold = await evaluate(`(async()=>{
        const limit=performance.now()+30000;
        if(!mdEditor.getValue().trim()) return {editorReadyMs:window.perfEditorReady,appReadyMs:perfBoot,firstCompletePreviewMs:null};
        while(!window.__MD2PDF_PREVIEW_READY__) {
          if(window.__MD2PDF_PREVIEW_ERROR__||performance.now()>limit) throw Error('cold preview unavailable');
          await new Promise(r=>requestAnimationFrame(r));
        }
        return {editorReadyMs:window.perfEditorReady,appReadyMs:perfBoot,firstCompletePreviewMs:window.perfPreviewReady??performance.now()};
      })()`);
      console.log(JSON.stringify({url,cold}));
    }
    const expression='(async(fixture,rounds,target,dense,scheduleOnly)=>{'
      +'const chunk = "A measured paragraph with no network resources. ".repeat(dense ? 8 : 1) + "\\n\\n";'
      +'const initial=target ? ("# Warm-up\\n\\n"+chunk.repeat(Math.ceil(target/chunk.length))).slice(0,target-1) : "# Warm-up"+fixture; mdEditor.setValue(initial);'
      +'const wait=()=>new Promise((resolve,reject)=>{const limit=performance.now()+30000;function check(){if(window.__MD2PDF_PREVIEW_READY__)resolve(performance.now());else if(window.__MD2PDF_PREVIEW_ERROR__||performance.now()>limit)reject(Error("preview unavailable: " + document.querySelector("#status")?.textContent + " ; length=" + mdEditor.getValue().length));else requestAnimationFrame(check);}check();});'
      +'if(!scheduleOnly) await wait(); let n=0;const measurements=[];const start=performance.now();'
      +'for(;n<rounds;n++){if(target && n) {mdEditor.setValue(initial); if(!scheduleOnly) await wait();} const offset=perfDelays.length; const before=performance.now();const at=mdEditor.getValue().length;mdEditor.applyEdit(at,at,"x",at+1);'
      +'const applied=performance.now();const frame=new Promise(r=>requestAnimationFrame(()=>r(performance.now())));'
      +'const ready=scheduleOnly ? null : await wait();const firstFrame=await frame;measurements.push({ready:ready===null?null:ready-before,frame:firstFrame-before,js:applied-before,length:mdEditor.getValue().length,delays:perfDelays.slice(offset)});}'
      +'return {boot:window.perfBoot,measurements,longTasks:perfTasks.filter(x=>x.at>start)};'
      +'})('+JSON.stringify(fixture)+','+rounds+','+target+','+dense+','+scheduleOnly+')';
    // Long runs exceed Chrome.send's per-command timeout, not an individual layout timeout.
    await evaluate(`void (${expression}).then(result=>window.perfResult={result}, error=>window.perfResult={error:String(error)})`);
    const deadline=Date.now()+Math.max(120000,rounds*60000);
    let outcome;
    while (!(outcome=await evaluate('window.perfResult')) && Date.now()<deadline) await new Promise(r=>setTimeout(r,250));
    assert.ok(outcome,'benchmark did not finish');
    assert.equal(outcome.error,undefined);
    const result=outcome.result;
    if(target) for(const x of result.measurements) { assert.equal(x.length,target); assert.deepEqual(x.delays,[target>50000?420:220]); }
    const values=k=>result.measurements.map(x=>x[k]);
    console.log(JSON.stringify({url,targetChars:target||null,actualLengths:[...new Set(result.measurements.map(x=>x.length))],scheduledDelays:result.measurements.map(x=>x.delays),boot:result.boot,previewMs:scheduleOnly?null:stats(values('ready')),nextFrameMs:stats(values('frame')),syncInputMs:stats(values('js')),longTasks:result.longTasks.length,maxLongTaskMs:Math.max(0,...result.longTasks.map(t=>t.duration))}));

    if(process.env.MD2PDF_PERF_SCENARIOS && !target) {
      const waitPreviewSource = `async () => {
        const limit = performance.now() + 30000;
        while (!window.__MD2PDF_PREVIEW_READY__) {
          if (window.__MD2PDF_PREVIEW_ERROR__ || performance.now() > limit) throw Error("preview unavailable");
          await new Promise(r => requestAnimationFrame(r));
        }
        return performance.now();
      }`;
      const seed = '# Restore marker\n\nA local benchmark draft.';
      await evaluate(`(async()=>{mdEditor.setValue(${JSON.stringify(seed)});await mdDrafts.flush();})()`);
      const origin=await evaluate('performance.timeOrigin');
      await chrome.send('Page.reload');
      let fresh=false;
      for(let i=0;i<450&&!fresh;i++) {
        try { fresh=await evaluate(`performance.timeOrigin!==${origin}&&Boolean(window.__MD2PDF_APP_READY__)`); }
        catch(error) { if(!/context/i.test(error.message)) throw error; }
        if(!fresh) await new Promise(r=>setTimeout(r,40));
      }
      assert.ok(fresh,'fresh navigation restored startup');
      assert.equal(await evaluate('mdEditor.getValue()'),seed);
      const recovered = await evaluate(`(async()=>({editorReadyMs:window.perfEditorReady,appReadyMs:perfBoot,firstCompletePreviewMs:await (${waitPreviewSource})().then(observed=>window.perfPreviewReady??observed)}))()`);
      console.log(JSON.stringify({url,cachedRestore:recovered}));
      const scenarios = await evaluate(`(async()=>{
        const wait=${waitPreviewSource};
        const pause=()=>new Promise(r=>requestAnimationFrame(r));
        const begin=performance.now(), frames=[];
        let last=begin;
        for(let i=0;i<20;i++){
          const at=mdEditor.getValue().length,started=performance.now();
          mdEditor.applyEdit(at,at,'x',at+1);
          last=started;
          await pause();
          frames.push(performance.now()-started);
        }
        const quiet=await wait();
        const canvas=document.createElement('canvas');
        canvas.width=32; canvas.height=32;
        canvas.getContext('2d').fillRect(0,0,16,16);
        const png=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
        async function image(withEdit){
          const input=document.querySelector('.md-image-picker');
          const data=new DataTransfer();
          data.items.add(new File([png],'benchmark.png',{type:'image/png'}));
          input.files=data.files;
          let written,edited;
          const previous=mdEditor.getValue();
          const listener=()=>{
            if(written!==undefined || mdEditor.getValue()===previous) return;
            written=performance.now();
            if(withEdit) queueMicrotask(()=>{
              const at=mdEditor.getValue().length;
              edited=performance.now();
              mdEditor.applyEdit(at,at,'\\nTail',at+5);
            });
          };
          window.perfOnSchedule=listener;
          const start=performance.now();
          input.dispatchEvent(new Event('change',{bubbles:true}));
          while(mdEditor.getValue()===previous && performance.now()-start<10000) await pause();
          window.perfOnSchedule=null;
          if(written===undefined && mdEditor.getValue()!==previous) listener();
          if(written===undefined) throw Error("image write was not observed");
          const complete=await wait();
          return {decodeAndInsertMs:written-start,writeToPreviewMs:complete-written,lastEditToPreviewMs:edited===undefined?null:complete-edited};
        }
        let firstImage,imageThenEdit;
        try { firstImage=await image(false);
        mdEditor.setValue('# Next local benchmark');
        await wait();
        imageThenEdit=await image(true); } catch(error) { return {burst:{frames,stopToPreviewMs:quiet-last},imageError:error.message}; }
        return {burst:{frames,stopToPreviewMs:quiet-last},firstImage,imageThenEdit};
      })()`);
      console.log(JSON.stringify({url,scenarios:{recovered,...scenarios}}));
    }
  } finally {await chrome.stop();await rm(folder,{recursive:true,force:true});}
}
