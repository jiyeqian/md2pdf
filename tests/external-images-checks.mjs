import test from 'node:test';
import assert from 'node:assert/strict';
import { validateSvg, svgDataFailure, SVG_MIME, SVG_MAX_BYTES } from '../src/svg-images.mjs';
import { Marked } from '../vendor/marked.esm.js';
import { createImageSession, externalImageAddress, imageHeader, imageSources, responseFailure, imageFailureText } from '../src/external-images.mjs';
import { render } from '../src/render.mjs';
const url='https://example.org/image.png';
const src='# Test\n\n![图一]('+url+')\n\n![图二][ref]\n\n[ref]: '+url+'\n\n`![not image](https://example.org/code)`';
const png='iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==';
test('parse GFM image destinations and reject credentials and non-public URL forms',()=>{
  assert.deepEqual([...imageSources(src,Marked)],[[url,2]]);
  assert.equal(externalImageAddress(url+'#location').href,url);
  for(const value of ['https://...','http://example.org/x','https://x@example.org/x','https://127.0.0.1/x','https://[::1]/x','https://foo.local/x','https://example.org:8443/x'])assert.throws(()=>externalImageAddress(value));
  assert.equal(imageHeader(Buffer.from(png,'base64')),'image/png');
  assert.throws(()=>imageHeader(Buffer.from('<html>oops</html>')),/html/);
  assert.throws(()=>imageHeader(Buffer.from([137,80,78,71,13,10,26,10])),/decode/);
});
test('preview, repagination and PDF share a single snapshot; failed batches consume once',async ()=>{
  let state='A', calls=0;
  const get=createImageSession(async()=>{calls++;return state==='fail'?{code:'missing'}:{size:1,data:state};});
  const images=new Map([[url,3]]);
  const first=await get('doc',images);state='B';
  const exportResult=await get('doc',images);
  assert.equal(first.assets[url],'A');assert.equal(exportResult.assets[url],'A');assert.equal(calls,1);
  state='fail';
  const [one,two]=await Promise.all([get('another',images),get('another',images)]);
  assert.equal(one.count,3);assert.equal(one.report(),true);assert.equal(two.report(),false);assert.equal(calls,2);
  const stat=await get('another',images);assert.equal(stat.report(),false);
});
test('late response cannot update a different draft',async ()=>{
  let done;
  const get=createImageSession(()=>new Promise(resolve=>{done=resolve;}));
  const obsolete=get('a',new Map([[url,1]]));
  await Promise.resolve();
  await get('b',new Map());
  done({size:1,data:'old'});
  await assert.rejects(obsolete,{name:'AbortError'});
});
test('plain and paged PDF never contain broken external URLs or UX labels; preview retains figure title',async ()=>{
  const failures={[url]:'http404'};
  const preview=await render(src,{pagedHtml:true},{webSafe:true,formatProvenance:true,imageFailures:failures});
  assert.match(preview.pagedHtml,/md-external-image-failed">图片链接不存在（HTTP 404）。<small[^>]*>https:\/\/example.org\/image.png/);
  assert.match(preview.pagedHtml,/<figcaption>图 1：图一<\/figcaption>/);
  assert.doesNotMatch(preview.pagedHtml,/<img[^>]*src="https:/);
  const pdf=await render(src,{pagedHtml:true},{webSafe:true,imageFailures:failures});
  assert.doesNotMatch(pdf.pagedHtml,/图片链接不存在|<small class="md-external-image-source"|<img[^>]*src="https:/);
  const cli=await render(src,{pagedHtml:true},{imageAssets:{[url]:'data:image/png;base64,'+png}});
  assert.match(cli.html,/data:image\/png;base64,/);
});

test('HTTP status reasons are precise and rejected URLs remain verbatim inert preview text only',async ()=>{
  assert.equal(imageFailureText(responseFailure(410)),'图片链接已失效（HTTP 410）。');
  assert.equal(imageFailureText(responseFailure(503)),'图片服务器暂时不可用。');
  assert.equal(imageFailureText(responseFailure(401)),'图片需要登录（HTTP 401）。');
  const href='https://user:pass@example.org/base64/AAAA?x=tag&y=a%22b#fragment';
  assert.throws(()=>externalImageAddress(href));
  const source='# Test\n\n![Image]('+href+')';
  const imageFailures={[href]:'invalid'};
  const preview=await render(source,{pagedHtml:true},{webSafe:true,formatProvenance:true,imageFailures});
  assert.ok(preview.pagedHtml.includes('<small class="md-external-image-source" dir="ltr">'+href.replace('&','&amp;')+'</small>'));
  const pdf=await render(source,{pagedHtml:true},{webSafe:true,imageFailures});
  assert.doesNotMatch(pdf.pagedHtml,/user:pass|a%22b|fragment/);
});
test('two individually valid images can exceed the per-document byte budget',async ()=>{
  const second='https://example.org/second.png';
  const get=createImageSession(async()=>({size:9*1024*1024,data:'test-image'}));
  const result=await get('total',new Map([[url,1],[second,1]]));
  assert.equal(result.assets[url],'test-image');
  assert.equal(result.failures[second],'total');
});

test('unsupported paths keep a clean figure caption and show their reason only in preview',async ()=>{
  const source='# Test\n\n![hello image](./missing.png)\n\n![local](file:///tmp/not-an-image.png)';
  const preview=await render(source,{pagedHtml:true},{webSafe:true,formatProvenance:true});
  assert.deepEqual(preview.localImageFailures,['./missing.png','file:///tmp/not-an-image.png']);
  assert.match(preview.pagedHtml,/<figcaption>图 1：hello image<\/figcaption>/);
  assert.match(preview.pagedHtml,/md-local-image-failed">无法从相对路径读取图片。/);
  assert.match(preview.pagedHtml,/md-local-image-failed">无法从本机路径读取图片。/);
  const pdf=await render(source,{pagedHtml:true},{webSafe:true});
  assert.deepEqual(pdf.localImageFailures,preview.localImageFailures);
  assert.match(pdf.pagedHtml,/<figcaption>图 1：hello image<\/figcaption>/);
  assert.doesNotMatch(pdf.pagedHtml,/不支持本机或远程资源|无法从(相对|本机)路径读取图片|missing\.png|file:\/\/\/tmp/);
  const embedded=await render(source,{pagedHtml:true},{webSafe:true,formatProvenance:true,imageAssets:{'./missing.png':'data:image/png;base64,'+png}});
  assert.deepEqual(embedded.localImageFailures,['file:///tmp/not-an-image.png']);
});


test('SVG profile retains valid geometry, internal gradients and a viewBox-only size',()=>{
  const svg='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 80 40"><defs><linearGradient id="paint"><stop offset="0" stop-color="#fff"/></linearGradient></defs><path style="fill:url(#paint);stroke:none" d="M0 0H30V25Z"/></svg>';
  const bytes=Buffer.from(svg);
  assert.equal(validateSvg(bytes),SVG_MIME);
  assert.equal(imageHeader(bytes),SVG_MIME);
  assert.equal(svgDataFailure('data:image/svg+xml;base64,'+bytes.toString('base64')),'');
});
test('SVG profile fails closed for unsupported features, malformed structure and excess resources',()=>{
  const wrap=(body='',viewBox='0 0 80 40')=>Buffer.from('<svg xmlns="http://www.w3.org/2000/svg" viewBox="'+viewBox+'">'+body+'</svg>');
  for(const body of [
    '<pattern id="pattern"/>','<image/>','<use/>','<style/>','<animate/>','<foreignObject/>',
    '<g><path d="M0 0"></g>','<path d="M0 0H1e99"/>','<path fill="url(#absent)"/>',
    '<g id="duplicate"/><g id="duplicate"/>','<g xmlns="http://www.w3.org/2000/svg"/>'
  ])assert.throws(()=>validateSvg(wrap(body)),{message:'svg'});
  assert.throws(()=>validateSvg(wrap('','0 0 8000 8000')),{message:'pixels'});
  assert.throws(()=>validateSvg(Buffer.alloc(SVG_MAX_BYTES+1)),{message:'svgSize'});
  assert.throws(()=>imageHeader(Buffer.from('<?xml version="1.0"?><notSvg/>')),{message:'format'});
  assert.throws(()=>validateSvg(wrap('<g>'.repeat(50)+'</g>'.repeat(50))),{message:'svg'});
});

test('three requests may complete out of order but admission follows document order',async ()=>{
  const hrefs=Array.from({length:6},(_,i)=>'https://example.org/'+i+'.png');
  const started=[], finished=[], releases=new Map();
  let running=0, peak=0;
  const resolve=createImageSession(async address=>{
    const i=Number(address.pathname.match(/\d+/)[0]);
    started.push(i);
    peak=Math.max(peak,++running);
    await new Promise(done=>releases.set(i,done));
    running--;
    finished.push(i);
    return {size:9*1024*1024,data:String(i)};
  });
  const tick=()=>new Promise(setImmediate);
  const task=resolve('doc',new Map(hrefs.map(href=>[href,1])));
  await tick();
  assert.deepEqual(started,[0,1,2]);
  releases.get(2)();releases.get(1)();
  await tick();
  assert.deepEqual(finished,[2,1]);
  assert.deepEqual(started,[0,1,2]);
  releases.get(0)();
  await tick();
  assert.deepEqual(started,[0,1,2,3,4,5]);
  for(const n of [5,4,3])releases.get(n)();
  const result=await task;
  assert.equal(peak,3);
  assert.deepEqual({...result.assets},{[hrefs[0]]:'0'});
  assert.deepEqual({...result.failures},Object.fromEntries(hrefs.slice(1).map(href=>[href,'total'])));
});

test('count limit does not speculate beyond available entries; resource reuse is normalized',async ()=>{
  let calls=0;
  const resolve=createImageSession(async()=>({size:1,data:String(++calls)}));
  const result=await resolve('limit',new Map([[url,1],[url+'#alt',1],['https://example.org/second.png',1]]),{bytes:0,count:99});
  assert.equal(calls,1);
  assert.deepEqual({...result.failures},{[url+'#alt']:'count','https://example.org/second.png':'count'});
  const reused=await resolve('limit',new Map([[url+'#alt',1],[url,1]]));
  assert.equal(calls,1);
  assert.equal(reused.assets[url],reused.assets[url+'#alt']);
});

test('superseded caller drops its own results without cancelling a shared active transport without native AbortSignal.any',async t=>{
  const any=Object.getOwnPropertyDescriptor(AbortSignal,'any');
  Object.defineProperty(AbortSignal,'any',{configurable:true,value:undefined});
  t.after(()=>{
    if(any)Object.defineProperty(AbortSignal,'any',any);
    else delete AbortSignal.any;
  });
  let done, transport, calls=0;
  const resolve=createImageSession((_url,signal)=>new Promise(value=>{transport=signal;done=value;calls++;}));
  const abort=new AbortController(), hrefs=new Map([[url,3]]);
  const stale=resolve('doc',hrefs,undefined,abort.signal);
  const fresh=resolve('doc',hrefs);
  const rejected=assert.rejects(stale,{name:'AbortError'});
  await new Promise(setImmediate);
  abort.abort();
  await rejected;
  assert.equal(transport.aborted,false);
  done({size:1,data:'fresh'});
  assert.equal((await fresh).assets[url],'fresh');
  assert.equal(calls,1);
});

test('transient failures retry only on a later request after cooldown, without duplicate notices',async t=>{
  let now=10000, calls=0;
  t.mock.method(Date,'now',()=>now);
  const resolve=createImageSession(async()=>++calls<=2?{code:'server'}:{size:1,data:'success'});
  const hrefs=new Map([[url,1]]);
  assert.equal((await resolve('doc',hrefs)).report(),true);
  now+=4999;
  assert.equal((await resolve('doc',hrefs)).report(),false);
  assert.equal(calls,1);
  now+=1;
  assert.equal((await resolve('doc',hrefs)).report(),false);
  assert.equal(calls,2);
  now+=5000;
  assert.equal((await resolve('doc',hrefs)).assets[url],'success');
  assert.equal(calls,3);
});
