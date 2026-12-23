// Usage: node tests/diagram-first-chart-benchmark.mjs [evidence-directory]
import {createHash} from 'node:crypto';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Chrome,findChrome} from '../src/chrome.mjs';
import {render} from '../src/render.mjs';
import {webDocument} from '../src/server.mjs';
const tmp=await mkdtemp(join(tmpdir(),'md2pdf-first-diagram-'));let chrome;
const b=await readFile(new URL('./fixtures/diagrams/b.md',import.meta.url),'utf8');
const result={measurement:'Synthetic B, new Chrome profile, first embedded preview parser -> chart ready (not network, excludes pagination/printing); cold then same-profile repeats.',entries:{}};
try{
 for(const [name,doc] of [['default',b.replace('  layout: elk\n','')],['elk',b]]){
   chrome=new Chrome(findChrome(),tmp);await chrome.start();
   const rendered=await render(doc,{pagedHtml:true}),page=await webDocument(rendered.pagedHtml,false,rendered.type);
   const hook="<script>window.diagramClock={start:performance.now()};let diagramReady;Object.defineProperty(window,'__md2pdfMermaidReady',{configurable:true,get(){return diagramReady},set(v){diagramReady=v;if(v===true)diagramClock.elapsed=performance.now()-diagramClock.start}});</script>";
   const html=page.replace(/<head(?:\s[^>]*)?>/,h=>h+hook);const samples=[];
   for(let i=0;i<3;i++){await chrome.printHtml(html,{webSafe:true,waitMermaid:true,waitPaged:true});const r=await chrome.send('Runtime.evaluate',{expression:'window.diagramClock.elapsed',returnByValue:true});if(!Number.isFinite(r.result.value)||r.result.value<=0)throw Error('First-chart timing hook did not observe actual readiness');samples.push(r.result.value);}
   result.entries[name]={htmlBytes:Buffer.byteLength(page),firstMs:samples[0],repeatMs:samples.slice(1)};await chrome.stop();chrome=null;
 }
 for(const [name,path] of [['mermaid','../vendor/mermaid/mermaid.min.js'],['elk','../vendor/mermaid-elk/mermaid-elk.min.js']]){
  try{const bytes=await readFile(new URL(path,import.meta.url));result[name]={bytes:bytes.length,sha256:createHash('sha256').update(bytes).digest('hex')};}catch(e){if(e.code!=='ENOENT')throw e;}
 }
 console.log(JSON.stringify(result,null,2));if(process.argv[2]){await mkdir(process.argv[2],{recursive:true});await writeFile(join(process.argv[2],'benchmark.json'),JSON.stringify(result,null,2));}
}finally{await chrome?.stop();await rm(tmp,{recursive:true,force:true});}
