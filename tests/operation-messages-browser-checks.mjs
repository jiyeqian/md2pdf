
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chrome, findChrome } from '../src/chrome.mjs';
import { createApp } from '../src/server.mjs';
import { buildStatic } from '../src/static-build.mjs';
import { startStaticServer } from '../src/static-server.mjs';

const app = createApp({chromeFactory:()=>({async start(){},async stop(){},async printHtml(html){
  if (!html.includes('window.__md2pdfAllowFontFallback=true'))
    throw Object.assign(new Error('simulated missing font'),{code:'GB_FONT_MISSING',fonts:['方正书宋_GBK']});
  return Buffer.from('%PDF-test');
}})});
const {directory} = await buildStatic();
const staticServer = await startStaticServer({directory,port:0});
const temp = await mkdtemp(join(tmpdir(),'md2pdf-operation-results-'));
const chrome = new Chrome(findChrome(),temp);
const ev = async expression => {
  const r = await chrome.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  assert.equal(r.exceptionDetails,undefined,JSON.stringify(r.exceptionDetails));
  return r.result.value;
};
const until = async expression => {
  for(let i=0;i<260;i++) {
    try { if (await ev('(async()=>Boolean('+expression+'))()')) return; }
    catch(error) { if (!/context|navigated|Cannot find/.test(error.message)) throw error; }
    await new Promise(r=>setTimeout(r,50));
  }
  throw new Error('Timeout: '+expression);
};
const row = result => `[...document.querySelectorAll('.md-messages-summary')].find(x=>x.textContent===${JSON.stringify(result)})`;
const q = selector => 'document.querySelector('+JSON.stringify(selector)+')';
const click = selector => ev(q(selector)+'.click()');

