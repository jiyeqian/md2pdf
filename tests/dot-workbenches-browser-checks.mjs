import assert from 'node:assert/strict';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {Chrome,findChrome} from '../src/chrome.mjs';
import {createApp} from '../src/server.mjs';
import {buildStatic} from '../src/static-build.mjs';
import {startStaticServer} from '../src/static-server.mjs';
const tmp=await mkdtemp(join(tmpdir(),'md2pdf-dot-workbenches-')),out=process.env.MD2PDF_DIAGRAM_EVIDENCE?resolve(process.env.MD2PDF_DIAGRAM_EVIDENCE):tmp;await mkdir(out,{recursive:true});
const server=createApp();let host;const result={};
const fixture=await readFile(new URL('./fixtures/diagrams/c.md',import.meta.url),'utf8'),fence=x=>'\x60\x60\x60dot\n'+x+'\n\x60\x60\x60';
async function ui(name,port){
 const url='http://127.0.0.1:'+port+'/',c=new Chrome(findChrome(),tmp),denied=[],requests=[];
 const ev=async expression=>{const {result:r,exceptionDetails:e}=await c.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(e)throw Error(e.exception?.description||e.text);return r.value;};
 const wait=async(expr,seconds=65)=>{const t=Date.now();while(Date.now()-t<seconds*1000){try{if(await ev(expr))return;}catch{/* navigation */}await sleep(100);}throw Error(name+' timeout: '+expr+'; '+JSON.stringify(await ev('({status:document.querySelector("#status")?.textContent,level:document.querySelector("#status")?.dataset.level,events:window.dotEvents,offline:window.dotOffline})')));};
 const edit=async text=>ev('mdEditor.setValue('+JSON.stringify(text)+');document.querySelector("#markdown").dispatchEvent(new Event("input",{bubbles:true}));void 0;');
 const ready=id=>"document.querySelector('#preview').srcdoc.includes("+JSON.stringify(id)+") && window.__MD2PDF_PREVIEW_READY__";
 const settle=async(id)=>wait(ready(id)+" && document.querySelector('#status')?.textContent.includes('预览排版完成')");
 try{
  await c.start();await c.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  c.ws.addEventListener('message',e=>{const m=JSON.parse(e.data);if(m.method!=='Fetch.requestPaused')return;const x=m.params,u=new URL(x.request.url),allowed=u.protocol==='http:'&&u.hostname==='127.0.0.1'&&u.port===String(port);requests.push(u.pathname);if(!allowed)denied.push(u.protocol+'//'+u.host+u.pathname);void c.send(allowed?'Fetch.continueRequest':'Fetch.failRequest',allowed?{requestId:x.requestId}:{requestId:x.requestId,errorReason:'BlockedByClient'}).catch(()=>{});});
  await c.send('Fetch.enable',{patterns:['http://*','https://*','file://*'].map(urlPattern=>({urlPattern}))});
  await c.send('Page.addScriptToEvaluateOnNewDocument',{source:`if(window.top===window){window.dotEvents=[];window.addEventListener('md2pdf-offline-ready',e=>window.dotOffline=!!e.detail?.ready);window.addEventListener('message',e=>{if(e.source===document.querySelector('#preview')?.contentWindow&&e.data?.type==='md2pdf-ready')dotEvents.push({failures:e.data.diagramFailures||[],at:performance.now()})});}`});
  await c.send('Page.navigate',{url});await wait('window.mdEditor&&window.__MD2PDF_APP_READY__');
  await ev("window.dotHistory=[];const publish=mdMessages.publish.bind(mdMessages);mdMessages.publish=(entry)=>{if(entry.level==='warning')window.dotHistory.push({text:entry.text,level:entry.level});return publish(entry);};void 0;");
  await edit('# P2-FIRST\n\n'+fixture);await settle('P2-FIRST');const first=await ev("document.querySelector('#status').textContent");
  // Benign reserved/nonexistent test targets only; there is no private data to read or endpoint to contact.
  // The document policy must not issue these requests. It may reject the input or strip the references.
  const external=fence('digraph { A [label="diagram",image="https://example.invalid/md2pdf-no-network.png",URL="https://example.invalid/guide"]; B [image="file:///md2pdf-synthetic-nonexistent.png"]; A -> B; }');
  await edit('# P2-RESOURCES\n\n'+external+'\n\n'+fixture);await wait(ready('P2-RESOURCES')+"&&dotEvents.length>0");await sleep(350);
  await edit('# P2-BAD\n\n'+fence('digraph { A -> }')+'\n\n'+fixture);
  await wait(ready('P2-BAD')+" && dotEvents.some(e=>e.failures?.some(f=>f.includes('DOT 图块 1'))) && document.querySelector('#status')?.dataset.level==='warning'");
  const failure=await ev("({status:document.querySelector('#status').textContent,level:document.querySelector('#status').dataset.level,details:dotEvents.filter(e=>e.failures?.some(f=>f.includes('DOT 图块 1'))).at(-1).failures,history:dotHistory.slice()})");assert.ok(failure.history.some(v=>v.level==='warning'&&v.text===failure.status));
  await writeFile(join(out,name+'-dot-failure.png'),Buffer.from((await c.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
  let offline=false;if(name==='static'){await wait('window.dotOffline===true');await c.send('Network.enable');await c.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});offline=true;}
  await edit('# P2-OLDER\n\n'+fixture);await edit('# P2-RECOVERED\n\n'+fixture);await settle('P2-RECOVERED');
  assert.ok(await ev("mdEditor.getValue().startsWith('# P2-RECOVERED') && !document.querySelector('#preview').srcdoc.includes('P2-OLDER')"));
  await writeFile(join(out,name+'-dot-recovered.png'),Buffer.from((await c.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
  assert.equal(denied.length,0,'unexpected external / local-file request: '+denied.join(', '));return {first,failure,recovered:await ev("document.querySelector('#status').textContent"),offline,denied,assetRequests:requests.filter(u=>u.includes('graphviz')&&u.endsWith('.js')).length};
 }finally{await c.stop();}
}
try{await new Promise((ok,no)=>server.server.once('error',no).listen(Number(process.env.MD2PDF_DIAGRAM_SERVER_PORT)||0,'127.0.0.1',ok));const {directory}=await buildStatic();host=await startStaticServer({directory,port:Number(process.env.MD2PDF_DIAGRAM_STATIC_PORT)||0});
 for(const [name,port] of [['server',server.server.address().port],['static',host.address().port]])result[name]=await ui(name,port);console.log('PASS actual DOT workbenches, observable warnings, recovery, network isolation and offline static',result);
}finally{await writeFile(join(out,'dot-workbenches.json'),JSON.stringify(result,null,2));if(host)await new Promise(r=>host.close(r));await server.close();await rm(tmp,{recursive:true,force:true});}
