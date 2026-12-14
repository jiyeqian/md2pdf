import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {createApp} from '../src/server.mjs';
import {Chrome,findChrome} from '../src/chrome.mjs';

const app=createApp();
const temp=await mkdtemp(path.join(os.tmpdir(),'md2pdf-scheduling-'));
const chrome=new Chrome(findChrome(),temp);
async function evaluate(expression) {
  const r=await chrome.send('Runtime.evaluate',{expression,returnByValue:true});
  assert.equal(r.exceptionDetails,undefined,r.exceptionDetails?.exception?.description);
  return r.result.value;
}
async function wait(expression) {
  for(let i=0;i<150;i++){
    try { if(await evaluate('Boolean('+expression+')')) return; } catch(e) {
      if(!/context|navigation/i.test(e.message)) throw e;
    }
    await sleep(40);
  }
  assert.fail('Timed out: '+expression+' '+JSON.stringify(await evaluate('({app:window.__MD2PDF_APP_READY__,calls:window.previewRequests,md:window.mdEditor?.getValue(),status:document.querySelector("#status")?.textContent,visibility:document.visibilityState,rect:document.querySelector("#preview")?.getBoundingClientRect().toJSON()})')));
}
try {
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  await chrome.start();
  await chrome.send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
  await chrome.send('Page.addScriptToEvaluateOnNewDocument',{source:'('+function(){
    window.previewRequests=[];
    const open=IDBFactory.prototype.open;
    IDBFactory.prototype.open=function(...args){
      if(args[0]==='md2pdf-local-documents')window.draftsStarted=true;
      return open.apply(this,args);
    };
    const raw=window.fetch;
    window.fetch=(url,opts)=>{
      if(url==='/api/policy') return new Promise(resolve=>{
        window.releasePolicy=()=>resolve(raw(url,opts));
      });
      if(/^\/api\/(?:render|preview)$/.test(String(url))) {
        previewRequests.push({md:JSON.parse(opts.body).md,at:performance.now()});
      }
      return raw(url,opts);
    };
  }+')()'});
  await chrome.send('Page.navigate',{url:'http://127.0.0.1:'+app.server.address().port+'/'});
  await wait('window.releasePolicy && window.draftsStarted && window.mdEditor');
  assert.equal(await evaluate('!!window.__MD2PDF_APP_READY__'),false);
  await evaluate("mdEditor.setValue('# First input before policy');releasePolicy()");
  await wait('window.__MD2PDF_PREVIEW_READY__');
  assert.equal(await evaluate('mdEditor.getValue()'),'# First input before policy');
  await evaluate("window.frame=document.querySelector('#preview');frame.style.display='none';previewRequests.length=0;mdEditor.setValue('# Hidden old');mdEditor.setValue('# Hidden latest')");
  await sleep(650);
  assert.equal(await evaluate('previewRequests.length'),0);
  await evaluate("frame.style.removeProperty('display');document.dispatchEvent(new Event('md-window-layout'))");
  await wait('window.__MD2PDF_PREVIEW_READY__ && previewRequests.length>0');
  assert.deepEqual(await evaluate('previewRequests.map(r=>r.md)'),['# Hidden latest']);
  await evaluate("previewRequests.length=0;window.editAt=performance.now();mdEditor.setValue('# Next edit')");
  await wait('previewRequests.length===1');
  assert.ok(await evaluate('previewRequests[0].at-editAt>=170 && previewRequests[0].at-editAt<430'));
  console.log('PASS PERF-01/02/04: editing debounce; independent draft and policy startup; hidden renders coalesce');
} finally {
  await chrome.stop(); await app.close(); await rm(temp,{recursive:true,force:true});
}
