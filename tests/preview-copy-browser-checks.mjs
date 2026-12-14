import assert from 'node:assert/strict';
import os from 'node:os';
import {readFile} from 'node:fs/promises';
import {Chrome,findChrome} from '../src/chrome.mjs';
import {render} from '../src/render.mjs';
import {attachSourcePositions} from '../src/editor-position.mjs';
import {webDocument} from '../src/server.mjs';
import {prepareWebDocument} from '../src/web-document.mjs';

const data=async(file,type)=>{
  const url=new URL('../'+file,import.meta.url);
  return [url.href,'data:'+type+';base64,'+(await readFile(url)).toString('base64')];
};
const scripts=await Promise.all(['vendor/mathjax/tex-svg.js','vendor/mermaid/mermaid.min.js','vendor/pagedjs/paged.polyfill.min.js'].map(file=>data(file,'text/javascript')));
const logos={gb:await data('assets/gb-logo.svg','image/svg+xml'),jjf:await data('assets/jjf-logo.svg','image/svg+xml')};
let sample;
for(const [type,md] of [
  ['general','# Document\n\n'+'Normal paragraph.\n\n'.repeat(750)+'Math: $x=2$.\n\n```mermaid\ngraph TD; A-->B\n```'],
  ['paper','# Paper\n\nBody.'],['gb','# Standard\n\nText.'],['jjf','# Calibration\n\nText.']
]){
  const rendered=await render(md,{pagedHtml:true,type},{webSafe:true});
  const original=attachSourcePositions(rendered.pagedHtml,md,{type});
  const [logoUrl,logoData]=logos[type==='jjf'?'jjf':'gb'];
  for(const preview of [true,false]){
    const html=await webDocument(original,preview,type);
    assert.equal(html,prepareWebDocument(original,{scripts,logoUrl,logoData,preview,type}),type+' must remain byte-identical');
    if(type==='general' && preview)sample={html,md};
  }
}

const browser=new Chrome(findChrome(),os.tmpdir());
try{
  await browser.start();
  const run=await browser.send('Runtime.evaluate',{expression:`(async ({html,md})=>{
    const expect=new DOMParser().parseFromString(html,'text/html').querySelector('script[data-md2pdf-content-map]').textContent;
    const marker='<script type="application/json" data-md2pdf-content-map>';
    const map=()=>{const start=html.indexOf(marker),end=html.indexOf('</script>',start+marker.length);return html.slice(start+marker.length,end)};
    if(map()!==expect)throw Error('different source map');
    async function measure(fn){const ms=[];for(let i=0;i<12;i++){const t=performance.now();await fn();ms.push(performance.now()-t);await new Promise(r=>setTimeout(r,0));}ms.sort((a,b)=>a-b);return {p50:ms[5],p95:ms[11],over50ms:ms.filter(x=>x>=50).length}}
    const body={md},output={html};
    return {htmlBytes:new TextEncoder().encode(html).length,mapBytes:new TextEncoder().encode(expect).length,
      jsonRoundtrip:await measure(async()=>{JSON.parse(JSON.stringify(body));return (await new Response(JSON.stringify(output)).json()).html.length}),
      objectPath:await measure(async()=>output.html.length),
      domParse:await measure(()=>JSON.parse(new DOMParser().parseFromString(html,'text/html').querySelector('script[data-md2pdf-content-map]').textContent)),
      sliceMap:await measure(()=>JSON.parse(map()))};
  })(${JSON.stringify(sample)})`,returnByValue:true,awaitPromise:true});
  assert.ok(!run.exceptionDetails,JSON.stringify(run.exceptionDetails));
  console.log('PASS byte-identical full/selected assets for 4 templates in print and preview; Chromium copy components (ms):',JSON.stringify(run.result.value));
}finally{await browser.stop();}
