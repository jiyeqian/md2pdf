import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { startStaticServer } from '../src/static-server.mjs';
import { Chrome, findChrome } from '../src/chrome.mjs';
const app=createApp(), temp=await mkdtemp(path.join(os.tmpdir(),'md2pdf-cloud-status-')); let browser, staticServer;
const evaluate=async expression=>{const result=await browser.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});assert.equal(result.exceptionDetails,undefined,JSON.stringify(result.exceptionDetails));return result.result.value;};
const wait=async expression=>{for(let n=0;n<300;n++){try{if(await evaluate(`Boolean(${expression})`))return;}catch{}await new Promise(resolve=>setTimeout(resolve,50));}throw new Error('Timeout: '+expression);};
const geometry=()=>evaluate(`(()=>{const p=document.querySelector('.editor-panel'),r=p.getBoundingClientRect(),h=p.querySelector('.panel-heading'),t=p.querySelector('.md-wt-toolbar');return {heading:h.getBoundingClientRect().height,toolbarTop:t.getBoundingClientRect().top-r.top,toolbarHeight:t.getBoundingClientRect().height,buttons:[...p.querySelectorAll('.panel-heading button,.md-wt-toolbar button')].map(b=>{const x=b.getBoundingClientRect();return [Math.round(x.left-r.left),Math.round(x.top-r.top),Math.round(x.width),Math.round(x.height)]}),overflow:document.documentElement.scrollWidth>innerWidth}})()`);
const source=`(()=>{const native=fetch.bind(window);window.testMode='unconfigured';window.cloudMotions=[];const animate=Element.prototype.animate;Element.prototype.animate=function(frames,options){if(this.classList.contains('md-cloud-panel-status'))cloudMotions.push(frames.map(x=>x.height));return animate.call(this,frames,options)};window.msal={InteractionRequiredAuthError:class extends Error{},PublicClientApplication:class{async initialize(){} async acquireTokenPopup(){return {account:{username:'mock@example.test'},accessToken:'fake'}} async acquireTokenSilent(){if(testMode==='verylong')throw new Error('长错误'+('abcdef'.repeat(200))+'结束标记');return {accessToken:'fake'}}}};window.fetch=async (value,options)=>{const url=String(value);if(url.includes('onedrive-config.json'))return new Response(JSON.stringify(testMode==='unconfigured'?{}:{clientId:'fake',redirectUri:new URL('onedrive-callback.html',location.href).href}));if(!url.startsWith('https://graph.microsoft.com/')&&!url.startsWith('https://public-sn3302.files.1drv.com/'))return native(value,options);const json=x=>new Response(JSON.stringify(x),{headers:{'Content-Type':'application/json'}});if(url.includes('/special/approot'))return json({id:'root'});if(url.includes('/children?'))return json({value:[{id:'cloud',name:'cloud.md',eTag:'tag',file:{},size:3}]});if(url.includes('/items/cloud?'))return json({id:'cloud',name:'cloud.md',eTag:'tag','@microsoft.graph.downloadUrl':testMode==='long'?'https://'+(['a'.repeat(60),'b'.repeat(60),'c'.repeat(60)].join('.'))+'.evil.test/file?secret=hidden':'https://public-sn3302.files.1drv.com/file'});return new Response('# 云端文档');};})();`;
try{
 await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));staticServer=await startStaticServer({directory:path.resolve('dist/static'),port:0});
 await mkdir('/private/tmp/md2pdf-cloud-status',{recursive:true});
 for(const [name,base] of [['node',`http://127.0.0.1:${app.server.address().port}`],['static',`http://127.0.0.1:${staticServer.address().port}`]])for(const [width,height] of [[1440,900],[390,900],[320,900],[390,568]]){
  browser=new Chrome(findChrome(),temp);await browser.start();await browser.send('Emulation.setDeviceMetricsOverride',{width,height,deviceScaleFactor:1,mobile:false});await browser.send('Page.addScriptToEvaluateOnNewDocument',{source});await browser.send('Page.navigate',{url:base+'/'});await wait('window.mdDrafts && window.mdEditor && window.mdOneDrive');
  await evaluate('window.mdOneDrive.open()');await wait(`document.querySelector('.md-cloud-panel-error')?.textContent.includes('未配置')`);const before=await geometry();
  await evaluate(`testMode='ok'; [...document.querySelectorAll('.md-cloud-panel-button')].find(x=>x.textContent==='重试').click()`);
  await wait(`[...document.querySelectorAll('.md-cloud-panel-button')].some(x=>x.textContent==='连接 OneDrive'&&!x.disabled)`);
  await evaluate(`[...document.querySelectorAll('.md-cloud-panel-button')].find(x=>x.textContent==='连接 OneDrive').click()`);
  await wait(`document.querySelector('.md-cloud-panel-file')`); assert.deepEqual(await geometry(),before);
  await evaluate(`document.querySelector('.md-cloud-panel-file').click()`);
  if (width <= 600) {
    await wait(`document.querySelector('#editor-assistant').hidden && mdEditor.getValue()==='# 云端文档'`);
    await evaluate("mdOneDrive.open('editor')");
  }
  await wait(`document.querySelector('.md-cloud-panel-status')?.textContent.includes('已打开')`);
  await wait(`cloudMotions.some(x=>x[0]==='0px'&&x[1]==='28px') && cloudMotions.some(x=>x[0]==='28px'&&x[1]==='0px')`);
  await wait(`document.querySelector('.md-cloud-panel-status').dataset.visible==='false'`);
  if(width===1440){
    const sidebar = `document.querySelector('.md-cloud-panel').closest('.md-panel-sidebar')`;
    await evaluate(`${sidebar}.querySelector('.md-sidebar-close').click();
      mdEditor.setValue('# 云端文档\\n![缺失图片](images/missing.jpeg)');`);
    await wait(`document.querySelector('#status').textContent.includes('预览缺少图片')`);
    assert.equal(await evaluate(`${sidebar}.hidden`),true,'background cloud image failures leave the sidebar closed');
    await evaluate(`mdMessages.open()`);
    await wait(`document.querySelector('#md-messages-panel:not([hidden])')?.textContent.includes('云端图片加载失败')`);
    await evaluate(`document.querySelector('#editor-link-top').click()`);
    await wait(`!document.querySelector('[data-view="editor"]').hidden`);
    await evaluate(`mdOneDrive.open('editor')`);
    await wait(`document.querySelector('.md-cloud-panel-error')?.textContent.includes('云端图片加载失败')`);
    await evaluate(`mdEditor.setValue('# 云端文档')`);
    await wait(`!document.querySelector('.md-cloud-panel-error') && document.querySelector('#status').textContent==='预览排版完成。'`);
  }
  await evaluate(`testMode='long';window.mdOneDrive.open()`);await wait(`document.querySelector('.md-cloud-panel-file')`);const opened=await geometry();
  await browser.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await browser.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  const tips=await evaluate(`(() => {
    const name = document.querySelector('.md-cloud-panel-name');
    const stem = name.firstElementChild;
    name.tabIndex = -1;
    const focusTip = () => {
      name.focus({preventScroll:true});
      const text = document.querySelector('.md-ui-tip')?.textContent ?? null;
      name.blur();
      return text;
    };
    const complete = focusTip();
    stem.style.maxWidth = '1px';
    const clipped = focusTip();
    stem.style.maxWidth = '';
    return {complete, clipped, filename:name.textContent, cleared:!document.querySelector('.md-ui-tip')};
  })()`);
  assert.deepEqual(tips,{complete:null,clipped:tips.filename,filename:tips.filename,cleared:true});
  await evaluate(`document.querySelector('.md-cloud-panel-file').click()`);await wait(`document.querySelector('.md-cloud-panel-error')?.textContent.includes('下载地址不受支持')`);assert.deepEqual(await geometry(),opened);
  const detail=await evaluate(`(()=>{const d=document.querySelector('.md-cloud-panel-error'),p=d.closest('.md-sidebar-content');return {text:d.textContent,width:d.getBoundingClientRect().width,panel:p.getBoundingClientRect().width,overflow:document.documentElement.scrollWidth>innerWidth}})()`);assert.ok(!detail.text.includes('secret')&&!detail.text.includes('evil.test')&&detail.width<=detail.panel&&!detail.overflow,JSON.stringify(detail));
  const shot=await browser.send('Page.captureScreenshot',{format:'png'});await writeFile(`/private/tmp/md2pdf-cloud-status/${name}-${width}-${height}.png`,Buffer.from(shot.data,'base64'));
  if(name==='node' && width===390 && height===568){
    await evaluate(`testMode='verylong';document.querySelector('.md-cloud-panel-file').click()`);await wait(`document.querySelector('.md-cloud-panel-error')?.textContent.includes('OneDrive 操作失败')`);
    const long=await evaluate(`(()=>{const d=document.querySelector('.md-cloud-panel-error'),body=d.closest('.md-cloud-panel-status');return {length:d.textContent.length,scroll:body.scrollHeight,client:body.clientHeight,reachedEnd:d.textContent.includes('结束标记'),editor:mdEditor.getValue()}})()`);
    assert.ok(long.length<150&&!long.reachedEnd&&long.editor==='# 云端文档',JSON.stringify(long));assert.deepEqual(await geometry(),opened);
  }
  if(width===390 && height===568){
    const others=await evaluate(`(()=>{const text='https://example.test/'+('x'.repeat(900));const selectors=['#draft-save-status','#status'];window.mdStatus.set('editor','images',text,{level:'error'});window.mdStatus.set('preview','render',text,{level:'error'});return selectors.map(selector=>{const node=document.querySelector(selector);const box=node.getBoundingClientRect(),parent=node.parentElement.getBoundingClientRect(),style=getComputedStyle(node);return {selector,width:box.width,parentWidth:parent.width,height:box.height,scrollWidth:node.scrollWidth,clientWidth:node.clientWidth,scrollHeight:node.scrollHeight,clientHeight:node.clientHeight,overflow:style.overflow,textOverflow:style.textOverflow,whiteSpace:style.whiteSpace,documentOverflow:document.documentElement.scrollWidth>innerWidth};})})()`);
    for(const item of others) assert.ok(item.width<=item.parentWidth && item.height<=32 && item.overflow!=='visible' && item.textOverflow==='ellipsis' && item.whiteSpace==='nowrap' && !item.documentOverflow,JSON.stringify(item));
    assert.ok(others.find(item=>item.selector==='#status').width>0,JSON.stringify(others));
    assert.deepEqual(await geometry(),opened);
  }
  await browser.stop();browser=null;
 }
 console.log('OneDrive status geometry and safe long error passed for Node/static desktop/mobile');
}finally{if(browser)await browser.stop();await new Promise(resolve=>app.server.close(resolve));if(staticServer)await new Promise(resolve=>staticServer.close(resolve));await rm(temp,{recursive:true,force:true});}
