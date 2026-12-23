import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {Chrome,findChrome} from '../src/chrome.mjs';
import {render} from '../src/render.mjs';
import {createApp} from '../src/server.mjs';
import {buildStatic} from '../src/static-build.mjs';
import {startStaticServer} from '../src/static-server.mjs';

const fixture=name=>readFile(new URL('./fixtures/diagrams/'+name+'.md',import.meta.url),'utf8');
const a=await fixture('a'), b=(await fixture('b')).replace('layout: elk','layout: dagre');
const fence=s=>'\x60\x60\x60mermaid\n'+s+'\n\x60\x60\x60';
const scoped=(theme,fs,rank,node,dir)=>fence('---\nconfig:\n  theme: base\n  themeVariables:\n    primaryColor: "'+theme+'"\n    fontSize: "'+fs+'px"\n  flowchart:\n    nodeSpacing: '+node+'\n    rankSpacing: '+rank+'\n---\nflowchart '+dir+'\n  X[Left] --> Y[Right]\n  X --> Z[Other]');
const plain=fence('flowchart LR\n  X[Left] --> Y[Right]\n  X --> Z[Other]');
const seq=fence('sequenceDiagram\n  participant A as 甲\n  participant B as 乙\n  A->>B: 中文长标签验收文字');
const combined=['# Diagram acceptance',a,'图：人物关系验收 {#fig:figure-1}',b,seq,'FINAL-CONTENT'].join('\n\n');
const scopeDoc=[plain,scoped('#ee2233',22,110,60,'LR'),scoped('#22bb77',12,25,12,'TB'),plain].join('\n\n');
const tmp=await mkdtemp(join(tmpdir(),'md2pdf-diagram-semantics-'));
const evidence=process.env.MD2PDF_DIAGRAM_EVIDENCE?resolve(process.env.MD2PDF_DIAGRAM_EVIDENCE):tmp;
await mkdir(evidence,{recursive:true});
const app=createApp();let staticServer;
const c=new Chrome(findChrome(),tmp);
const summary={};const events=[];

