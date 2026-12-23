// Release assurance: inert public fixtures only. No private file or external endpoint is used.
import assert from 'node:assert/strict';
import vm from 'node:vm';
import {execFileSync,spawnSync} from 'node:child_process';
import {mkdir,mkdtemp,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {Chrome,findChrome} from '../src/chrome.mjs';
import {renderDotDiagrams,validateDotSource,sanitizeDotSvg} from '../src/dot-diagrams.mjs';
import {createApp} from '../src/server.mjs';

const tmp=await mkdtemp(join(tmpdir(),'md2pdf-dot-closeout-'));
const out=process.env.MD2PDF_DIAGRAM_EVIDENCE?resolve(process.env.MD2PDF_DIAGRAM_EVIDENCE):tmp;
await mkdir(out,{recursive:true});
const c=new Chrome(findChrome(),tmp), app=createApp(), report={checks:{}};const checks=report.checks;
const doc=source=>'# Release evidence\n\n```dot\n'+source+'\n```\n';
const valid='digraph { A[label="RECOVERED"]; A -> B; }', bad='digraph { A -> }';
const url=path=>new URL('../'+path,import.meta.url);
async function ev(expression){const res=await c.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});assert.equal(res.exceptionDetails,undefined,res.exceptionDetails?.exception?.description);return res.result.value;}
async function run(blocks,mode) {
  const setup=await ev('('+function(blocks,mode,render,validate,sanitize) {
    window.Worker=window.__nativeReleaseWorker||window.Worker; window.__nativeReleaseWorker=window.Worker;
    document.body.replaceChildren();for(const source of blocks){const pre=document.createElement('pre');pre.className='dot';pre.textContent=source;document.body.append(pre);}
    const events=window.__workerEvents=[],Native=window.Worker;const clock=()=>Math.round(performance.now());
    window.Worker=class extends Native {
      constructor(url){super(url);this.id=events.filter(e=>e.op==='start').length+1;events.push({id:this.id,op:'start',ms:clock()});}
      postMessage(...args){events.push({id:this.id,op:mode==='idle'?'withheld':'send',ms:clock()});if(mode!=='idle')return super.postMessage(...args);}
      terminate(){events.push({id:this.id,op:'terminate',ms:clock()});return super.terminate();}
    };
    render(800,1000,false,validate,sanitize);return true;
  }.toString()+')('+JSON.stringify(blocks)+','+JSON.stringify(mode)+','+renderDotDiagrams+','+validateDotSource+','+sanitizeDotSvg+')');
  assert.ok(setup);const end=Date.now()+30000;while(!await ev('window.__md2pdfDotReady')){assert.ok(Date.now()<end,'renderer timed out');await sleep(75);}
  return ev('({failures:window.__md2pdfDotFailures,rendered:[...document.querySelectorAll("pre.dot")].map(p=>p.dataset.md2pdfDotVersion||null),workers:window.__workerEvents})');
}
try{
  report.head=execFileSync('git',['rev-parse','HEAD'],{encoding:'utf8'}).trim();report.run=new Date().toISOString();
  await c.start();report.chrome=(await c.send('Browser.getVersion')).product;
  const bundled=await readFile(url('vendor/graphviz/graphviz-worker.min.js'),'utf8');
  await ev(bundled+'\n;true');
  const fileCase='digraph { A [image="synthetic-missing-release.png"]; }';
  const plus='digraph { A[label="'+'汉'.repeat(11000)+'"]; }';
  const seen=await run([fileCase,plus,bad,valid],'native');
  assert.deepEqual(seen.failures.map(e=>e.index),[1,2,3]);
  assert.match(seen.failures[0].reason,/文件/);assert.match(seen.failures[1].reason,/32 KiB/);assert.match(seen.failures[2].reason,/语法/);
  assert.equal(seen.rendered[3],'16.1.2');assert.equal(seen.workers.filter(x=>x.op==='send').length,2);
  checks.realWorker={...seen,inputOverBytes:Buffer.byteLength(plus)};
  const count=await run(Array(25).fill(valid),'native');
  assert.deepEqual(count.failures.map(e=>e.index),[25]);assert.equal(count.rendered.filter(Boolean).length,24);assert.match(count.failures[0].reason,/已达上限/);checks.countBudget=count;
  const deadline=await run(Array(4).fill(valid),'idle');
  assert.deepEqual(deadline.failures.map(e=>e.index),[1,2,3,4]);assert.ok(deadline.failures.slice(0,3).every(e=>e.reason.includes('超时')));assert.match(deadline.failures[3].reason,/已达上限/);
  assert.deepEqual(deadline.workers.filter(e=>e.op==='terminate').map(e=>e.id),[1,2,3]);checks.realWallClockWithRepliesWithheld=deadline;
  const cap=1024*1024,wrapper=await readFile(url('scripts/assets/graphviz/worker.mjs'),'utf8');
  const importLine="import { Graphviz } from '@hpcc-js/wasm-graphviz';";assert.ok(wrapper.startsWith(importLine));
  const bytesCases=[];for(const n of [cap,cap+1]){let reply;
    const graph='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1 1"><desc>'+ '汉'.repeat(300000)+'</desc></svg>';
    const svg=graph+' '.repeat(n-Buffer.byteLength(graph));
    const ctx={Graphviz:{load:async()=>({layout:()=>svg,version:()=>'boundary-stub'})},OffscreenCanvas:function(){},TextEncoder,self:{postMessage:x=>{reply=x;}}};
    vm.runInNewContext(wrapper.replace(importLine,''),ctx);await ctx.self.onmessage({data:valid});
    assert.equal(n===cap?reply.svg===svg:reply.error==='output-size',true);
    const accept=await ev('('+sanitizeDotSvg+')('+JSON.stringify(svg)+',1)!==null');assert.equal(accept,n===cap);
    bytesCases.push({bytes:n,chars:svg.length,worker:reply.error||'accepted',sanitizer:accept?'accepted':'rejected'});}
  checks.outputBoundary={method:'actual worker adapter with controlled Graphviz return, actual production sanitizer in Chromium; NOT native engine oversized output',cases:bytesCases};
  await new Promise((yes,no)=>app.server.once('error',no).listen(0,'127.0.0.1',yes));
  const serverPdf=(source)=>fetch('http://127.0.0.1:'+app.server.address().port+'/api/pdf',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({md:doc(source)})});
  const before=await serverPdf(bad);const message=await before.text();assert.ok(!before.ok);assert.match(message,/DOT 图块 1/);
  const after=await serverPdf(valid);assert.equal(after.status,200);
  const pdf=join(out,'recovered-server.pdf');await writeFile(pdf,Buffer.from(await after.arrayBuffer()));
  const extract=p=>execFileSync('pdftotext',[p,'-'],{encoding:'utf8'});assert.match(extract(pdf),/RECOVERED/);
  checks.realServerRecovery={before:before.status,detail:message.slice(0,300),after:after.status,pdfBytes:(await stat(pdf)).size,text:'RECOVERED'};
  const source=join(tmp,'input.md'),cli=join(out,'recovered-cli.pdf');
  await writeFile(source,doc(bad));const cliBad=spawnSync(process.execPath,['src/md2pdf.mjs',source,'-o',join(tmp,'invalid.pdf')],{encoding:'utf8'});
  assert.notEqual(cliBad.status,0);assert.match(cliBad.stderr,/DOT 图块 1/);await writeFile(source,doc(valid));
  const cliGood=spawnSync(process.execPath,['src/md2pdf.mjs',source,'-o',cli],{encoding:'utf8'});assert.equal(cliGood.status,0,cliGood.stderr);assert.match(extract(cli),/RECOVERED/);
  checks.realCliRecovery={before:cliBad.status,detail:cliBad.stderr.trim().slice(-300),after:cliGood.status,pdfBytes:(await stat(cli)).size,text:'RECOVERED'};
  report.pass=true;console.log('PASS real worker preflight + recovery, 24-chart cap, cumulative timeout (idle worker instrumentation), exact byte boundaries, server + CLI export recovery.');
} finally{
  await writeFile(join(out,'release-security.json'),JSON.stringify(report,null,2)+'\n');await c.stop();await app.close();await rm(tmp,{recursive:true,force:true});
}
