import assert from 'node:assert/strict';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {Chrome,findChrome} from '../src/chrome.mjs';
import {render} from '../src/render.mjs';
import {createApp} from '../src/server.mjs';
import {buildStatic} from '../src/static-build.mjs';
import {startStaticServer} from '../src/static-server.mjs';

const tmp=await mkdtemp(join(tmpdir(),'md2pdf-dot-matrix-'));
const out=process.env.MD2PDF_DIAGRAM_EVIDENCE?resolve(process.env.MD2PDF_DIAGRAM_EVIDENCE):tmp;await mkdir(out,{recursive:true});
const root=new URL('./fixtures/diagrams/',import.meta.url),A=await readFile(new URL('a.md',root),'utf8'),B=await readFile(new URL('b.md',root),'utf8'),C=await readFile(new URL('c.md',root),'utf8'),mixed=await readFile(new URL('mixed.md',root),'utf8');
const tick='\x60',fence=(lang,s)=>tick.repeat(3)+lang+'\n'+s+'\n'+tick.repeat(3);
const nested=tick.repeat(4)+'markdown\n'+C+'\n'+tick.repeat(4);
const simple=s=>fence('dot','digraph { A[label="'+s+'"]; A -> B; }');
const bad=fence('dot','digraph { A -> }');
const ordinary=['# No diagram',nested,fence('text','digraph { A -> B; }')].join('\n\n');
const caption='图：同辈布局 {#fig:figure-2}';
const doc=['# 关系图验收','图：基础连线 {#fig:figure-1}',A,B,caption,C,nested,fence('text','ordinary-code'),'图中见 \\ref{fig:figure-2}。','P2-END'].join('\n\n');
const c=new Chrome(findChrome(),tmp);const app=createApp();let host;const results={};const smoke=process.argv.includes('--smoke');
const read=(expression)=>c.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true}).then(r=>{if(r.exceptionDetails)throw Error(r.exceptionDetails.exception?.description||r.exceptionDetails.text);return r.result.value;});
async function wait(exp){const t=Date.now();while(Date.now()-t<45000){try{if(await read(exp))return;}catch{/* navigation */}await new Promise(r=>setTimeout(r,70));}throw Error('Timeout: '+exp);}
function inspect(){
  const scope=document.querySelector('.pagedjs_pages')||document;
  const charts=[...scope.querySelectorAll('main pre.dot')].map(pre=>{
    const svg=pre.querySelector('svg');
    if(!svg)return {error:pre.getAttribute('data-md2pdf-dot-failure'),message:pre.textContent};
    const inv=svg.getScreenCTM().inverse();
    const box=elt=>{const b=elt.getBBox(),m=inv.multiply(elt.getScreenCTM()),corners=[[b.x,b.y],[b.x+b.width,b.y],[b.x,b.y+b.height],[b.x+b.width,b.y+b.height]].map(([x,y])=>new DOMPoint(x,y).matrixTransform(m));const xs=corners.map(p=>p.x),ys=corners.map(p=>p.y);return {left:Math.min(...xs),right:Math.max(...xs),top:Math.min(...ys),bottom:Math.max(...ys)};};
    const visible=el=>{const s=getComputedStyle(el);return s.display!=='none'&&s.visibility==='visible'&&+s.opacity>0&&(s.fill!=='none'||s.stroke!=='none');};
    const title=g=>g.querySelector('title')?.textContent;
    const nodes=[...svg.querySelectorAll('g.node')].map(g=>{
      const shape=g.querySelector('polygon,ellipse,rect,path'),text=g.querySelector('text'),body=box(shape),label=box(text);
      return {id:title(g),text:text.textContent,cx:(body.left+body.right)/2,cy:(body.top+body.bottom)/2,body,label};
    });
    const edges=[...svg.querySelectorAll('g.edge')].map(g=>({pair:title(g),arrow:[...g.querySelectorAll('polygon,polyline')].some(visible),dashed:getComputedStyle(g.querySelector('path')).strokeDasharray!=='none',label:[...svg.querySelectorAll('g.dot-edge-label')].find(l=>l.getAttribute('data-md2pdf-dot-edge')===g.getAttribute('data-md2pdf-dot-edge'))?.querySelector('text')?.textContent}));
    const labels=[...svg.querySelectorAll('g.node text,g.dot-edge-label text')].map(n=>({text:n.textContent,...box(n)}));
    const tagNames=[...new Set([...svg.querySelectorAll('*')].map(e=>e.localName))];
    const attributes=[...new Set([...svg.querySelectorAll('*')].flatMap(e=>[...e.attributes].map(a=>a.name)))];
    const links=[...svg.querySelectorAll('*')].flatMap(e=>[...e.attributes].filter(a=>a.localName==='href').map(a=>a.value));
    const page=pre.closest('.pagedjs_page_content')?.getBoundingClientRect(),r=svg.getBoundingClientRect();
    const view=svg.viewBox.baseVal;
    return {nodes,edges,labels,frontLayer:svg.querySelector('g.graph')?.lastElementChild?.classList.contains('dot-edge-labels'),halos:[...svg.querySelectorAll('g.dot-edge-label text')].map(n=>{const bg=n.previousElementSibling,bb=bg&&bg.hasAttribute('data-md2pdf-dot-label-background')?box(bg):null,b=box(n);return {order:n.getAttribute('paint-order'),stroke:n.getAttribute('stroke'),width:n.getAttribute('stroke-width'),covered:!!bb&&bb.left<=b.left&&bb.top<=b.top&&bb.right>=b.right&&bb.bottom>=b.bottom,backFill:bg&&getComputedStyle(bg).fill};}),tagNames,attributes,links,view:[view.x,view.y,view.width,view.height],
      caption:pre.closest('figure')?.querySelector('figcaption')?.textContent,cssSize:[r.width,r.height],
      clipped:!!page&&(r.left<page.left-1||r.right>page.right+1||r.top<page.top-1||r.bottom>page.bottom+1)};
  });
  return {charts,figures:[...scope.querySelectorAll('main figure')].map(f=>({id:f.id,caption:f.querySelector('figcaption')?.textContent||null,hasSvg:!!f.querySelector('svg'),page:f.closest('.pagedjs_page')?.dataset.pageNumber})),refs:[...scope.querySelectorAll('a.ref')].map(a=>[a.textContent,a.getAttribute('href')]),mermaid:scope.querySelectorAll('main pre.mermaid svg').length,code:[...scope.querySelectorAll('main pre code')].map(x=>x.textContent.slice(0,85)),failures:window.__md2pdfDotFailures||[],workers:window.__p2WorkerEvents||[],ready:window.__md2pdfDotReady,fonts:document.fonts.status,paged:window.__md2pdfPagedReady};
}
const validPairs={'Z->Q':true,'W->C':true,'W->Q':true,'W->F':true,'Z->W':false,'C->Q':false,'Q->F':false};
function verify(graph){
  assert.equal(graph.nodes.length,5);assert.equal(graph.edges.length,7);assert.equal(graph.labels.length,12,'5 node + 7 edge labels, each painted once');assert.ok(graph.frontLayer,'All relationship labels must paint above all edge curves');assert.equal(graph.halos.length,7);for(const h of graph.halos){assert.ok(h.covered&&h.backFill&&h.backFill!=='none','actual label backing must cover its measured glyph bounds');}
  const ns=Object.fromEntries(graph.nodes.map(n=>[n.id,n])),e=Object.fromEntries(graph.edges.map(v=>[v.pair,v]));
  for(const [i,t] of Object.entries({Z:'郑季',W:'卫媪',C:'卫长子',Q:'卫青',F:'卫子夫'})){assert.equal(ns[i].text,t);const {label:l,body:b}=ns[i];assert.ok(l.left>=b.left-1&&l.right<=b.right+1&&l.top>=b.top-1&&l.bottom<=b.bottom+1,i+' Chinese label outside its shape');}
  for(const row of [['Z','W'],['C','Q','F']]){const ys=row.map(i=>ns[i].cy);assert.ok(Math.max(...ys)-Math.min(...ys)<=1,'rank same (SVG user units): '+JSON.stringify(ys));}
  assert.ok(Math.max(ns.Z.cy,ns.W.cy)<Math.min(ns.C.cy,ns.Q.cy,ns.F.cy));
  for(const [k,v] of Object.entries(validPairs))assert.equal(e[k]?.arrow,v,k+' actual arrowhead');assert.ok(e['Z->W'].dashed);for(const [key,text] of Object.entries({'Z->Q':'父亲','W->C':'母亲','W->Q':'母亲','W->F':'母亲','Z->W':'私通','C->Q':'同母兄弟','Q->F':'姐弟'}))assert.equal(e[key].label,text,'edge-label association '+key);
  for(const [i,x] of graph.labels.entries())for(const y of graph.labels.slice(i+1)){const w=Math.min(x.right,y.right)-Math.max(x.left,y.left),h=Math.min(x.bottom,y.bottom)-Math.max(x.top,y.top);assert.ok(w<=1||h<=1,'overlapping labels '+x.text+' / '+y.text+': '+w+' x '+h);}
  assert.equal(graph.clipped,false);assert.ok(graph.cssSize.every(x=>x>1));
  assert.ok(!graph.tagNames.some(n=>['script','foreignObject','a','image','iframe','use','animate','style'].includes(n)));assert.ok(!graph.attributes.some(n=>/^on/i.test(n)));assert.ok(graph.links.every(x=>x.startsWith('#')));
}
function pdfText(file,ending){const pages=execFileSync('pdftotext',['-layout',file,'-'],{encoding:'utf8'}).replace(/\f$/,'').split('\f').map(s=>s.replace(/\s/g,''));const text=pages.join('');for(const t of ['郑季','卫媪','卫长子','卫青','卫子夫','同母兄弟','父亲'])assert.ok(text.includes(t),'PDF missing '+t);if(ending)assert.ok(text.includes('P2-END'));for(const page of pages)assert.ok(page.replace(/[0-9/]+$/,'').length>0,'blank PDF page');return pages.length;}
const errorDoc=(src)=>['# Error isolation',src,simple('SURVIVED')].join('\n\n');
async function capture(name,html,{raw=false,kind='c',workerMode}={}){
 const started=performance.now();if(workerMode)html=html.replace(/<head(?:\s[^>]*)?>/,m=>m+'<script>('+function(mode){
   const Native=window.Worker,events=window.__p2WorkerEvents=[];let total=0;
   class ProbeWorker extends Native{
     constructor(url,opts){const n=++total;
       // A live but idle worker deliberately holds the first reply; use a benign delayed message,
       // not a CPU loop. The product must call the native terminate(), then run C in a new worker.
       const stub=n===1&&mode==='timeout',target=stub?URL.createObjectURL(new Blob(['onmessage=()=>setTimeout(()=>postMessage({probe:"late"}),60000)'],{type:'text/javascript'})):url;
       super(target,opts);this.ordinal=n;this.stub=stub?target:null;events.push({n,op:'new',stub});}
     postMessage(...args){events.push({n:this.ordinal,op:'send'});return super.postMessage(...args);}
     terminate(){events.push({n:this.ordinal,op:'terminate'});if(this.stub)URL.revokeObjectURL(this.stub);return super.terminate();}
   }window.Worker=ProbeWorker;
 }.toString()+')('+JSON.stringify(workerMode)+');</script>');
 const file=join(out,name+'.pdf'),source=join(tmp,'render-source.html');let bytes,failure;
 const opts={waitPaged:true,waitDot:kind!=='plain',waitMermaid:kind==='mixed',webSafe:!raw,footer:false,header:false};
 try{if(raw){await writeFile(source,html);bytes=await c.print(source,opts);}else bytes=await c.printHtml(html,opts);}catch(e){failure=e.message;if(!['error','timeout'].includes(kind))throw e;}
 if(bytes)await writeFile(file,bytes);
 const state=await read('('+inspect.toString()+')()');results[name]={ms:Math.round(performance.now()-started),...state,printError:failure};
 await writeFile(join(out,name+'.json'),JSON.stringify(results[name],null,2));
 if(kind==='plain'){
  assert.equal(state.charts.length,0);assert.ok(state.code.some(s=>s.includes('digraph')));assert.ok(!html.includes('graphviz-worker.min.js'));
  assert.ok(!html.includes('md2pdfGraphvizWorkerSource'));return;
 }
 if(kind==='error'||kind==='timeout'){assert.equal(state.failures.length,1);assert.equal(state.failures[0].index,1);assert.equal(state.ready,true);assert.equal(state.paged,true);assert.equal(state.charts.length,2);
  assert.ok(state.charts[0].error!==null);assert.match(state.charts[0].message,/DOT 图块 1/);assert.equal(state.charts[1].nodes[0].text,'SURVIVED');
  if(kind==='timeout'){assert.ok(state.workers.some(x=>x.n===1&&x.stub));assert.ok(state.workers.some(x=>x.n===1&&x.op==='terminate'));assert.ok(state.workers.some(x=>x.n===2&&x.op==='send'));assert.match(state.charts[0].message,/超时/);}
  return;
 }
 assert.equal(state.ready,true);assert.equal(state.fonts,'loaded');assert.equal(state.paged,true);assert.deepEqual(state.failures,[]);
 assert.equal(state.charts.length,1);assert.equal(state.mermaid,kind==='mixed'?2:0);verify(state.charts[0]);
 if(kind==='mixed'){assert.match(state.charts[0].caption,/图\s*2[：:]?\s*同辈布局/);assert.ok(state.code.some(s=>s.includes('ordinary-code')));assert.ok(state.code.some(s=>s.includes('digraph Family')));}
 await writeFile(file,bytes);results[name].pages=pdfText(file,kind==='mixed');const svg=await read("(document.querySelector('.pagedjs_pages')||document).querySelector('pre.dot svg').outerHTML");await writeFile(join(out,name+'.svg'),svg);
 await writeFile(join(out,name+'.png'),Buffer.from((await c.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true})).data,'base64'));
}
try{
 await c.start();await c.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
 await new Promise((yes,no)=>app.server.once('error',no).listen(0,'127.0.0.1',yes));
 const {directory}=await buildStatic();host=await startStaticServer({directory,port:0});const serverURL='http://127.0.0.1:'+app.server.address().port+'/',staticURL='http://127.0.0.1:'+host.address().port+'/';
 const post=async(path,md)=>fetch(serverURL+path,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({md})});
 const serverHtml=async(md)=>(await(await post('api/render',md)).json()).html;
 const staticHtml=async(md,preview)=>{await c.send('Network.setBlockedURLs',{urls:[]});await c.send('Page.navigate',{url:staticURL+'runtime.mjs'});await wait('location.href==='+JSON.stringify(staticURL+'runtime.mjs')+'&&document.readyState==="complete"');return read("import('./runtime.mjs').then(m=>m.renderDocument({md:"+JSON.stringify(md)+"},"+preview+")).then(r=>r.html)");};
 if(smoke){
   await capture('smoke-c',await serverHtml(C));await capture('smoke-syntax-next',await serverHtml(errorDoc(bad)),{kind:'error'});await capture('smoke-timeout-next',await serverHtml(errorDoc(simple('FIRST'))),{kind:'timeout',workerMode:'timeout'});console.log('PASS compact C / recovery / native worker termination');
 }else{
 for(const [name,md] of [['c',C],['mixed',doc],['plain',ordinary]]){
   await capture('cli-source-'+name,(await render(md,{pagedHtml:true})).pagedHtml,{raw:true,kind:name});
   await capture('server-preview-'+name,await serverHtml(md),{kind:name});
   await capture('static-preview-'+name,await staticHtml(md,true),{kind:name});
 }
 await capture('static-print-c',await staticHtml(C,false));const download=await post('api/pdf',C);assert.equal(download.status,200);const serverFile=join(out,'server-download.pdf');await writeFile(serverFile,Buffer.from(await download.arrayBuffer()));pdfText(serverFile);
 for(const [name,md] of [['c',C],['mixed',mixed],['bad',errorDoc(bad)]]){
   const src=join(tmp,name+'.md'),pdf=join(out,'cli-'+name+'.pdf');await writeFile(src,md);
   const run=spawnSync(process.execPath,['src/md2pdf.mjs',src,'-o',pdf],{encoding:'utf8'});if(name==='bad'){assert.notEqual(run.status,0);assert.match(run.stderr,/DOT 图块 1/);await writeFile(join(out,'cli-failure.log'),run.stderr);}else{assert.equal(run.status,0,run.stderr);pdfText(pdf);}
 }
 const example=join(out,'cli-public-example.pdf');
 execFileSync(process.execPath,['src/md2pdf.mjs','examples/diagrams.md','-o',example],{stdio:'pipe'});pdfText(example);
 await capture('server-syntax-next',await serverHtml(errorDoc(bad)),{kind:'error'});
 await capture('static-syntax-next',await staticHtml(errorDoc(bad),true),{kind:'error'});
 await capture('hard-timeout-next',await serverHtml(errorDoc(simple('FIRST'))),{kind:'timeout',workerMode:'timeout'});
 console.log('PASS: normalized C ranks, arrows and labels; three entry points/real PDFs; mixed/nested source, pagination, invalid DOT and hard Worker termination');
 }
}finally{await writeFile(join(out,'dot-matrix.json'),JSON.stringify(results,null,2));await c.stop();if(host)await new Promise(r=>host.close(r));await app.close();await rm(tmp,{recursive:true,force:true});}
