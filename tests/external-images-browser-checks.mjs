import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { createApp } from '../src/server.mjs';
import { buildStatic } from '../src/static-build.mjs';
import { startStaticServer } from '../src/static-server.mjs';
import { Chrome, findChrome } from '../src/chrome.mjs';
const temp=await mkdtemp('/private/tmp/md2pdf-images-');
const real=process.argv.includes('--public');
const staticMode=process.argv.includes('--static');
const fixture='https://raw.githubusercontent.com/jiyeqian/md2pdf/main/docs/showcase/paper-layout.png';
const broken='https://images.example.org/missing.png';
const png='data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aWQAAAABJRU5ErkJggg==';
const app=staticMode?null:createApp();
let server;
const browser=new Chrome(findChrome(),temp);
try {
  if(staticMode){const {directory}=await buildStatic();server=await startStaticServer({directory,port:0});}
  else {server=app.server;await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));}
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
            expression:`[...document.querySelectorAll('.pagedjs_pages .md-external-image-failed')].map(e=>({text:e.textContent,visibility:getComputedStyle(e).visibility,display:getComputedStyle(e).display,width:e.getBoundingClientRect().width}))`,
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
    window.imageReads=[];window.previewMessages=[];window.pdfRequests=[];window.imageBody=${JSON.stringify(png)};
    const origFetch=window.fetch;
    window.fetch=(url,opts)=>{if(url==='/api/pdf')pdfRequests.push(JSON.parse(opts.body));return origFetch(url,opts);};
    window.Worker=class {
      constructor(url,options){if(!String(url).endsWith('external-image-worker.mjs'))return new RealWorker(url,options);}
      postMessage(href){imageReads.push(href);setTimeout(()=>this.onmessage?.({data:href.includes('missing')?{code:'missing'}:{size:67,data:imageBody}}),25);}
      terminate(){}
    };
  `});
  await browser.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1000,deviceScaleFactor:1,mobile:false});
  await browser.send('Page.navigate',{url:'http://localhost:'+server.address().port});
  await wait('window.mdEditor?.__mounted && window.mdPreviewController && document.querySelector(".md-image-insert")');
  assert.equal(await evalPage(`(()=>{
    const original=HTMLInputElement.prototype.click;
    let picked=false;
    HTMLInputElement.prototype.click=function(){picked=this.type==='file'&&this.classList.contains('md-image-picker');};
    try{document.querySelector('.md-image-insert').click();}finally{HTMLInputElement.prototype.click=original;}
    return picked&&!document.querySelector('.md-image-source');
  })()`),true,'toolbar action directly opens the native local image picker');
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
    assert.equal(await evalPage('(document.querySelector("#preview").srcdoc.match(/md-external-image-failed">图片链接已失效/g)||[]).length'),3);
    const visible=await missingImageVisibility();
    assert.equal(visible.length,3,JSON.stringify(visible));
    assert.ok(visible.every(image=>image.visibility==='visible'&&image.display!=='none'&&image.width>0),JSON.stringify(visible));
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
  }
  console.log((staticMode?'静态':'服务器')+(real?'真实外链':'受控快照、多处失败和交互')+'验证通过');
} finally {
  await browser.stop();
  if(app)await app.close();
  else if(server)await new Promise(resolve=>server.close(resolve));
  await rm(temp,{recursive:true,force:true});
}
