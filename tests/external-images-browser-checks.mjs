import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { buildStatic } from '../src/static-build.mjs';
import { startStaticServer } from '../src/static-server.mjs';
import { Chrome, findChrome } from '../src/chrome.mjs';
const temp=await mkdtemp('/private/tmp/md2pdf-images-');
const publicFailures=process.argv.includes('--public-failures');
const real=process.argv.includes('--public') || publicFailures;
const staticMode=process.argv.includes('--static');
const fixture='https://raw.githubusercontent.com/jiyeqian/md2pdf/main/docs/showcase/paper-layout.png';
const missingPath='images.example.org/branch/assets/'+'long-path-'.repeat(26)+'missing.png';
const broken='https://'+missingPath+'?token=sample-token&mode=test#sample';
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==';
const decodeRoot='https://decode.example.org/';
const validPng='iVBORw0KGgoAAAANSUhEUgAAAAIAAAACCAIAAAD91JpzAAAAE0lEQVR4nGN45mYCRAzmAY+ACAAm2wWTO6HRmgAAAABJRU5ErkJggg==';
const corruptPng=Buffer.from(validPng,'base64').subarray(0,33).toString('base64');
const decodeFixtures={ [decodeRoot+'valid.png']:validPng, [decodeRoot+'corrupt.png']:corruptPng };
const decodeSource='# Decode parity\n\n![Valid PNG]('+decodeRoot+'valid.png)\n\n![Corrupt PNG]('+decodeRoot+'corrupt.png)';
async function cliDecodeAcceptance() {
  const preload=path.join(temp,'decode-fixture.cjs');
  // Replace only fixture transport. The real CLI parses, decodes and exports.
  await writeFile(preload,
    "const https=require('node:https'),{Readable}=require('node:stream'),{EventEmitter}=require('node:events');"+
    "const fixtures="+JSON.stringify(decodeFixtures)+", get=https.get;"+
    "https.get=function(url,options,cb){ const data=fixtures[String(url)]; if(!data)return get.apply(this,arguments);"+
    "const bytes=Buffer.from(data,'base64'),request=new EventEmitter(); request.destroy=()=>{};"+
    "queueMicrotask(()=>{const res=Readable.from([bytes]);res.statusCode=200;res.headers={'content-type':'image/png','content-length':String(bytes.length)};cb(res);});return request;};"+
    "require('node:module').syncBuiltinESMExports();");
  const doc=path.join(temp,'decode-parity.md'), html=path.join(temp,'decode-parity.html'), pdf=path.join(temp,'decode-parity.pdf');
  await writeFile(doc,decodeSource);
  const run=promisify(execFile);
  const decodes=await run(process.execPath,['--require',preload,'src/md2pdf.mjs',doc,'-o',pdf,'--keep-html'],{timeout:45000});
  assert.match(decodes.stderr,/图片文件无法解码。/);
  assert.match(decodes.stderr,/（1 处）/);
  assert.equal((await readFile(pdf)).subarray(0,5).toString(),'%PDF-');
  try {
    const {stdout}=await run('pdfimages',['-list',pdf]);
    assert.equal(stdout.split('\n').filter(line=>/^\s*\d+\s+\d+\s+image\s+2\s+2\s/.test(line)).length,1);
  } catch (error) {
    if(error.code!=='ENOENT') throw error;
  }
  const output=await readFile(html,'utf8');
  assert.ok(output.includes('data:image/png;base64,'+validPng));
  assert.ok(!output.includes('data:image/png;base64,'+corruptPng+'"'));
  assert.match(output,/<figcaption>图 2：Corrupt PNG<\/figcaption>/);
  const htmlOnly=await run(process.execPath,['--require',preload,'src/md2pdf.mjs',doc,'--html-only','-o',html],{timeout:45000});
  assert.match(htmlOnly.stderr,/图片文件无法解码。/);
  assert.ok(!(await readFile(html,'utf8')).includes('data:image/png;base64,'+corruptPng+'"'));
}

