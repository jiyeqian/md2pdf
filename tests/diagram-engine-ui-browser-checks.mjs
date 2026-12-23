import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {Chrome,findChrome} from '../src/chrome.mjs';
import {createApp} from '../src/server.mjs';
import {buildStatic} from '../src/static-build.mjs';
import {startStaticServer} from '../src/static-server.mjs';
const tmp=await mkdtemp(join(tmpdir(),'md2pdf-elk-ui-')),out=process.env.MD2PDF_DIAGRAM_EVIDENCE?resolve(process.env.MD2PDF_DIAGRAM_EVIDENCE):tmp;await mkdir(out,{recursive:true});
const server=createApp();let host;const result={};
const B=await readFile(new URL('./fixtures/diagrams/b.md',import.meta.url),'utf8'),tail='\x60\x60\x60mermaid\nflowchart LR\n X[Next]-->Y[Diagram]\n\x60\x60\x60';
const srcEnd=(await readFile(new URL('../vendor/mermaid-elk/mermaid-elk.min.js',import.meta.url))).toString('base64').slice(-120)+'"></script>';
const hook=(mode)=>'<script>const original=window.md2pdfMermaidElk;window.md2pdfMermaidElk=original.map(v=>v.name!=="elk"?v:{...v,loader:async(...args)=>{const m=await v.loader(...args);return {...m,render:async(...a)=>{parent.postMessage({type:"p1-fault-entry",mode:'+JSON.stringify(mode)+'},"*");'+(mode==='hold'?'await new Promise(r=>setTimeout(r,3000));':'throw Error("fixture interrupted real ELK module");')+'return m.render(...a);}};}});</script>';
async function ui(name,port){
 const url='http://127.0.0.1:'+port+'/',c=new Chrome(findChrome(),tmp);const blocked=[];
 const ev=async expression=>{const {result:r,exceptionDetails:e}=await c.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(e)throw Error(e.exception?.description||e.text);return r.value;};
 const wait=async(expr,seconds=40)=>{const t=Date.now();while(Date.now()-t<seconds*1000){try{if(await ev(expr))return;}catch{/* navigation */}await sleep(90);}throw Error(name+' timeout: '+expr+'; '+JSON.stringify(await ev('({status:document.querySelector("#status")?.textContent,offline:window.p1Offline,events:window.p1Events,cache:typeof caches,ready:window.__MD2PDF_PREVIEW_READY__})')));};
 const edit=async(text)=>ev('mdEditor.setValue('+JSON.stringify(text)+');document.querySelector("#markdown").dispatchEvent(new Event("input",{bubbles:true}));');
 try{
   await c.start();const send=c.send.bind(c);c.send=async(method,params)=>{try{return await send(method,params);}catch(e){throw Error(method+' for '+name+': '+e.message,{cause:e});}};await c.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
   c.ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.method!=='Fetch.requestPaused')return;const x=m.params;const u=new URL(x.request.url);const allowed=u.hostname==='127.0.0.1'&&u.port===String(port);if(!allowed)blocked.push(u.origin);void c.send(allowed?'Fetch.continueRequest':'Fetch.failRequest',allowed?{requestId:x.requestId}:{requestId:x.requestId,errorReason:'BlockedByClient'}).catch(()=>{});});
   await c.send('Fetch.enable',{patterns:[{urlPattern:'http://*'},{urlPattern:'https://*'}]});
   await c.send('Page.addScriptToEvaluateOnNewDocument',{source:`if(window.top===window){window.p1Events=[];window.addEventListener('md2pdf-offline-ready',e=>window.p1Offline=!!e.detail?.ready);window.addEventListener('message',e=>{if(e.source!==document.querySelector('#preview')?.contentWindow)return;let d=e.data;if(d?.type==='md2pdf-ready'||d?.type==='p1-fault-entry')p1Events.push({type:d.type,mode:d.mode,failures:d.diagramFailures||[]});});}`});
   await c.send('Page.navigate',{url});await wait('window.mdEditor&&window.__MD2PDF_APP_READY__');
   await ev("window.p1History=[];const publish=mdMessages.publish.bind(mdMessages);mdMessages.publish=(entry)=>{if(entry.text==='Mermaid 图未加载。')window.p1History.push({text:entry.text,level:entry.level});return publish(entry);};void 0;");
   // Keep the opaque-origin iframe sandbox intact. Only for flagged test documents, insert a
   // deterministic delay/failure after the real local asset and before normal module registration.
   await ev(`const d=Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype,'srcdoc');Object.defineProperty(HTMLIFrameElement.prototype,'srcdoc',{...d,set(v){const tail=${JSON.stringify(srcEnd)};if(this.id==='preview'&&v.includes(tail)){if(v.includes('P1-HOLD'))v=v.replace(tail,()=>tail+${JSON.stringify(hook('hold'))});else if(v.includes('P1-FAIL'))v=v.replace(tail,()=>tail+${JSON.stringify(hook('fail'))});}d.set.call(this,v);}});void 0;`);
   // First edit starts genuine ELK and is intentionally suspended; a different document wins.
   await edit('# P1-HOLD\n\n'+B);await wait("p1Events.some(e=>e.mode==='hold')");
   await edit('# P1-NEWEST\n\n'+B);await wait("document.querySelector('#preview').srcdoc.includes('P1-NEWEST')&&window.__MD2PDF_PREVIEW_READY__&&document.querySelector('#status')?.textContent.includes('预览排版完成')");
   await sleep(3200);
   assert.ok(await ev("mdEditor.getValue().startsWith('# P1-NEWEST') && document.querySelector('#preview').srcdoc.includes('P1-NEWEST')&&!document.querySelector('#preview').srcdoc.includes('P1-HOLD')"));
   // The failure should be visible in the real workbench; the later good diagram is covered by
   // the independent in-document SVG test, not inferred from this status string.
   await edit('# P1-FAIL\n\n'+B+'\n\n'+tail);await wait("p1Events.some(e=>e.mode==='fail')&&p1Events.some(e=>e.failures?.some(m=>m.includes('ELK')))&&document.querySelector('#status')?.textContent.includes('Mermaid 图未加载')");
   const failure=await ev("({status:document.querySelector('#status').textContent,level:document.querySelector('#status').dataset.level,history:window.p1History,details:p1Events.find(e=>e.failures?.length)?.failures})");assert.match(failure.details[0],/图块 1.*ELK.*未生成/);assert.equal(failure.level,'warning');assert.ok(failure.history.some(e=>e.level==='warning'),'Message Center must receive the warning');
   await writeFile(join(out,name+'-failure-ui.png'),Buffer.from((await c.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
   // Malformed ordinary source, not an injected module fault. Preserve the good following graph.
   await ev('window.p1Events=[];void 0');
   const invalid=B.replace('H["平阳侯"]','H["平阳侯"');
   await edit('# P1-SYNTAX\n\n'+invalid+'\n\n'+tail);
   await wait("document.querySelector('#preview').srcdoc.includes('P1-SYNTAX') && p1Events.some(e=>e.failures?.some(m=>m.includes('源码解析失败，尚未执行布局'))) && document.querySelector('#status').textContent.includes('Mermaid 图未加载')");
   const syntax=await ev("p1Events.find(e=>e.failures?.some(m=>m.includes('源码解析失败，尚未执行布局'))).failures");
   assert.equal(syntax.length,1);assert.match(syntax[0],/图块 1/);
   await ev('window.p1Events=[];void 0');
   let offline=false;if(name==='static'){
     await wait('window.p1Offline===true',65);await c.send('Network.enable');
     // Complete bundle already cached on localhost. Disable *all* network, including that host.
     await c.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});offline=true;
   }
   await edit('# P1-RECOVERY\n\n'+B);await wait("document.querySelector('#preview').srcdoc.includes('P1-RECOVERY')&&window.__MD2PDF_PREVIEW_READY__&&document.querySelector('#status')?.textContent.includes('预览排版完成')");
   await wait("p1Events.some(e=>e.type==='md2pdf-ready' && e.failures?.length===0)");
   const recovery=await ev("document.querySelector('#status').textContent");
   await writeFile(join(out,name+'-recovery-ui.png'),Buffer.from((await c.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
   assert.deepEqual(blocked,[],'External network request attempted by actual app');
   return {delayedActualELK:true,latestEditorAndPreviewPreserved:true,failure,syntax,recovery,staticOffline:offline,externalRequests:blocked};
 }finally{await c.stop();}
}
try{
 await new Promise((yes,no)=>server.server.once('error',no).listen(Number(process.env.MD2PDF_DIAGRAM_SERVER_PORT)||0,'127.0.0.1',yes));
 const {directory}=await buildStatic();host=await startStaticServer({directory,port:Number(process.env.MD2PDF_DIAGRAM_STATIC_PORT)||0});
 for(const [name,port] of [['server',server.server.address().port],['static',host.address().port]])result[name]=await ui(name,port);
 console.log('PASS actual workbench stale ELK, visible failure and repair; static post-cache airplane mode',result);
}finally{await writeFile(join(out,'workbenches.json'),JSON.stringify(result,null,2));if(host)await new Promise(r=>host.close(r));await server.close();await rm(tmp,{recursive:true,force:true});}