function inspect(){
  const scope=document.querySelector('.pagedjs_pages')||document;
  const rect=o=>{const r=o.getBoundingClientRect();return [r.x,r.y,r.width,r.height]};
  return [...scope.querySelectorAll('main pre.mermaid svg')].map(s=>{
    const marker=(p,side)=>{
      const ref=getComputedStyle(p)[side],match=ref.match(/#([^)'"]+)/);
      if (!match) return {ref,visible:false};
      const m=[...s.querySelectorAll('marker')].find(v=>v.id===match[1]);
      const shape=m?.querySelector('path,polygon,polyline,circle');
      const st=shape&&getComputedStyle(shape);
      const painted=x=>x && !['none','transparent','rgba(0, 0, 0, 0)'].includes(x);
      const visible=!!(shape && (painted(st.fill)&&+st.fillOpacity>0 || painted(st.stroke)&&+st.strokeOpacity>0) && +st.opacity>0 && st.display!=='none' && st.visibility==='visible' && (shape.getAttribute('d')||shape.getAttribute('points')||shape.getAttribute('r')));
      return {id:match[1],resolved:!!m,visible,paint:st?.fill,stroke:st?.stroke};
    };
    const nodes=[...s.querySelectorAll('g.node')].map(n=>{
      const label=n.querySelector('.nodeLabel')||n, shape=n.querySelector('rect,path,polygon');const bbox=rect(n);
      return {text:label.textContent,font:getComputedStyle(label).fontSize,fill:shape&&getComputedStyle(shape).fill,
        x:bbox[0]+bbox[2]/2,y:bbox[1]+bbox[3]/2};
    });
    const edges=[...s.querySelectorAll('g.edgePaths path')].map(p=>({id:p.id,start:marker(p,'markerStart'),end:marker(p,'markerEnd'),
      dash:getComputedStyle(p).strokeDasharray,stroke:getComputedStyle(p).stroke,len:p.getTotalLength()}));
    const frame=s.closest('.pagedjs_page_content'),bounds=rect(s),pre=rect(s.closest('pre'));
    return {id:s.id,markers:[...s.querySelectorAll('marker')].map(m=>m.id),nodes,edges,text:s.textContent,view:s.getAttribute('viewBox'),bounds,pre,
      page:frame&&rect(frame),caption:s.closest('figure')?.querySelector('figcaption')?.textContent};
  });
}
const expectedA={A_B:[0,0],C_D:[0,1],E_F:[1,0],G_H:[1,1]};
const expectedB={H_W:[0,0],Z_H:[1,1],Z_W:[0,1],Z_Q:[1,0],W_Q:[1,0],W_F:[1,0],W_C:[1,0],C_Q:[0,0],F_Q:[0,0],F_P:[1,1],E_F:[1,1]};
function verifyGraph(graph,expected){
  assert.equal(graph.nodes.length,8);assert.equal(graph.edges.length,Object.keys(expected).length);
  const byPair=new Set();
  for(const e of graph.edges){
    const pair=e.id.match(/(?:^|-)L_([A-Z]_[A-Z])_\d+$/)?.[1];assert.ok(pair in expected,e.id);assert.ok(!byPair.has(pair));byPair.add(pair);
    const [arrow,dotted]=expected[pair];assert.ok(e.len>0 && e.stroke!=='none');
    for(const m of [e.start,e.end])if(m.id)assert.ok(m.resolved,'unresolved local marker '+JSON.stringify(m));
    assert.equal(e.start.visible,false,e.id+' start');assert.equal(e.end.visible,!!arrow,e.id+' end');
    assert.equal(e.dash.split(/[, ]+/).some(x=>parseFloat(x)>0),!!dotted,e.id+' dash');
  }
}
function verify(charts){
  assert.equal(charts.length,3);verifyGraph(charts[0],expectedA);verifyGraph(charts[1],expectedB);
  assert.match(charts[1].caption,/图\s*1[：:]?\s*人物关系验收/);assert.match(charts[2].text,/中文长标签验收文字/);
  const ids=charts.flatMap(x=>[x.id,...x.markers]);assert.equal(new Set(ids).size,ids.length,'SVG/marker ID collisions');
  for(const {bounds:[x,y,w,h],pre:[,,pw],page} of charts){
    assert.ok(w>0&&h>0&&w<=pw+1,'chart overflows diagram container');
    if(page){const [px,py,ww,hh]=page;assert.ok(x>=px-1&&y>=py-1&&x+w<=px+ww+1&&y+h<=py+hh+1,'chart outside printable page');}
  }
}
function pdf(file){
  const pages=execFileSync('pdftotext',['-layout',file,'-'],{encoding:'utf8'}).replace(/\f$/,'').split('\f').map(s=>s.replace(/\s/g,''));
  const all=pages.join('');for(const label of ['无向实线','无向虚线','有向实线','有向虚线','卫青','平阳公主','中文长标签验收文字','FINAL-CONTENT'])assert.ok(all.includes(label),'Missing PDF label '+label+' in '+file);
  for(const p of pages)assert.ok(p.replace(/[0-9/]+$/,'').length>0,'empty PDF page '+file);return pages.length;
}
const ev=async exp=>{const x=await c.send('Runtime.evaluate',{expression:exp,returnByValue:true,awaitPromise:true});if(x.exceptionDetails)throw Error(x.exceptionDetails.exception?.description||x.exceptionDetails.text);return x.result.value;};
const wait=async(exp)=>{const start=Date.now();while(Date.now()-start<85000){try{if(await ev(exp))return;}catch{/* navigation */}await sleep(100);}throw Error('Timeout: '+exp);};
const snap=async n=>writeFile(join(evidence,n+'.png'),Buffer.from((await c.send('Page.captureScreenshot',{format:'png',captureBeyondViewport:true})).data,'base64'));
async function capture(name,html,paged,raw=false,scopeTest=false){
  const file=join(evidence,name+'.pdf');let bytes;const begin=Date.now();
  if(raw){const page=join(tmp,name+'.html');await writeFile(page,html);bytes=await c.print(page,{waitMermaid:true,waitPaged:paged,header:false,footer:false});}
  else bytes=await c.printHtml(html,{waitMermaid:true,waitPaged:paged,webSafe:true,header:false,footer:false});
  await writeFile(file,bytes);const charts=await ev('('+inspect.toString()+')()');await writeFile(join(evidence,name+'.json'),JSON.stringify(charts,null,2));await snap(name);
  const svgs=await ev("[...(document.querySelector('.pagedjs_pages')||document).querySelectorAll('main pre.mermaid svg')].map(x=>x.outerHTML)");
  for(let i=0;i<svgs.length;i++)await writeFile(join(evidence,name+'-'+(i+1)+'.svg'),svgs[i]);
  if(scopeTest)return charts;
  verify(charts);summary[name]={pages:pdf(file),ms:Date.now()-begin,A:charts[0].edges.filter(e=>e.end.visible).length,B:charts[1].edges.filter(e=>e.end.visible).length};
}
function verifyScope(charts){
  assert.equal(charts.length,4);
  for(const x of charts)assert.equal(x.nodes.length,3);
  const traits=x=>{const n=Object.fromEntries(x.nodes.map(v=>[v.text,v]));return [n.Left.font,n.Left.fill,
    Math.round(n.Right.x-n.Left.x),Math.round(n.Right.y-n.Left.y),Math.round(Math.abs(n.Right.x-n.Other.x)),Math.round(Math.abs(n.Right.y-n.Other.y))];};
  const [first,red,green,last]=charts.map(traits);
  assert.deepEqual(first,last,'default diagram after custom diagrams must match initial metrics/color/font');assert.equal(red[0],'22px');assert.equal(green[0],'12px');assert.equal(red[1],'rgb(238, 34, 51)');assert.equal(green[1],'rgb(34, 187, 119)');
  assert.ok(red[2]>Math.abs(red[3]) && green[3]>Math.abs(green[2]),'LR and TB change geometry');
  assert.ok(red[2]>first[2]+15&&red[5]>first[5],'increased rank / node spacing must affect geometry');
}
try{
  await c.start();await c.send('Runtime.enable');c.ws.addEventListener('message',e=>{const v=JSON.parse(e.data);if(v.method==='Runtime.consoleAPICalled')events.push({type:v.params.type,text:v.params.args.map(a=>String(a.value??a.description??'').slice(0,450)).join(' ')});});
  await c.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  const renderPair=await render(combined,{pagedHtml:true});await capture('raw',renderPair.html,renderPair.printOptions.waitPaged,true);await capture('paged',renderPair.pagedHtml,true,true);
  const sc=await render(scopeDoc);verifyScope(await capture('scoped',sc.html,sc.printOptions.waitPaged,true,true));
  const md=join(tmp,'source.md');await writeFile(md,combined);const cli=join(evidence,'cli.pdf');execFileSync(process.execPath,['src/md2pdf.mjs',md,'-o',cli]);summary.cli={pages:pdf(cli)};
  await new Promise((yes,no)=>app.server.once('error',no).listen(Number(process.env.MD2PDF_DIAGRAM_SERVER_PORT)||0,'127.0.0.1',yes));const {directory}=await buildStatic();
  staticServer=await startStaticServer({directory,port:Number(process.env.MD2PDF_DIAGRAM_STATIC_PORT)||0});
  for(const [name,port] of [['server',app.server.address().port],['static',staticServer.address().port]]){
    const url='http://127.0.0.1:'+port+'/';await c.send('Network.setBlockedURLs',{urls:[]});await c.send('Page.navigate',{url});await wait('window.mdEditor && window.__MD2PDF_APP_READY__');
    // Use real editor updates/preview readiness. Read the actual iframe's srcdoc from its owner;
    // re-open that unmodified document using the print pipeline to inspect the opaque-origin iframe SVG.
    await ev("window.p0Ready=0;window.addEventListener('md-preview-ready',()=>window.p0Ready++);");
    const setDoc=(text)=>'mdEditor.setValue('+JSON.stringify(text)+');document.querySelector("#markdown").dispatchEvent(new Event("input",{bubbles:true}));';
    await ev(setDoc('# obsolete diagram')+setDoc(combined));await wait("window.p0Ready>0 && document.querySelector('#preview').srcdoc.includes('FINAL-CONTENT') && window.__MD2PDF_PREVIEW_READY__");
    const actual=await ev("document.querySelector('#preview').srcdoc");await snap(name+'-workbench');await capture(name+'-preview',actual,true);
    if(name==='server'){
      const res=await fetch(url+'api/pdf',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({md:combined})});assert.equal(res.status,200);const file=join(evidence,'server-download.pdf');await writeFile(file,Buffer.from(await res.arrayBuffer()));summary.serverPDF={pages:pdf(file)};
    }else{
      await c.send('Network.setBlockedURLs',{urls:[]});await c.send('Page.navigate',{url});await wait('window.__MD2PDF_APP_READY__');const html=await ev("import('./runtime.mjs').then(m=>m.renderDocument({md:"+JSON.stringify(combined)+"},false)).then(r=>r.html)");
      await capture('static-print',html,true);
    }
  }
  console.log('PASS: A/B line semantics; figure/sequence, YAML, raw/paged, CLI/PDF and both real workbenches',summary);
}finally{
  await writeFile(join(evidence,'summary.json'),JSON.stringify(summary,null,2));await writeFile(join(evidence,'console.json'),JSON.stringify(events,null,2));
  await c.stop();if(staticServer)await new Promise(r=>staticServer.close(r));await app.close();await rm(tmp,{recursive:true,force:true});
}
