
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Chrome,findChrome } from '../src/chrome.mjs';
import { render } from '../src/render.mjs';
import { createApp,webDocument } from '../src/server.mjs';
import { buildStatic } from '../src/static-build.mjs';

const tmp=await mkdtemp(join(tmpdir(),'md2pdf-mermaid-fit-'));
const app=createApp();
const chrome=new Chrome(findChrome(),tmp);
const fence=body=>'```mermaid\n'+body+'\n```';
const chain=(name,count)=>Array.from({length:count},(_,i)=>name+i+'['+name+' STEP '+i+']').join(' --> ');
const tall=fence('flowchart LR\nsubgraph A[GROUP A]\ndirection TB\n'+chain('ALPHA',8)+'\nend\nsubgraph B[GROUP B]\ndirection TB\n'+chain('BETA',8)+'\nend');
const small=fence('flowchart LR\nA[SMALL START] --> B[SMALL END]');
const wide=fence('flowchart LR\n'+chain('WIDE',14));
const final='FINAL DOCUMENT CONTENT';
const sample='# Chart layout regression\n\n## Before diagrams\n\nIntro text.\n\n'+tall+'\n\n## After first diagram\n\n'+small+'\n\n'+wide+
  '\n\n| A | B |\n|---|---|\n| C | D |\n\n## Final section\n\n'+final+'\n';
const native='# Native chart layout\n\n'+tall+'\n\n'+final+'\n';
const captioned='# Captioned chart layout\n\n图：验收题注 {#fig:tall}\n\n'+tall+'\n\n'+final+'\n';
const realFetch=globalThis.fetch;
const text=path=>execFileSync('pdftotext',['-layout',path,'-'],{encoding:'utf8'});
function verifyPdf(path,withAllCharts=false) {
  const pdf=text(path);
  assert.match(pdf,/ALPHA\s+STEP\s+7/);
  assert.match(pdf,/BETA\s+STEP\s+7/);
  assert.match(pdf,new RegExp(final));
  if(withAllCharts) {
    assert.match(pdf,/SMALL\s+END/);
    assert.match(pdf,/WIDE\s+STEP\s+13/);
  }
}
async function pdfInspect(document,{paged=true,withAllCharts=true,name='result'}={}) {
  const file=join(tmp,name+'.pdf');
  const buffer=await chrome.printHtml(document,{waitMermaid:true,waitPaged:paged,webSafe:true,footer:false,header:false});
  await writeFile(file,buffer);
  verifyPdf(file,withAllCharts);
  const result=await chrome.send('Runtime.evaluate',{returnByValue:true,expression:`(()=>{
    const rect = node => node.getBoundingClientRect();
    const scope = document.querySelector('.pagedjs_pages') || document;
    return [...scope.querySelectorAll('main pre.mermaid')].map(pre=>{
      const svg=pre.querySelector('svg');
      const captions=pre.closest('figure')?.querySelector('figcaption');
      const page=pre.closest('.pagedjs_page_content');
      const b=rect(svg), v=svg.viewBox.baseVal;
      const root=page?rect(page):null;
      return {fit:svg.hasAttribute('data-md2pdf-mermaid-fitted'),natural:[v.width,v.height],size:[b.width,b.height],
        svgBottom:Math.round(b.bottom),pageBottom:root?Math.round(root.bottom):null,
        svgWidth:b.width,preWidth:pre.clientWidth,caption:captions?.textContent,captionBottom:captions?Math.round(rect(captions).bottom):null};
    });
  })()`});
  const charts=result.result.value;
  assert.equal(charts.length,withAllCharts?3:1);
  for(const [i,chart] of charts.entries()){
    assert.equal(chart.fit,i!==1);
    assert.ok(chart.svgWidth<=chart.preWidth+0.5);
    const expected=chart.natural[0]/chart.natural[1];
    const actual=chart.size[0]/chart.size[1];
    assert.ok(Math.abs(actual/expected-1)<0.015,JSON.stringify(chart));
    if(chart.pageBottom!==null) {
      assert.ok(chart.svgBottom<=chart.pageBottom,JSON.stringify(chart));
      if(chart.captionBottom!==null) assert.ok(chart.captionBottom<=chart.pageBottom,JSON.stringify(chart));
    }
  }
  return charts;
}
try {
  assert.equal((await render(native)).printOptions.waitPaged,false);
  for(const [name,body] of [['cli',sample],['cli-native',native]]) {
    const filename=join(tmp,name+'.md'), pdf=join(tmp,name+'.pdf');
    await writeFile(filename,body);
    execFileSync(process.execPath,['src/md2pdf.mjs',filename,'-o',pdf],{stdio:'pipe'});
    verifyPdf(pdf,name==='cli');
  }
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  const post=(url,data)=>fetch('http://127.0.0.1:'+app.server.address().port+url,{
    method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(data)
  });
  const response=await post('/api/pdf',{md:sample});
  assert.equal(response.status,200);
  const serverPdf=join(tmp,'server-download.pdf');
  await writeFile(serverPdf,Buffer.from(await response.arrayBuffer()));
  verifyPdf(serverPdf,true);

  await chrome.start();
  const preview=await (await post('/api/render',{md:sample})).json();
  await pdfInspect(preview.html,{name:'server-preview'});
  const doc=await render(captioned,{pagedHtml:true,landscape:true},{webSafe:true});
  const charts=await pdfInspect(await webDocument(doc.pagedHtml,false,doc.type),{withAllCharts:false,name:'captioned-landscape'});
  assert.match(charts[0].caption,/验收题注/);

  const build=await buildStatic();
  globalThis.fetch=async(input,init)=>new URL(input).protocol==='file:'?new Response(await readFile(new URL(input))):realFetch(input,init);
  const runtime=await import(pathToFileURL(join(build.directory,'runtime.mjs')));
  const printed=await runtime.renderDocument({md:sample},false);
  await pdfInspect(printed.html,{name:'static-print'});
  console.log('PASS: CLI native and paged PDFs, server PDF and preview, static print document, captioned landscape, complete body and equal scaling');
} finally {
  globalThis.fetch=realFetch;
  await chrome.stop();
  await app.close();
  await rm(tmp,{recursive:true,force:true});
}

