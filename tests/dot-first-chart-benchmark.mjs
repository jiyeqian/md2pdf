import {createHash} from 'node:crypto';
import {gzipSync} from 'node:zlib';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Chrome,findChrome} from '../src/chrome.mjs';
import {render} from '../src/render.mjs';
import {webDocument} from '../src/server.mjs';
const fixture=await readFile(new URL('./fixtures/diagrams/c.md',import.meta.url),'utf8'),tmp=await mkdtemp(join(tmpdir(),'md2pdf-dot-bench-'));let chrome;
const result={measurement:'One new profile per input, head parser to actual DOT-ready (plain/baseline: DOM ready only); two new documents in same profile. No network or PDF time included.',samples:{}};
try{
 for(const [name,input] of [['ordinary','# Plain\n\nordinary'],['c',fixture]]){
  const r=await render(input,{pagedHtml:true}),html=await webDocument(r.pagedHtml,false,r.type);chrome=new Chrome(findChrome(),tmp);await chrome.start();
  const tracked=html.includes('__md2pdfDotReady')&&html.includes('class="dot"');
  const hook="<script>window.dTime={start:performance.now()};let ready;Object.defineProperty(window,'__md2pdfDotReady',{configurable:true,get(){return ready},set(v){ready=v;if(v===true)dTime.elapsed=performance.now()-dTime.start}});document.addEventListener('DOMContentLoaded',()=>{dTime.dom=performance.now()-dTime.start});</script>";
  const doc=html.replace(/<head(?:\s[^>]*)?>/,m=>m+hook),times=[];
  for(let i=0;i<3;i++){await chrome.printHtml(doc,{webSafe:true,waitDot:tracked,waitPaged:true});const x=await chrome.send('Runtime.evaluate',{expression:'({clock:dTime,real:!!document.querySelector("pre.dot svg")})',returnByValue:true});if(tracked!==x.result.value.real)throw Error('DOT timing did not match real SVG');const v=x.result.value.clock[tracked?'elapsed':'dom'];if(!Number.isFinite(v)||v<=0)throw Error('Missing timing');times.push(v);}
  result.samples[name]={measures:tracked?'DOT-ready':'DOM-ready only',htmlBytes:Buffer.byteLength(html),firstMs:times[0],repeatMs:times.slice(1)};await chrome.stop();chrome=null;
 }
 try{const data=await readFile(new URL('../vendor/graphviz/graphviz-worker.min.js',import.meta.url));result.worker={bytes:data.length,gzipBytes:gzipSync(data).length,sha256:createHash('sha256').update(data).digest('hex')};}catch(e){if(e.code!=='ENOENT')throw e;}
 console.log(JSON.stringify(result,null,2));if(process.argv[2]){await mkdir(process.argv[2],{recursive:true});await writeFile(join(process.argv[2],'dot-benchmark.json'),JSON.stringify(result,null,2));}
}finally{await chrome?.stop();await rm(tmp,{recursive:true,force:true});}