try {
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  await chrome.start();
  await chrome.send('Network.enable');
  await chrome.send('Network.setCacheDisabled',{cacheDisabled:true});
  await chrome.send('Page.addScriptToEvaluateOnNewDocument',{source:`
    Object.defineProperty(navigator,'standalone',{get:()=>true});
    Object.defineProperty(navigator,'canShare',{value:()=>true});
    Object.defineProperty(navigator,'share',{value:async()=>{throw new DOMException('private share error',window.abortShare?'AbortError':'NotAllowedError')}});
    window.msal={PublicClientApplication:class {
      async initialize(){}
      async acquireTokenPopup(){throw Object.assign(new Error('private account data'),{errorCode:window.cancelLogin?'user_cancelled':'popup_failed'});}
      async clearCache(){}
    }};
    if (location.search.includes('force-editor-fallback')) {
      let vendor;
      Object.defineProperty(window,'MDEditorVendor',{configurable:true,get:()=>vendor,set:value=>{
        const view=new Proxy(value.EditorView,{construct(){throw new Error('private editor initialization fault');}});
        vendor=Object.create(value,{EditorView:{value:view}});
      }});
    }
    const nativeFetch = fetch.bind(window);
    window.fetch = (input, options) => String(input).includes('onedrive-config.json')
      ? Promise.resolve(new Response(JSON.stringify({clientId:'fake',redirectUri:new URL('onedrive-callback.html',location.href).href})))
      : nativeFetch(input,options);
  `});
  for(const [runtime,port] of [['node',app.server.address().port],['static',staticServer.address().port]]) {
    const base = 'http://127.0.0.1:'+port+'/';
    await chrome.send('Page.navigate',{url:base});
    await until('window.mdEditor && window.mdDrafts && window.mdDoiCitation && window.mdAppShell && window.mdOneDrive');
    await ev("mdDoiCitation.open(); document.querySelector('#md-doi-input').value='invalid secret'");
    for(let i=0;i<2;i++) await click('.md-doi-dialog button[type=submit]');
    await until(q('.md-doi-dialog[open] .md-operation-result')+"?.textContent==='DOI 无法识别。'");
    await click('.md-doi-dialog[open] .md-operation-result');
    assert.match(await ev(q('.md-doi-dialog .md-operation-guidance:not([hidden])')+'.textContent'),/请输入 DOI 编号/);
    assert.equal(await ev("document.querySelectorAll('dialog[open]').length"),1);
    await ev(`document.querySelector('#md-doi-input').value='10.1000/182'; [...document.querySelectorAll('.md-doi-dialog button')].find(b=>b.textContent==='插入手动 BibTeX').click();`);
    await until(q('.md-doi-message--manual .md-operation-result')+"?.textContent==='BibTeX 校验失败。'");
    await ev(`document.querySelector('#md-doi-input').value='10.1000/182'; mdEditor.setValue('# 文档已修改'); [...document.querySelectorAll('.md-doi-dialog button')].find(b=>b.textContent==='仅插入 DOI').click();`);
    await until(q('.md-doi-dialog[open] .md-operation-result')+"?.textContent==='DOI 引用未插入。'");
    await ev('mdDoiCitation.close()');
    await ev("(()=>{const replace=mdEditor.replaceRange; mdEditor.replaceRange=()=>{throw new Error('private editor payload')}; try { mdEditorTools.insert('bold'); } finally { mdEditor.replaceRange=replace; }})()");
    await until(q('#draft-save-status')+"?.textContent.includes('工具栏内容未插入。')");
    await until('!'+q('.md-doi-dialog[open]'));

    await ev("mdAppShell.offerFile(new File(['test'],'private-name.pdf',{type:'application/pdf'})); window.abortShare=true");
    await click('dialog .app-file-actions .primary');
    await until("!document.querySelector('dialog .app-file-actions .primary').disabled");
    assert.equal(await ev("Boolean(document.querySelector('dialog[open] .md-operation-result'))"),false);
    await ev('window.abortShare=false');
    await click('dialog .app-file-actions .primary');
    await until(q('dialog[open] .md-operation-result')+"?.textContent==='PDF 分享失败。'");
    await ev("document.querySelector('dialog[aria-label=\"保存或分享文件\"]').close()");

    await ev("mdOneDriveAction('open','editor'); window.cancelLogin=true");
    const login = "[...document.querySelectorAll('.md-cloud-panel button')].find(b=>b.textContent==='连接 OneDrive')";
    await until(login+' && !'+login+'.disabled');
    await ev(login+'.click()');
    await until(q('.md-cloud-panel-status')+"?.textContent.includes('OneDrive 登录已取消。')");
    await ev('window.cancelLogin=false;'+login+'.click()');
    await until(q('.md-cloud-panel-status')+"?.textContent.includes('OneDrive 登录失败。')");
    await click('.md-cloud-message-details');
    await until(q('.md-status-details[open] > p')+"?.textContent==='请重新连接 OneDrive。'");
    await click('.md-status-details .template-confirm-cancel');

    if (runtime==='node') {
      await ev("mdEditor.setValue('# 导出验收')");
      await until(q('#download')+' && !'+q('#download')+'.disabled');
      const download = "document.querySelectorAll('div[aria-label=\"打印或下载 PDF\"] button')[1]";
      await ev(q('#download')+'.click();'+download+'.click()');
      await until(q('.font-error-dialog[open]'));
      await click('.font-error-dialog .template-confirm-cancel');
      await until(q('#status')+"?.textContent.includes('已取消 PDF 下载。')");
      await ev(q('#download')+'.click();'+download+'.click()');
      await until(q('.font-error-dialog[open]'));
      await click('.font-error-dialog .primary');
      await until("document.querySelector('dialog[aria-label=\"保存或分享文件\"][open]')");
      await ev("document.querySelector('dialog[aria-label=\"保存或分享文件\"]').close()");
      await until(q('#status')+"?.textContent.includes('PDF 已使用替代字体生成。')");
    }
    const expected = [
      ['editor','DOI 无法识别。'],['editor','BibTeX 校验失败。'],['editor','DOI 引用未插入。'],
      ['editor','工具栏内容未插入。'],['preview','PDF 分享失败。'],['cloud','OneDrive 登录失败。'],
      ...(runtime==='node'?[['preview','PDF 已使用替代字体生成。']]:[])
    ];
    await until(`await new Promise((resolve,reject)=>{
      const req=indexedDB.open('md2pdf-messages');
      req.onerror=()=>reject(req.error);
      req.onsuccess=()=>{
        const db=req.result;
        const get=db.transaction('records').objectStore('records').getAll();
        get.onsuccess=()=>{db.close();resolve(${JSON.stringify(expected.map(([,result])=>result))}.every(text=>get.result.some(r=>r.text===text)));};
        get.onerror=()=>{db.close();reject(get.error);};
      };
    })`);
    await ev('window.beforeReload=true');
    await chrome.send('Page.reload');
    await until('!window.beforeReload && window.mdMessages && window.mdEditor');
    await ev('window.mdMessages.open()');
    for(const [source,result] of expected) {
      await click('.md-messages-strip [data-filter="source"][data-value="'+source+'"]');
      const match = row(result);
      await until(match);
      assert.equal(await ev(match+".parentElement.querySelector('.md-messages-count')?.textContent"),result==='DOI 无法识别。'?'×2':undefined);
      await ev(match+'.click()');
      await until(q('.md-status-details[open]'));
      assert.doesNotMatch(await ev(q('.md-status-details[open]')+'.textContent'),/private|invalid secret/);
      await click('.md-status-details .template-confirm-cancel');
      await until('!'+q('.md-status-details'));
    }

    await chrome.send('Network.setBlockedURLs',{urls:['*onedrive-ui.mjs']});
    await ev('window.beforeReload=true');
    await chrome.send('Page.reload');
    await until('!window.beforeReload && window.mdOneDriveAction && window.mdEditor');
    await ev("mdOneDriveAction('open','preview')");
    await until(q('#status')+"?.textContent==='OneDrive 无法打开。'");
    await chrome.send('Network.setBlockedURLs',{urls:[]});
    await ev('window.beforeReload=true');
    await chrome.send('Page.navigate',{url:base+'?force-editor-fallback'});
    await until("!window.beforeReload && "+q('#draft-save-status')+"?.textContent.includes('已切换为纯文本编辑。')");
    assert.equal(await ev("Boolean(document.querySelector('.cm-editor'))"),false);
    await ev('window.mdMessages.open()');
    await until(row('已切换为纯文本编辑。'));
    console.log('PASS '+runtime+': operation messages, counts, persisted guidance, cancellation, OneDrive loading and editor fallback');
  }
} finally {
  await chrome.stop();
  await app.close();
  await new Promise(resolve=>staticServer.close(resolve));
  await rm(temp,{recursive:true,force:true});
}

