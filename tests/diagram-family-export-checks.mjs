import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Chrome, findChrome } from '../src/chrome.mjs';
import { createApp } from '../src/server.mjs';
import { startStaticServer } from '../src/static-server.mjs';

const tmp = await mkdtemp(join(tmpdir(), 'md2pdf-family-export-'));
const out = process.env.MD2PDF_DIAGRAM_EVIDENCE ? resolve(process.env.MD2PDF_DIAGRAM_EVIDENCE) : tmp;
const elk = await readFile(new URL('./fixtures/diagrams/b.md', import.meta.url), 'utf8');
const dot = await readFile(new URL('./fixtures/diagrams/family-full.dot.md', import.meta.url), 'utf8');
const modes = { dagre: elk.replace('layout: elk', 'layout: dagre'), elk, dot };
const expected = ['平阳侯','平阳公主','汉武帝','郑季','卫媪','卫青','卫子夫','卫长子','妾','供职于','私通','父亲','母亲','同母兄弟','姐弟','侍奉于府中','宠幸'];
const app = createApp(), chrome = new Chrome(findChrome(), tmp), report = {};
let host;
function verifyPdf(file) {
  const text = execFileSync('pdftotext', ['-layout', file, '-'], {encoding:'utf8'}).replace(/\s+/g,'');
  for (const label of expected) assert.ok(text.includes(label),file+' missing '+label);
  assert.equal(text.split('母亲').length-1,3,file+' mother count');
  assert.ok(!text.includes('digraphFamily'),file+' must render SVG, not DOT source');
  const pages = Number(execFileSync('pdfinfo',[file],{encoding:'utf8'}).match(/^Pages:\s+(\d+)/m)?.[1]);
  assert.ok(pages > 0);
  return {pages, labels:expected.length, maternalLabels:3};
}
async function ev(expression) {
  const r=await chrome.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
}
try {
  await mkdir(out,{recursive:true});
  await new Promise((ok,no)=>app.server.once('error',no).listen(0,'127.0.0.1',ok));
  // The running user's dist/static is never rewritten by tests.
  const isolated=join(tmp,'static-source');await mkdir(isolated);
  for(const file of ['assets','src','vendor','web','templates','package.json']){
    await cp(new URL('../'+file,import.meta.url),join(isolated,file),{recursive:true,filter:source=>basename(source)!=='onedrive-config.json'});
  }
  const {buildStatic}=await import(pathToFileURL(join(isolated,'src/static-build.mjs')));
  const {directory}=await buildStatic();host=await startStaticServer({directory,port:0});
  await chrome.start();
  for(const [mode,md] of Object.entries(modes)){
    const src=join(tmp,mode+'.md');await writeFile(src,md);
    const serverPdf=join(out,'server-'+mode+'.pdf');
    const response=await fetch('http://127.0.0.1:'+app.server.address().port+'/api/pdf',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({md})});
    assert.equal(response.status,200,mode+' server download');
    await writeFile(serverPdf,Buffer.from(await response.arrayBuffer()));
    // Use the actual static export runtime module, as the print workflow does.
    const moduleUrl='http://127.0.0.1:'+host.address().port+'/runtime.mjs';
    await chrome.send('Network.setBlockedURLs',{urls:[]});
    await chrome.send('Page.navigate',{url:moduleUrl});
    let ready=false;
    for(let i=0;i<100&&!ready;i++){
      try{ready=await ev('location.href==='+JSON.stringify(moduleUrl)+'&&document.readyState==="complete"');}catch{}
      if(!ready)await new Promise(r=>setTimeout(r,100));
    }
    assert.ok(ready,'static module ready');
    const html=await ev('import("./runtime.mjs").then(m=>m.renderDocument({md:'+JSON.stringify(md)+'},false)).then(r=>r.html)');
    const bytes=await chrome.printHtml(html,{waitPaged:true,webSafe:true,waitMermaid:mode!=='dot',waitDot:mode==='dot'});
    const staticPdf=join(out,'static-'+mode+'.pdf');await writeFile(staticPdf,bytes);
    const svg=await ev("document.querySelector('.pagedjs_pages pre."+ (mode==='dot'?'dot':'mermaid') +" svg')?.outerHTML");
    assert.ok(svg,mode+' final vector SVG');
    const cliPdf=join(out,'cli-'+mode+'.pdf');
    execFileSync(process.execPath,['src/md2pdf.mjs',src,'-o',cliPdf],{stdio:'pipe'});
    report[mode]={server:verifyPdf(serverPdf),static:verifyPdf(staticPdf),cli:verifyPdf(cliPdf)};
    console.log('PASS',mode,JSON.stringify(report[mode]));
  }
}finally{
  await writeFile(join(out,'export-report.json'),JSON.stringify(report,null,2));
  await chrome.stop();if(host)await new Promise(ok=>host.close(ok));await app.close();
  if(out!==tmp)await rm(tmp,{recursive:true,force:true});else console.log('Evidence:',out);
}
