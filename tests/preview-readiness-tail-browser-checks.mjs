import assert from 'node:assert/strict';
import os from 'node:os';
import {Chrome,findChrome} from '../src/chrome.mjs';
import {render} from '../src/render.mjs';
import {webDocument} from '../src/server.mjs';

// Measure after the actual pagination terminal flag, not from request start.
// Warm and delayed cases use real Paged.js; the latter delays completion on purpose.
const browser=new Chrome(findChrome(),os.tmpdir());
const rendered=await render('# Readiness\n\n正文。',{pagedHtml:true},{webSafe:true});
const base=await webDocument(rendered.pagedHtml,true);
const samples=8;
try {
  await browser.start();
  for(const scenario of ['short','delayed','failed']) {
    let html=base.replace('window.__md2pdfPagedReady = false;',`Object.defineProperty(window,'__md2pdfPagedReady',{configurable:true,get(){return this._paged},set(value){this._paged=value;if(value===true)this.tailStart=performance.now()}});window.__md2pdfPagedReady = false;`);
    if(scenario!=='short') html=html.replace('window.PagedPolyfill.preview()',scenario==='failed'?'Promise.reject(new Error("test failure"))':'window.PagedPolyfill.preview().then(()=>new Promise(resolve=>setTimeout(resolve,145)))');
    const run=await browser.send('Runtime.evaluate',{expression:`(async function run(html,n,kind){
      const times=[];
      for(let i=0;i<n;i++) {
        const frame=document.createElement('iframe');document.body.append(frame);
        await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>{removeEventListener('message',on);reject(Error('preview not settled'))},8000);
          function on(e){if(e.source!==frame.contentWindow||!['md2pdf-ready','md2pdf-error'].includes(e.data?.type))return;
            clearTimeout(timer);removeEventListener('message',on);
            if(e.data.type!==(kind==='failed'?'md2pdf-error':'md2pdf-ready'))return reject(Error('wrong terminal state'));
            const w=e.source;if(!Number.isFinite(w.tailStart))return reject(Error('premature terminal event'));times.push(w.performance.now()-w.tailStart);resolve();}
          addEventListener('message',on);frame.srcdoc=html;
        });frame.remove();
      }return times;
    })(${JSON.stringify(html)},${samples},${JSON.stringify(scenario)})`,returnByValue:true,awaitPromise:true});
    assert.ok(!run.exceptionDetails,JSON.stringify(run.exceptionDetails));
    const times=run.result.value.sort((a,b)=>a-b);
    console.log(scenario,JSON.stringify({n:times.length,p50:times[Math.ceil(times.length/2)-1],p95:times[Math.ceil(times.length*.95)-1]}));
  }
}finally{await browser.stop();}