function serveDecodeWorker(server) {
  const old=server.listeners('request')[0];
  server.removeListener('request',old);
  server.on('request',(req,res)=>{
    if(req.url!=='/_test-image-decode-worker.mjs') return old.call(server,req,res);
    // Real worker / createImageBitmap; simulate the two HTTPS responses only.
    res.writeHead(200,{'Content-Type':'text/javascript'});
    res.end('import "/external-image-worker.mjs"; const fixtures='+JSON.stringify(decodeFixtures)+';'+
      'self.fetch=async input=>{const image=fixtures[String(input)];return image?'+
      'new Response(Uint8Array.from(atob(image),c=>c.charCodeAt(0)),{headers:{"Content-Type":"image/png"}}):'+
      'new Response(null,{status:404});};');
  });
}
const app=staticMode?null:createApp();
let server;
const browser=new Chrome(findChrome(),temp);
try {
  if(staticMode){const {directory}=await buildStatic();server=await startStaticServer({directory,port:0});}
  else {server=app.server;await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));}
  if(!real) serveDecodeWorker(server);
  await browser.start();
  const evalPage=async expression=>{
    const {result,exceptionDetails}=await browser.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture:true});
    assert.equal(exceptionDetails,undefined,JSON.stringify(exceptionDetails));return result.value;
  };
  async function missingImageVisibility() {
    const {targetInfos}=await browser.send('Target.getTargets');
    for(const target of targetInfos.filter(t=>t.type==='iframe')){
      const {sessionId}=await browser.send('Target.attachToTarget',{targetId:target.targetId,flatten:true});
      try {
        const id=++browser.id;
        const {result}=await new Promise((resolve,reject)=>{
          const timer=setTimeout(()=>reject(new Error('preview frame query timed out')),5000);
          browser.pending.set(id,{resolve:message=>{clearTimeout(timer);message.error?reject(new Error(message.error.message)):resolve(message.result);},reject});
          browser.ws.send(JSON.stringify({id,sessionId,method:'Runtime.evaluate',params:{
            expression:`[...document.querySelectorAll('.pagedjs_pages .md-external-image-failed')].map(e=>({text:e.textContent,visibility:getComputedStyle(e).visibility,display:getComputedStyle(e).display,width:e.getBoundingClientRect().width,summary:e.querySelector('small')?.textContent,notALink:!e.querySelector('a'),lines:(()=>{const range=document.createRange();range.selectNodeContents(e.querySelector('small'));return range.getClientRects().length})(),centered:(()=>{const a=e.getBoundingClientRect(),b=e.closest('figure')?.querySelector('figcaption')?.getBoundingClientRect();return b&&a.width<=b.width+1&&Math.abs((a.left+a.right)-(b.left+b.right))<3})()}))`,
            returnByValue:true
          }}));
        });
        if(result.value?.length)return result.value;
      } finally {await browser.send('Target.detachFromTarget',{sessionId});}
    }
    return [];
  }
  async function wait(expression){
    for(let i=0;i<350;i++){
      if(await evalPage('Boolean('+expression+')'))return;
      await new Promise(r=>setTimeout(r,85));
    }
    throw new Error(expression+': '+await evalPage('JSON.stringify({status:document.querySelector("#status")?.textContent, md:window.mdEditor?.getValue(), state:window.mdPreviewController?.state(), reads:window.imageReads, image:document.querySelector("#preview")?.srcdoc?.match(/<img[^>]*alt="图片[^>]*>/)?.[0]?.slice(-130)})'));
  }
  if(!real)await browser.send('Page.addScriptToEvaluateOnNewDocument',{source:`
    const RealWorker=window.Worker;
    window.decodeWorkerResults=[];
    window.imageReads=[];window.previewMessages=[];window.pdfRequests=[];window.imageBody=${JSON.stringify(png)};
    const origFetch=window.fetch;
    window.fetch=(url,opts)=>{if(url==='/api/pdf')pdfRequests.push(JSON.parse(opts.body));return origFetch(url,opts);};
    window.Worker=class {
      constructor(url,options){if(!String(url).endsWith('external-image-worker.mjs'))return new RealWorker(url,options);}
      postMessage(href){
        if(href.startsWith(${JSON.stringify(decodeRoot)})){
          this.worker=new RealWorker('/_test-image-decode-worker.mjs',{type:'module'});
          this.worker.onmessage=e=>{decodeWorkerResults.push([href,e.data.code || 'ok']);this.onmessage?.(e);};
          this.worker.onerror=e=>{decodeWorkerResults.push([href,e.message]);this.onerror?.(e);};
          return this.worker.postMessage(href);
        }
        imageReads.push(href);setTimeout(()=>this.onmessage?.({data:href.includes('missing')?{code:'http404'}:{size:67,data:imageBody}}),25);
      }
      terminate(){this.worker?.terminate();}
    };
  `});
  await browser.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  await browser.send('Page.navigate',{url:'http://localhost:'+server.address().port});
  await wait('window.mdEditor?.__mounted && window.mdEditorTools && window.mdEditorImages && window.mdPreviewController && document.querySelector("#md-wt-chart-menu")');
  const openChart = 'document.querySelector("[aria-controls=md-wt-chart-menu]").click()';
  const selectChart = label => 'document.querySelector('+JSON.stringify('#md-wt-chart-menu [aria-label="'+label+'"]')+').click()';
  assert.deepEqual(await evalPage('(()=>{'+
    'const original=HTMLInputElement.prototype.click;let picked=false;'+
    'HTMLInputElement.prototype.click=function(){picked=this.type==="file"&&this.classList.contains("md-image-picker");};'+
    'try{'+openChart+';const shown=!document.querySelector("#md-wt-chart-menu").hidden&&!picked;'+selectChart('本地图片')+';'+
    'return [shown,picked,document.querySelector("#md-wt-chart-menu").hidden];}finally{HTMLInputElement.prototype.click=original;}})()'),
    [true,true,true],'chart launcher opens only the submenu; Local Image opens the native picker');
  await evalPage('mdEditor.setValue('+JSON.stringify('# Toolbar\n\n![已有 {#fig:image-2}]('+png+')\n\n')+');mdEditor.setSelection(mdEditor.getValue().length);'+
    '(async()=>{const input=document.querySelector(".md-image-picker"),dt=new DataTransfer(),canvas=document.createElement("canvas");'+
    'canvas.width=canvas.height=2;const blob=await new Promise(resolve=>canvas.toBlob(resolve,"image/png"));'+
    'dt.items.add(new File([blob],"Screenshot.png",{type:"image/png"}));'+
    'input.files=dt.files;input.dispatchEvent(new Event("change",{bubbles:true}));})()');
  await wait('mdEditor.getValue().includes("![本地图片 {#fig:image-3}](data:image/png;base64,")');
  await evalPage(openChart+';'+selectChart('图片链接'));
  assert.equal(await evalPage('mdEditor.getValue().includes("![网络图片 {#fig:image-4}](https://md2pdf.qianjiye.de/icons/app-180.png)")'),true);
  const selected='(()=>{const s=mdEditor.getSelection();return mdEditor.getValue().slice(s.from,s.to)})()';
  assert.equal(await evalPage(selected),'https://md2pdf.qianjiye.de/icons/app-180.png');
  assert.equal(await evalPage('document.querySelector("dialog[open]")===null'),true);
  const mermaid = openChart+';'+selectChart('Mermaid 图表');
  const assertMermaid = async number => {
    assert.match(await evalPage('mdEditor.getValue()'),/\x60{3}mermaid/);
    assert.ok((await evalPage('mdEditor.getValue()')).includes('图：Mermaid 图表 {#fig:image-'+number+'}\n\n'));
    assert.equal(await evalPage(selected),'Mermaid 图表');
  };
  await evalPage('mdEditor.setSelection(mdEditor.getValue().length);'+mermaid);
  await assertMermaid(5);
  const triggerSlash='mdEditor.setValue('+JSON.stringify('# Slash\n\n/r')+');mdEditor.setSelection(mdEditor.getValue().length);mdEditor.focus()';
  await evalPage(triggerSlash);
  const slashMenu='.md-quick-actions:not(.md-preview-format-menu)';
  const slashVisible='document.querySelector('+JSON.stringify(slashMenu)+')?.style.visibility==="visible"';
  const clickSlash=action=>'document.querySelector('+JSON.stringify(slashMenu+' [data-action="'+action+'"]')+').click()';
  const slashButtons='[...document.querySelectorAll('+JSON.stringify(slashMenu+' button')+')]';
  await wait(slashVisible);
  assert.deepEqual(await evalPage(slashButtons+'.map(b=>b.getAttribute("aria-label"))'),['表格','本地图片','图片链接','Mermaid 图表']);
  assert.equal(await evalPage('[...document.querySelectorAll("#md-wt-chart-menu button")].every(b=>{'+
    'const match='+slashButtons+'.find(other=>other.getAttribute("aria-label")===b.getAttribute("aria-label"));'+
    'return Boolean(match?.querySelector("svg")?.children.length)&&match.querySelector("svg").outerHTML===b.querySelector("svg").outerHTML;})'),true);
  await evalPage(clickSlash('image-link'));
  assert.equal(await evalPage('mdEditor.getValue().includes("![网络图片 {#fig:image-1}](https://md2pdf.qianjiye.de/icons/app-180.png)") && !mdEditor.getValue().includes("/r")'),true);
  assert.equal(await evalPage(selected),'https://md2pdf.qianjiye.de/icons/app-180.png');
  assert.equal(await evalPage('document.querySelector('+JSON.stringify(slashMenu)+').hidden'),true);
  await wait(String.raw`mdPreviewController.state().ready && /<img[^>]*src="data:image\/png;base64,[^"]+" alt="网络图片/.test(document.querySelector("#preview").srcdoc)`);
  await evalPage(triggerSlash);
  await wait(slashVisible);
  assert.equal(await evalPage('(()=>{const original=HTMLInputElement.prototype.click;let picked=false;'+
    'HTMLInputElement.prototype.click=function(){picked=this.classList.contains("md-image-picker");};'+
    'try{'+clickSlash('image')+';return picked&&!mdEditor.getValue().includes("/r");}finally{HTMLInputElement.prototype.click=original;}})()'),true);
  await evalPage(triggerSlash);
  await wait(slashVisible);
  await evalPage(clickSlash('figure'));
  await assertMermaid(1);
  await evalPage('mdEditor.setSelection(mdEditor.getValue().length);'+openChart+';'+selectChart('图片链接'));
  assert.ok((await evalPage('mdEditor.getValue()')).includes('![网络图片 {#fig:image-2}]'));
  await evalPage('mdEditor.setValue("# Empty");mdEditor.setSelection(mdEditor.getValue().length);'+mermaid);
  await assertMermaid(1);
  assert.ok((await evalPage('mdEditor.getValue()')).startsWith('# Empty\n\n图：Mermaid 图表'));
  await wait('mdPreviewController.state().ready && document.querySelector("#preview").srcdoc.includes("图 1：Mermaid 图表")');
  if(!real) await evalPage('imageReads.length=0');
  await evalPage('mdEditor.setValue('+JSON.stringify('# Images\n\n![图片]('+fixture+')')+')');
  await wait(String.raw`mdEditor.getValue().includes("paper-layout.png") && mdPreviewController.state().ready && /<img[^>]*src="data:image\/png;base64,[^"]+" alt="图片/.test(document.querySelector("#preview").srcdoc)`);
  if(!real){
    assert.deepEqual(await evalPage('imageReads'),[fixture]);
    await evalPage('imageBody="server-changed";mdEditor.setValue(mdEditor.getValue()+"\\n\\nNew paragraph")');
    await wait('document.querySelector("#preview").srcdoc.includes("New paragraph") && mdPreviewController.state().ready');
    assert.deepEqual(await evalPage('imageReads'),[fixture]);
    if(!staticMode){
      await evalPage('void mdDownloadPdf()');
      await wait('pdfRequests.length === 1');
      assert.equal(await evalPage('pdfRequests[0].imageAssets['+JSON.stringify(fixture)+']'),png);
      await wait('!document.querySelector("#download")?.disabled');
    }
    await evalPage(`mdEditor.setValue('# Broken\\n\\n'+Array.from({length:3},(_,i)=>'![A'+i+']('+ ${JSON.stringify(broken)} +')').join('\\n\\n'))`);
    await wait('document.querySelector("#status").textContent.includes("图片链接加载失败") && mdPreviewController.state().ready');
    assert.equal(await evalPage('imageReads.filter(s=>s.includes("missing")).length'),1);
    assert.equal(await evalPage('(document.querySelector("#preview").srcdoc.match(/md-external-image-failed">图片链接不存在/g)||[]).length'),3);
    const visible=await missingImageVisibility();
    assert.equal(visible.length,3,JSON.stringify(visible));
    assert.ok(visible.every(image=>image.visibility==='visible'&&image.display!=='none'&&image.width>0&&image.centered&&image.summary===broken&&image.notALink&&image.lines>1),JSON.stringify(visible));
    await evalPage(`{const post=mdWorkspaceHosts.postPreview;mdWorkspaceHosts.postPreview=(message,...rest)=>{previewMessages.push(message);return post(message,...rest);};document.querySelector("#status button").click();}`);
    await wait('document.querySelector(".md-status-details[open]")?.textContent.includes("请确认链接可直接访问图片")');
    const footerGuide=await evalPage('document.querySelector(".md-status-details[open] p").textContent');
    assert.equal(await evalPage('previewMessages.filter(m=>m.type==="md2pdf-external-image-locate").length'),1);
    await evalPage('document.querySelector(".md-status-details[open]").close();mdMessages.open()');
    await wait('[...document.querySelectorAll("[data-entry]")].some(e=>e.textContent.includes("图片链接加载失败"))');
    await evalPage('[...document.querySelectorAll("[data-entry]")].find(e=>e.textContent.includes("图片链接加载失败")).click()');
    await wait('document.querySelector(".md-status-details[open]")');
    assert.equal(await evalPage('document.querySelector(".md-status-details[open] p").textContent'),footerGuide);
    assert.equal(await evalPage('previewMessages.filter(m=>m.type==="md2pdf-external-image-locate").length'),1);
    await evalPage('document.querySelector(".md-status-details[open]").close();mdMessages.open()');
    if(!staticMode){
      await evalPage('void mdDownloadPdf()');
      await wait('document.querySelector(".md-missing-sections-dialog[open]")?.textContent.includes("3 处图片未加载")');
      await evalPage('document.querySelector(".md-missing-sections-dialog .template-confirm-cancel").click()');
    }
    // Independent document scopes (including one resolved warning) share one UI row without rewriting history.
    await evalPage(`{
      const base={category:'preview',level:'warning',text:'图片链接加载失败。',key:'external-images'};
      mdMessages.publish({...base,run:'fixture-doc-a'});
      mdMessages.publish({...base,run:'fixture-doc-a'});
      mdMessages.resolve('preview','external-images','fixture-doc-a');
      mdMessages.publish({...base,run:'fixture-doc-b'});
      mdMessages.open();
    }`);
    const imageRow=`document.querySelector('[data-entry="preview-image-warning"]')?.closest('[role="row"]')`;
    await wait(`${imageRow}?.querySelector('.md-messages-count')?.textContent==='×4'`);
    assert.equal(await evalPage(`[...document.querySelectorAll('.md-messages-summary')].filter(e=>e.textContent==='图片链接加载失败。').length`),1);
    assert.equal(await evalPage(`${imageRow}.textContent.includes('已恢复')`),false);
    await evalPage(`${imageRow}.querySelector('.md-messages-count').click()`);
    await wait(`document.querySelector('.md-messages-time-dialog li[aria-setsize="4"]')`);
    await evalPage('document.querySelector(".md-messages-time-dialog[open]").close();mdMessages.open()');

    // Local references never fetch from the network and use their own warning and shared guide.
    const openEditor=async()=>{
      await evalPage("document.querySelector('[data-view-link=editor]').click()");
      await wait("!document.querySelector('[data-view=editor]').hidden");
    };
    await openEditor();
    const missingLocal='# Local\n\n![hello image](./relative.png)\n\n![absolute](file:///tmp/test-image.png)';
    const localRow="document.querySelector('[data-entry=\"preview-local-image-warning\"]')?.closest('[role=\"row\"]')";
    await evalPage('mdEditor.setValue('+JSON.stringify(missingLocal)+')');
    await wait('document.querySelector("#status").textContent.includes("图片未加载。") && mdPreviewController.state().ready');
    const localImages=await missingImageVisibility();
    assert.deepEqual(localImages.map(image=>image.text.split('。')[0]),['无法从相对路径读取图片','无法从本机路径读取图片']);
    assert.ok(localImages.every(image=>image.visibility==='visible'&&image.centered));
    assert.match(await evalPage('document.querySelector("#preview").srcdoc'),/<figcaption>图 1：hello image<\/figcaption>/);
    await evalPage('document.querySelector("#status button").click()');
    await wait('document.querySelector(".md-status-details[open]")?.textContent.includes("请重新插入本地或网络图片。")');
    assert.equal(await evalPage('previewMessages.filter(m=>m.key==="local-images").length'),1);
    await evalPage('document.querySelector(".md-status-details[open]").close();mdMessages.open()');
    await wait(localRow);
    assert.equal(await evalPage(localRow+'?.querySelector(".md-messages-count")?.textContent || ""'),'');
    assert.equal(await evalPage(imageRow+'?.querySelector(".md-messages-count")?.textContent'),'×4');
    await evalPage('document.querySelector(\'[data-entry="preview-local-image-warning"]\').click()');
    await wait('document.querySelector(".md-status-details[open]")?.textContent.includes("请重新插入本地或网络图片。")');
    assert.equal(await evalPage('previewMessages.filter(m=>m.key==="local-images").length'),1);
    await evalPage('document.querySelector(".md-status-details[open]").close()');
    await openEditor();
    if(!staticMode){
      await evalPage('void mdDownloadPdf()');
      await wait('document.querySelector(".md-missing-sections-dialog[open]")?.textContent.includes("2 处图片未加载")');
      await evalPage('document.querySelector(".md-missing-sections-dialog .template-confirm-cancel").click()');
    }
    await evalPage('mdEditor.setValue(mdEditor.getValue()+"\\n\\nReflow text")');
    await wait('document.querySelector("#preview").srcdoc.includes("Reflow text") && mdPreviewController.state().ready');
    await evalPage('mdMessages.open()');
    assert.equal(await evalPage(localRow+'?.querySelector(".md-messages-count")?.textContent || ""'),'');
    await openEditor();
    await evalPage('mdEditor.setValue("# Local fixed\\n\\nPlain text")');
    await wait('mdPreviewController.state().ready && !document.querySelector("#status").textContent.includes("图片未加载。")');
    await evalPage('mdMessages.open()');
    await wait(localRow+'?.textContent.includes("已恢复")');
    await openEditor();
    await evalPage('mdEditor.setValue('+JSON.stringify(missingLocal)+')');
    await wait('mdPreviewController.state().ready && document.querySelector("#status").textContent.includes("图片未加载。")');
    await evalPage('mdMessages.open()');
    await wait(localRow+'?.querySelector(".md-messages-count")?.textContent==="×2"');
  }
  if(!real){
    await evalPage('document.querySelector("[data-view-link=editor]").click()');
    await wait('!document.querySelector("[data-view=editor]").hidden');
    await evalPage('mdEditor.setValue('+JSON.stringify(decodeSource)+')');
    await wait('mdPreviewController.state().ready && document.querySelector("#preview").srcdoc.includes("Corrupt PNG")');
    assert.deepEqual(await evalPage('decodeWorkerResults'),[[decodeRoot+'valid.png','ok'],[decodeRoot+'corrupt.png','decode']]);
    assert.ok((await evalPage('document.querySelector("#preview").srcdoc')).includes('data:image/png;base64,'+validPng));
    const decodeFailures=await missingImageVisibility();
    assert.equal(decodeFailures.length,1,JSON.stringify(decodeFailures));
    assert.ok(decodeFailures[0].text.startsWith('图片文件无法解码。') && decodeFailures[0].summary===decodeRoot+'corrupt.png');
    if(!staticMode){
      await evalPage('window.beforeDecodePdf=pdfRequests.length; void mdDownloadPdf()');
      await wait('document.querySelector(".md-missing-sections-dialog[open]")?.textContent.includes("1 处图片未加载")');
      await evalPage('document.querySelector(".md-missing-sections-dialog .primary").click()');
      await wait('pdfRequests.length === beforeDecodePdf + 1 && !document.querySelector("#download")?.disabled');
      const assets=await evalPage('pdfRequests.at(-1).imageAssets');
      assert.deepEqual(assets,{[decodeRoot+'valid.png']:'data:image/png;base64,'+validPng});
      await cliDecodeAcceptance();
    }
  }
  if(publicFailures){
    const cases=[
      ['https://raw.githubusercontent.com/jiyeqian/md2pdf/main/docs/showcase/no-such-image-md2pdf.png','图片链接不存在（HTTP 404）。'],
      ['https://httpbingo.org/status/410','图片链接已失效（HTTP 410）。'],
      ['https://httpbingo.org/status/401','图片需要登录（HTTP 401）。'],
      ['https://httpbingo.org/status/403','图片服务器拒绝访问（HTTP 403）。'],
      ['https://httpbingo.org/status/503','图片服务器暂时不可用。'],
      ['https://httpbingo.org/html','链接返回的是网页，不是图片。'],
      ['https://httpbingo.org/xml','仅支持 PNG、JPEG、GIF、WebP。'],
      ['https://httpbingo.org/base64/iVBORw0KGgoAAAANSUhEUgAAAAEAAAAB','图片文件无法解码。'],
      ['https://httpbingo.org/base64/iVBORw0KGgoAAAANSUhEUgAAH0AAAB9ACAIAAAAAAAAA','图片分辨率过大。'],
      ['https://httpbingo.org/redirect/1','无法读取图片。'],
      ['https://upload.wikimedia.org/wikipedia/commons/3/3f/Fronalpstock_big.jpg','图片超过 10 MiB。'],
      ['https://httpbingo.org/delay/10s','图片加载超时。'],
      ['http://example.com/image.png','仅支持公开的 HTTPS 图片直链。']
    ];
    for(const [href,reason] of cases){
      await evalPage('mdEditor.setValue('+JSON.stringify('# 验收\n\n![hello]('+href+')')+')');
      await wait('mdPreviewController.state().ready && document.querySelector("#preview").srcdoc.includes('+JSON.stringify('md-external-image-failed">'+reason)+')');
      const results=await missingImageVisibility();
      assert.ok(results.some(i=>i.text.startsWith(reason)&&i.visibility==='visible'&&i.centered&&i.summary===href&&i.notALink),JSON.stringify({href,reason,results}));
      console.log('✓',reason,href);
    }
  }
  console.log((staticMode?'静态':'服务器')+(real?'真实外链':'受控快照、多处失败和交互')+'验证通过');
} finally {
  await browser.stop();
  if(app)await app.close();
  else if(server)await new Promise(resolve=>server.close(resolve));
  await rm(temp,{recursive:true,force:true});
}
