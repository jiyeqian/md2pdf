import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {cp,mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {Chrome,findChrome} from '../src/chrome.mjs';
import {render} from '../src/render.mjs';
import {createApp} from '../src/server.mjs';
import {buildStatic} from '../src/static-build.mjs';
import {startStaticServer} from '../src/static-server.mjs';
import {engineProbe} from './diagram-engine-probe.mjs';
const tmp=await mkdtemp(join(tmpdir(),'md2pdf-elk-check-'));
const out=process.env.MD2PDF_DIAGRAM_EVIDENCE?resolve(process.env.MD2PDF_DIAGRAM_EVIDENCE):tmp;await mkdir(out,{recursive:true});
const app=createApp();const c=new Chrome(findChrome(),tmp);let host,probe;const results={};
const original=await readFile(new URL('./fixtures/diagrams/b.md',import.meta.url),'utf8');
const variants={omit:original.replace('  layout: elk\n',''),dagre:original.replace('layout: elk','layout: dagre'),elk:original};
const tail='\x60\x60\x60mermaid\nflowchart LR\n  X[AFTER] --> Y[SURVIVED]\n\x60\x60\x60';
const ev=async expression=>{const x=await c.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(x.exceptionDetails)throw Error(x.exceptionDetails.exception?.description||x.exceptionDetails.text);return x.result.value;};
async function wait(expression,seconds=35){const t=Date.now();while(Date.now()-t<seconds*1000){try{if(await ev(expression))return;}catch{/* initial navigation */}await new Promise(r=>setTimeout(r,100));}throw Error('Timeout: '+expression);}
async function snapshot(){
 return ev('('+function(){
   const root=document.querySelector('.pagedjs_pages')||document,blocks=[...root.querySelectorAll('main pre.mermaid')].map(pre=>{
     const s=pre.querySelector('svg'),nodes=s?.querySelectorAll('g.node')||[],paths=s?[...s.querySelectorAll('g.edgePaths path')]:[];
     const ends=paths.filter(p=>{const id=getComputedStyle(p).markerEnd.match(/#([^")']+)/)?.[1];return id&&[...s.querySelectorAll('marker')].some(m=>m.id===id);}).length;
     return {nodes:nodes.length,edges:paths.length,ends,text:[...nodes].map(n=>n.querySelector('.nodeLabel')?.textContent).join(' '),caption:pre.closest('figure')?.querySelector('figcaption')?.textContent,error:pre.getAttribute('data-md2pdf-mermaid-failure'),message:pre.textContent.slice(0,130),fit:s?.hasAttribute('data-md2pdf-mermaid-fitted')};
   });
   return {blocks,layouts:window.__md2pdfMermaidLayouts||[],failures:window.__md2pdfMermaidFailures||[],fonts:document.fonts.status,
     ready:window.__md2pdfMermaidReady,paged:window.__md2pdfPagedReady,exportError:window.__md2pdfMermaidError,probe:window.__p1Injected||[]};
 }.toString()+')()');
}
function assertB(graph){assert.ok(graph,'Missing diagram');assert.equal(graph.nodes,8);assert.equal(graph.edges,11);assert.equal(graph.ends,7);for(const label of ['卫青','平阳公主','郑季'])assert.ok(graph.text.includes(label),graph.text);}
const completed=s=>s.layouts.filter(l=>l.status==='completed'&&l.engine==='elk');
async function printTest(label,doc,expected,{raw=false,shouldFail=false,mixed=false}={}){
 const filename=join(tmp,'print-source.html'),opts={waitMermaid:true,waitPaged:true,webSafe:!raw,footer:false,header:false};
 let error;try{
   let bytes;if(raw){await writeFile(filename,doc);bytes=await c.print(filename,opts);}else bytes=await c.printHtml(doc,opts);
   if(!shouldFail)await writeFile(join(out,label+'.pdf'),bytes);
 }catch(e){error=String(e.message);if(!shouldFail)throw e;}
 const s=await snapshot(),hits=probe.take(label);results[label]={...s,engineHits:hits,error};await writeFile(join(out,label+'.json'),JSON.stringify(results[label],null,2));
 if(shouldFail){
   assert.equal(s.failures.length,1,JSON.stringify(s));const f=s.failures[0];assert.equal(f.index,1);assert.match(f.requested,/elk/i);assert.match(f.message,/elk/i);assert.ok(f.reason?.length);
   assert.equal(s.blocks.length,2);assert.ok(s.blocks[0].error!==null);assert.ok(s.blocks[0].message.includes('ELK')||s.blocks[0].message.includes('elk'));
   assert.equal(s.blocks[1].nodes,2);assert.ok(s.blocks[1].text.includes('SURVIVED'));assert.equal(hits.filter(h=>h.engine==='elk').length,0);assert.equal(hits.filter(h=>h.engine==='dagre').length,1,'Only the later, valid Dagre graph may run');
   assert.equal(s.ready,true);assert.equal(s.paged,true);return;
 }
 assert.equal(s.ready,true);assert.equal(s.paged,true);assert.equal(s.fonts,'loaded');assert.deepEqual(s.failures,[]);
 assert.equal(hits.filter(h=>h.engine==='elk').length,expected==='elk'||mixed?1:0,label+' actual ELK algorithm invocations');
 assert.equal(hits.filter(h=>h.engine==='dagre').length,expected==='elk'?0:mixed?2:1,label+' actual Dagre invocations');
 assert.equal(completed(s).length,expected==='elk'||mixed?1:0,label+' actual ELK module completions');
 assert.equal(s.blocks.length,mixed?3:1);s.blocks.forEach(assertB);
 if(mixed){assert.equal(completed(s)[0].index,3);assert.equal(new Set(s.layouts.filter(x=>x.engine==='elk').map(x=>x.index)).size,1);}
 const pdf=execFileSync('pdftotext',['-layout',join(out,label+'.pdf'),'-'],{encoding:'utf8'}).replace(/\s/g,'');assert.match(pdf,/卫青/);assert.match(pdf,/平阳公主/);
}
const input=(mode)=>mode==='mixed'?[variants.omit,variants.dagre,variants.elk].join('\n\n'):variants[mode];
// In a test copy of an otherwise untouched preview, fail the trusted module's loader or render.
// Keep the normal registration, scheduling, diagnostics, following-graph and pagination paths.
function injectFailure(html,mode){
 const hook='window.__p1Injected=[];window.md2pdfMermaidElk=window.md2pdfMermaidElk.map(x=>x.name!=="elk"?x:{...x,loader:async(...args)=>{window.__p1Injected.push("loader");'+(mode==='loader'?'throw Error("fixture loader unavailable");':'const m=await x.loader(...args);return {...m,render:async()=>{window.__p1Injected.push("render");throw Error("fixture rendering interrupted")}};')+'}});';
 const tag=/<script\b[^>]*\bsrc="([^"]+)"[^>]*><\/script>/g;const vendor=html.matchAll(tag);let link;
 for(const m of vendor){
    const src=m[1];if(src.includes('/mermaid-elk/')){link=m;break;}
    if(src.startsWith('data:')&&src.includes(';base64,')){
       const data=Buffer.from(src.slice(src.indexOf(',')+1),'base64');if(data.includes(Buffer.from('md2pdfMermaidElk'))&&!data.includes(Buffer.from('md2pdfMermaidFailures'))){link=m;break;}
    }
 }
 assert.ok(link,'ELK asset missing from the generated HTML');
 const after=link.index+link[0].length;return html.slice(0,after)+'<script>'+hook+'</script>'+html.slice(after);
}
try{
 await c.start();await c.send('Runtime.enable');probe=await engineProbe(c);
 await new Promise((yes,no)=>app.server.once('error',no).listen(0,'127.0.0.1',yes));
 const {directory}=await buildStatic();host=await startStaticServer({directory,port:0});const server='http://127.0.0.1:'+app.server.address().port+'/',staticURL='http://127.0.0.1:'+host.address().port+'/';
 const post=async(path,md)=>{const r=await fetch(server+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({md})});assert.equal(r.status,200);return r;};
 const builtStatic=async(md,preview=true)=>{
   await c.send('Network.setBlockedURLs',{urls:[]});await c.send('Page.navigate',{url:staticURL+'runtime.mjs'});
   await wait('location.href==='+JSON.stringify(staticURL+'runtime.mjs')+'&&document.readyState==="complete"');
   return ev("import('./runtime.mjs').then(m=>m.renderDocument({md:"+JSON.stringify(md)+"},"+preview+")).then(r=>r.html)");
 };
 for(const mode of ['omit','dagre','elk','mixed']){
   const md=input(mode);
   await printTest('cli-source-'+mode,(await render(md,{pagedHtml:true})).pagedHtml,mode,{raw:true,mixed:mode==='mixed'});
   await printTest('server-preview-'+mode,(await(await post('api/render',md)).json()).html,mode,{mixed:mode==='mixed'});
   await printTest('static-preview-'+mode,await builtStatic(md),mode,{mixed:mode==='mixed'});
 }
 const indented=variants.elk.replace(/^(?!\x60\x60\x60)(?=.)/gm,'  ');await printTest('server-indented-elk',(await(await post('api/render',indented)).json()).html,'elk');
 await printTest('static-print-elk',await builtStatic(variants.elk,false),'elk');
 const source=join(tmp,'elk.md');await writeFile(source,variants.elk);const cli=join(out,'cli.pdf');execFileSync(process.execPath,['src/md2pdf.mjs',source,'-o',cli]);
 const download=join(out,'server-download.pdf');await writeFile(download,Buffer.from(await(await post('api/pdf',variants.elk)).arrayBuffer()));
 for(const file of [download,cli])assert.match(execFileSync('pdftotext',[file,'-'],{encoding:'utf8'}).replace(/\s/g,''),/卫青/);
 const failDoc=variants.elk+'\n\n'+tail;
 for(const kind of ['server','static'])for(const mode of ['loader','render']){
   const html=kind==='server'?(await(await post('api/render',failDoc)).json()).html:await builtStatic(failDoc);
   await printTest(kind+'-'+mode+'-failure',injectFailure(html,mode),'none',{shouldFail:true});
   const s=results[kind+'-'+mode+'-failure'];assert.ok(s.probe.includes(mode),'Fault injection must reach the real loader/renderer boundary');
 }
 // A real syntax error occurs before selecting a layout. Only the second valid graph may invoke a core.
 const brokenSource=variants.elk.replace('H["平阳侯"]','H["平阳侯"')+'\n\n'+tail;
 for(const kind of ['server','static']){
   const html=kind==='server'?(await(await post('api/render',brokenSource)).json()).html:await builtStatic(brokenSource);
   const label=kind+'-syntax-next';let printError;
   try{await c.printHtml(html,{waitPaged:true,waitMermaid:true,webSafe:true});}catch(e){printError=e.message;}
   const s=await snapshot(),hits=probe.take(label);results[label]={...s,engineHits:hits,printError};
   await writeFile(join(out,label+'.json'),JSON.stringify(results[label],null,2));
   assert.equal(s.failures.length,1);assert.match(s.failures[0].reason,/源码解析失败.*尚未执行布局/);assert.equal(s.failures[0].requested,null);assert.doesNotMatch(s.failures[0].message,/Dagre|dagre|ELK|elk/);assert.equal(s.failures[0].index,1);
   assert.equal(s.blocks.length,2);assert.equal(s.blocks[0].nodes,0);assert.equal(s.blocks[1].nodes,2);assert.ok(s.blocks[1].text.includes('SURVIVED'));
   assert.deepEqual(hits.map(h=>h.engine),['dagre']);assert.equal(s.ready,true);assert.equal(s.paged,true);
 }
 // Check the actual CLI with an unavailable local loader in an isolated runtime tree.
 const clone=join(tmp,'cli-failure');await mkdir(clone);for(const path of ['package.json','src','assets','vendor','web','templates'])await cp(path,join(clone,path),{recursive:true});
 const asset=join(clone,'vendor/mermaid-elk/mermaid-elk.min.js');assert.ok(existsSync(asset));await writeFile(asset,'window.md2pdfMermaidElk=[{name:"elk",loader:async()=>{throw Error("fixture CLI loader unavailable")}}];');
 const bad=join(tmp,'bad.md');await writeFile(bad,failDoc);const failed=spawnSync(process.execPath,[join(clone,'src/md2pdf.mjs'),bad,'-o',join(tmp,'bad.pdf')],{encoding:'utf8'});
 const stderr=failed.stderr+failed.stdout;await writeFile(join(out,'cli-failure.log'),stderr);assert.notEqual(failed.status,0);assert.match(stderr,/Mermaid 图块 1[：:].*请求 ELK.*未生成图表。无法加载 ELK 布局引擎。/);
 console.log('PASS actual Dagre/ELK, three layout modes, multiple charts, both previews and offline PDFs; loader/render/CLI failures');
}finally{
 await writeFile(join(out,'matrix.json'),JSON.stringify(results,null,2));if(probe)await probe.close().catch(()=>{});await c.stop();if(host)await new Promise(r=>host.close(r));await app.close();await rm(tmp,{recursive:true,force:true});
}
