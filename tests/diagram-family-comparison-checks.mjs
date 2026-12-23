// Run from repository root. The comparison uses original fixture B, not the five-node DOT smoke test.
// Browser screenshots are cropped from the real paged SVG; the sheet uses one common CSS-pixel scale.
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,rm} from 'node:fs/promises';
import {execFileSync} from 'node:child_process';
import {tmpdir} from 'node:os';
import {resolve,join} from 'node:path';
import {Chrome,findChrome} from '../src/chrome.mjs';
import {createApp} from '../src/server.mjs';
import {engineProbe} from './diagram-engine-probe.mjs';

const dir=new URL('./fixtures/diagrams/',import.meta.url);
const elk=await readFile(new URL('b.md',dir),'utf8');
const dot=await readFile(new URL('family-full.dot.md',dir),'utf8');
const sources={dagre:elk.replace('  layout: elk','  layout: dagre'),elk,dot};
const names={H:'平阳侯',P:'平阳公主',E:'汉武帝',Z:'郑季',W:'卫媪',Q:'卫青',F:'卫子夫',C:'卫长子'};
const links=[['H','W','妾',0],['Z','H','供职于',1],['Z','W','私通',0],['Z','Q','父亲',1],['W','Q','母亲',1],['W','F','母亲',1],['W','C','母亲',1],['C','Q','同母兄弟',0],['F','Q','姐弟',0],['F','P','侍奉于府中',1],['E','F','宠幸',1]];
const allText=[...Object.values(names),...new Set(links.map(l=>l[2]))];
const tmp=await mkdtemp(join(tmpdir(),'md2pdf-family-'));
const out=process.env.MD2PDF_DIAGRAM_EVIDENCE?resolve(process.env.MD2PDF_DIAGRAM_EVIDENCE):tmp;
await mkdir(out,{recursive:true}); const app=createApp(),c=new Chrome(findChrome(),tmp);
const results={}; let probe;
const ev=async expression=>{const v=await c.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});if(v.exceptionDetails)throw Error(v.exceptionDetails.exception?.description||v.exceptionDetails.text);return v.result.value;};
function inspect(mode){
 const pre=document.querySelector('.pagedjs_pages main pre.'+(mode==='dot'?'dot':'mermaid')),s=pre.querySelector('svg'),v=s.viewBox.baseVal;
 const rect=el=>{const r=el.getBoundingClientRect();return {x:r.x+scrollX,y:r.y+scrollY,width:r.width,height:r.height};};
 const box=el=>{const r=el.getBoundingClientRect(),m=s.getScreenCTM().inverse(),tl=new DOMPoint(r.left,r.top).matrixTransform(m),br=new DOMPoint(r.right,r.bottom).matrixTransform(m);return {x:tl.x,y:tl.y,width:br.x-tl.x,height:br.y-tl.y};};
 const mid=b=>[b.x+b.width/2,b.y+b.height/2];
 const nodes=[...s.querySelectorAll('g.node')].map(g=>{
    const label=g.querySelector('text,.nodeLabel'),id=mode==='dot'?g.querySelector('title').textContent:g.id.match(/flowchart-([A-Z])-\d+$/)?.[1];
    return {id,text:label.textContent.trim(),center:mid(box(g)),bounds:box(g),labelBounds:box(label)};
 });
 const labelGroups=[...s.querySelectorAll(mode==='dot'?'g.dot-edge-label':'g.edgeLabels > g.edgeLabel')];
 const isPainted=el=>!!el&&getComputedStyle(el).display!=='none'&&getComputedStyle(el).visibility==='visible'&&getComputedStyle(el).opacity!=='0';
 const edges=mode==='dot'?[...s.querySelectorAll('g.edge')].map(g=>{
   const path=g.querySelector('path'),label=labelGroups.find(l=>l.getAttribute('data-md2pdf-dot-edge')===g.getAttribute('data-md2pdf-dot-edge'))?.querySelector('text');
   // Determine the arrow's endpoint from actual geometry; never infer direction from the DOT source.
   const [a,b]=g.querySelector('title').textContent.replace(/:[nswe]+/g,'').split('->');
   const head=[...g.querySelectorAll('polygon,polyline')].find(isPainted);let pointsTo=null;
   if(head){const [x,y]=mid(box(head));const distance=id=>{const [u,v]=nodes.find(n=>n.id===id).center;return Math.hypot(x-u,y-v);};pointsTo=distance(a)<distance(b)?a:b;}
   return {from:a,to:b,label:label?.textContent.trim(),arrowTarget:pointsTo,dashed:getComputedStyle(path).strokeDasharray.split(/[, ]+/).some(v=>parseFloat(v)>0),labelBounds:label&&box(label),painted:isPainted(path)&&path.getTotalLength()>0&&isPainted(label)};
 }):[...s.querySelectorAll('g.edgePaths path')].map(path=>{
   const match=path.id.match(/L_([A-Z])_([A-Z])_\d+$/),[,a,b]=match;
   const label=labelGroups.find(g=>g.querySelector('[data-id]')?.getAttribute('data-id')?.endsWith(match[0]))?.querySelector('.edgeLabel,foreignObject');
   const marker=getComputedStyle(path).markerEnd.match(/#([^)"']+)/)?.[1];
   const pointsTo=marker&&[...s.querySelectorAll('marker')].some(m=>m.id===marker&&m.querySelector('path,polygon'))?b:null;
   return {from:a,to:b,label:label?.textContent.trim(),arrowTarget:pointsTo,dashed:getComputedStyle(path).strokeDasharray.split(/[, ]+/).some(v=>parseFloat(v)>0),labelBounds:label&&box(label),painted:isPainted(path)&&path.getTotalLength()>0&&isPainted(label)};
 });
 const bounds=rect(s),outer=rect(pre),ink=s.getBBox();
 const bbox=[ink.x,ink.y,ink.width,ink.height],bboxCenterDeltaSvgUnits=[ink.x+ink.width/2-v.x-v.width/2,ink.y+ink.height/2-v.y-v.height/2];
 const outerCenterErrorCssPx=Math.abs(bounds.x+bounds.width/2-outer.x-outer.width/2);
 return {nodes,edges,viewBox:[v.x,v.y,v.width,v.height],bbox,bboxCenterDeltaSvgUnits,outerCenterErrorCssPx,bounds,gutters:[bounds.x-outer.x,outer.x+outer.width-bounds.x-bounds.width],layouts:window.__md2pdfMermaidLayouts||[],failures:[...(window.__md2pdfMermaidFailures||[]),...(window.__md2pdfDotFailures||[])]};
}
function verify(mode,state){
 assert.deepEqual(state.nodes.map(n=>n.id).sort(),Object.keys(names).sort());assert.equal(state.edges.length,11);assert.deepEqual(state.failures,[]);
 for(const n of state.nodes) assert.equal(n.text,names[n.id]);
 for(const [a,b,label,directed] of links){
   const match=state.edges.filter(e=>e.label===label&&[a,b].includes(e.from)&&[a,b].includes(e.to)&&e.from!==e.to);
   assert.equal(match.length,1,'pair and label '+[mode,a,b,label]);
   const e=match[0];assert.equal(e.arrowTarget,directed?b:null,'arrow in '+label+' '+a+'→'+b);assert.ok(e.painted,'painted '+label);
   assert.equal(e.dashed,['私通','供职于','侍奉于府中','宠幸'].includes(label),'line style '+[mode,a,b,label]);
 }
 if(mode!=='dot'){assert.deepEqual(state.engineHits.map(h=>h.engine),[mode],mode+' core invocation');if(mode==='elk')assert.deepEqual(state.layouts.map(l=>l.status),['started','completed']);}
 if(mode==='dot'){
   const ns=Object.fromEntries(state.nodes.map(n=>[n.id,n.center]));
   for(const row of [['Z','W'],['C','Q','F']]){const ys=row.map(id=>ns[id][1]);assert.ok(Math.max(...ys)-Math.min(...ys)<1,'same rank '+row);}
   assert.ok(ns.Z[1]<ns.Q[1]-1);
   for(const label of ['私通','同母兄弟','姐弟'])assert.ok(dot.split('\n').some(l=>l.includes('label="'+label+'"')&&l.includes('constraint=false')),'DOT explicit non-ranking edge: '+label);
   const labels=[...state.nodes,...state.edges];
   for(let i=0;i<labels.length;i++)for(const t of labels.slice(i+1)){
      const a=labels[i].labelBounds,b=t.labelBounds;const w=Math.min(a.x+a.width,b.x+b.width)-Math.max(a.x,b.x),h=Math.min(a.y+a.height,b.y+b.height)-Math.max(a.y,b.y);
      assert.ok(w<=1||h<=1,'DOT overlapping text: '+(labels[i].label||labels[i].text)+' / '+(t.label||t.text));
   }
 }
}
try{
 await new Promise((ok,no)=>app.server.once('error',no).listen(0,'127.0.0.1',ok));
 await c.start();await c.send('Runtime.enable');probe=await engineProbe(c);
 await c.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1200,deviceScaleFactor:1,mobile:false});
 const panes=[];
 for(const [mode,md] of Object.entries(sources)){
  await writeFile(join(out,mode+'.md'),md);
  const r=await fetch('http://127.0.0.1:'+app.server.address().port+'/api/render',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({md})});assert.equal(r.status,200);
  const {html}=await r.json();const pdf=await c.printHtml(html,{waitPaged:true,webSafe:true,waitMermaid:mode!=='dot',waitDot:mode==='dot',header:false,footer:false});
  const file=join(out,mode+'.pdf');await writeFile(file,pdf);const state=await ev('('+inspect+')('+JSON.stringify(mode)+')');
  state.engineHits=probe.take();results[mode]=state;await writeFile(join(out,mode+'.json'),JSON.stringify(state,null,2));verify(mode,state);
  const pdfText=execFileSync('pdftotext',['-layout',file,'-'],{encoding:'utf8'}).replace(/\s+/g,'');for(const text of allText)assert.ok(pdfText.includes(text),mode+' PDF missing '+text);assert.equal(pdfText.split('母亲').length-1,3,mode+' PDF maternal labels');
  const svg=await ev("document.querySelector('.pagedjs_pages main pre svg').outerHTML");await writeFile(join(out,mode+'.svg'),svg);
  const {x,y,width,height}=state.bounds;
  const data=(await c.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x,y,width,height,scale:2}})).data;
  await writeFile(join(out,mode+'.png'),Buffer.from(data,'base64'));panes.push({mode,data,width,height});
 }
 // Isolate the meaning of constraint: no rank=same and no file edits between control cases.
 // A points to both children; only the additional B -> C relation's rank contribution changes.
 const rankControl={};for(const constraint of [false,true]){
   const src='digraph G { A -> B; A -> C; B -> C [label="复核", constraint='+constraint+']; }';
   const fence=String.fromCharCode(96).repeat(3),md=[fence+'dot',src,fence].join('\n');
   const r=await fetch('http://127.0.0.1:'+app.server.address().port+'/api/render',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({md})});assert.equal(r.status,200);
   const {html}=await r.json();await c.printHtml(html,{waitPaged:true,webSafe:true,waitDot:true,header:false,footer:false});
   const state=await ev('('+inspect+')("dot")'),ns=Object.fromEntries(state.nodes.map(n=>[n.id,n.center[1]])),edge=state.edges.find(e=>e.label==='复核');
   assert.ok(edge?.painted&&edge.from==='B'&&edge.to==='C'&&edge.arrowTarget==='C');assert.ok(ns.A<ns.B);
   assert.ok(constraint?ns.C>ns.B+1:Math.abs(ns.C-ns.B)<1,'unconstrained sibling edge vs constraining edge');
   rankControl[String(constraint)]={source:src,nodesY:ns,edge};
 }
 await writeFile(join(out,'dot-constraint-control.json'),JSON.stringify(rankControl,null,2));
 // Source screenshot pixels are never stretched. All columns share the same magnification.
 const largest=Math.max(...panes.map(p=>p.width)),common=Math.min(1,525/largest);
 const sheet='<!doctype html><html lang="zh"><meta charset="utf-8"><style>@page{size:1680px 1160px;margin:0}*{box-sizing:border-box}body{width:1680px;margin:0;padding:32px;background:white;color:#172942;font-family:"PingFang SC",sans-serif}h1{font-size:30px;margin:0}p{font-size:18px;margin:6px 0 18px}main{display:grid;grid-template-columns:repeat(3,1fr);gap:12px}section{border:1px solid #c7d2df;border-radius:10px;padding:10px;text-align:center;break-inside:avoid}h2{font:600 24px sans-serif;margin:8px 0 4px}small{font-size:15px;display:block;margin-bottom:12px;color:#4f6078}img{display:block;margin:0 auto;height:auto}footer{margin-top:15px;font-size:16px}</style><h1>卫青人物关系图 · 三种布局</h1><p>同一组 8 人、11 条关系（7 个箭头）。原始 Mermaid B 只切换引擎；DOT 显式指定同辈对齐和非约束边。</p><main>'+panes.map(({mode,width,data})=>'<section><h2>'+({dagre:'Mermaid · Dagre',elk:'Mermaid · ELK',dot:'Graphviz · DOT'}[mode])+'</h2><small>'+({dagre:'Dagre layout 核心断点命中',elk:'ELK layout 调用断点命中',dot:'3 条同层关系不参与分层'}[mode])+'</small><img alt="'+mode+'" style="width:'+(width*common)+'px" src="data:image/png;base64,'+data+'"></section>').join('')+'</main><footer>取自实际分页预览，以同一 CSS 像素倍率排版；未单独拉伸。各图的矢量 PDF、SVG 和测试数据另附。</footer></html>';
 const sheetFile=join(out,'three-engines.html');await writeFile(sheetFile,sheet);
 const printed=await c.print(sheetFile,{webSafe:false,header:false,footer:false});await writeFile(join(out,'three-engines.pdf'),printed);
 const height=await ev('document.body.getBoundingClientRect().height');await writeFile(join(out,'three-engines.png'),Buffer.from((await c.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true,clip:{x:0,y:0,width:1680,height,scale:1.5}})).data,'base64'));
 assert.match(execFileSync('pdfinfo',[join(out,'three-engines.pdf')],{encoding:'utf8'}),/Pages:\s+1\b/);
 console.log('PASS three engines: original 8 people / 11 mapped edge labels / 7 exact arrow targets each; actual engine breakpoints; DOT ranks and visible non-ranking edges; vector PDFs + comparison sheet.');
}finally{
 await writeFile(join(out,'comparison.json'),JSON.stringify(results,null,2));if(probe)await probe.close().catch(()=>{});await c.stop();await app.close();
 if(out!==tmp)await rm(tmp,{recursive:true,force:true});else console.log('Evidence:',out);
}
