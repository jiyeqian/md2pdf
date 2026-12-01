import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Chrome, findChrome } from '../src/chrome.mjs';
import { createApp } from '../src/server.mjs';
import { buildStatic } from '../src/static-build.mjs';
import { startStaticServer } from '../src/static-server.mjs';

const temp = await mkdtemp(path.join(os.tmpdir(), 'md2pdf-messages-'));
const app = createApp({ publicHost:'', lanHost:'' });
let staticServer;
const condition = async (evaluate, expression) => {
  for (let attempt = 0; attempt < 240; attempt++) {
    if (await evaluate(`Boolean(${expression})`)) return;
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail(expression);
};

try {
  const { directory } = await buildStatic();
  staticServer = await startStaticServer({ directory, port:0 });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  for (const [name, port] of [['node', app.server.address().port], ['static', staticServer.address().port]]) {
    const browser = new Chrome(findChrome(), temp);
    try {
      await browser.start();
      const evaluate = async expression => {
        const result = await browser.send('Runtime.evaluate', { expression, returnByValue:true, awaitPromise:true });
        assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
        return result.result.value;
      };
      const wait = expression => condition(evaluate, expression);
      const url = 'http://127.0.0.1:' + port;
      await browser.send('Emulation.setDeviceMetricsOverride', { width:1440, height:960, deviceScaleFactor:1, mobile:false });
      await browser.send('Page.navigate', { url });
      await wait('window.mdMessages && window.mdStatus && window.mdEditor && window.mdDrafts && window.__MD2PDF_PREVIEW_READY__');
      await evaluate(`mdEditor.setValue('# 消息中心测试');`);
      await wait(`window.__MD2PDF_PREVIEW_READY__ && document.querySelector('#preview').srcdoc.includes('消息中心测试')`);

      // A later background layout update cannot override a different operation.
      const longText = '保存失败 ' + 'SAMPLE_PRIVATE_'.repeat(50);
      await evaluate(`mdStatus.set('editor','save',${JSON.stringify(longText)},{level:'error',history:'保存 Markdown 失败。'});
        mdStatus.set('preview','export','下载失败。',{level:'error',history:'PDF 下载失败。'});
        mdEditor.setValue('# 消息中心测试二');`);
      await wait(`window.__MD2PDF_PREVIEW_READY__ && document.querySelector('#preview').srcdoc.includes('消息中心测试二')`);
      assert.equal(await evaluate(`document.querySelector('#status').textContent`), '下载失败。');
      assert.equal(await evaluate(`document.querySelector('#draft-save-status').textContent`), longText);

      const trigger = 'document.querySelector(".md-messages-trigger")';
      const panel = 'document.querySelector("#md-messages-panel")';
      await evaluate(`${trigger}.click()`);
      assert.equal(await evaluate(`${panel}.hidden`), false);
      assert.ok(await evaluate(`${panel}.textContent.includes('保存 Markdown 失败。') && ${panel}.textContent.includes('PDF 下载失败。')`), 'history shows editor and preview failures');
      assert.equal(await evaluate(`sessionStorage.getItem('md2pdf.message-center.v1').includes('SAMPLE_PRIVATE')`), false);
      await evaluate(`const filter=${panel}.querySelector('select');filter.value='editor';filter.dispatchEvent(new Event('change'));`);
      assert.ok(await evaluate(`${panel}.textContent.includes('保存 Markdown 失败。') && !${panel}.textContent.includes('PDF 下载失败。')`), 'editor category filters out preview entries');
      await evaluate(`${panel}.querySelector('[data-action=read]').click()`);
      assert.equal(await evaluate(`${trigger}.querySelector('.md-messages-dot').hidden`), true);
      await browser.send('Input.dispatchKeyEvent', { type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27 });
      assert.ok(await evaluate(`${panel}.hidden && document.activeElement === ${trigger}`), 'Escape returns focus to the message button');

      await browser.send('Emulation.setDeviceMetricsOverride', { width:320, height:660, deviceScaleFactor:1, mobile:false });
      const narrow = await evaluate(`(() => {
        const node=document.querySelector('#draft-save-status'), bar=node.closest('.editor-footer');
        return {width:node.getBoundingClientRect().width, barWidth:bar.getBoundingClientRect().width,
          height:bar.getBoundingClientRect().height, ellipsis:getComputedStyle(node).textOverflow, whiteSpace:getComputedStyle(node).whiteSpace,
          overflow:document.documentElement.scrollWidth-innerWidth, triggerRight:${trigger}.getBoundingClientRect().right, viewport:innerWidth};
      })()`);
      assert.ok(narrow.width<narrow.barWidth && narrow.height<=36 && narrow.ellipsis==='ellipsis' &&
        narrow.whiteSpace==='nowrap' && narrow.overflow<=0 && narrow.triggerRight<=narrow.viewport, JSON.stringify(narrow));
      await evaluate(`document.querySelector('#draft-save-status button').click()`);
      assert.ok(await evaluate(`document.querySelector('.md-status-details[open]').textContent.includes('SAMPLE_PRIVATE_')`), 'details show the full local error');
      await evaluate(`document.querySelector('.md-status-details button').click();mdStatus.set('editor','save','保存完成',{level:'success'});`);
      assert.equal(await evaluate(`document.querySelector('#draft-save-status').textContent`), '保存完成');
      await evaluate(`${trigger}.click()`);
      assert.ok(await evaluate(`(() => {const r=${panel}.getBoundingClientRect();return r.left>=0&&r.right<=innerWidth&&r.bottom<=innerHeight})()`), 'message center fits on a narrow screen');
      await evaluate(`${panel}.querySelector('[data-action=clear]').click();${panel}.querySelector('[data-action=undo]').click()`);
      assert.ok(await evaluate(`${panel}.textContent.includes('保存 Markdown 失败。')`), 'clear can be undone');
      await evaluate(`for(let index=0;index<55;index++) mdMessages.publish({category:'system',level:'warning',text:'系统通知 '+index,key:'fixture-'+index});`);
      assert.equal(await evaluate(`JSON.parse(sessionStorage.getItem('md2pdf.message-center.v1')).length`), 50);
      await evaluate(`mdMessages.publish({category:'system',level:'warning',text:'系统通知 54',key:'fixture-54'});`);
      assert.equal(await evaluate(`JSON.parse(sessionStorage.getItem('md2pdf.message-center.v1'))[0].count`), 2);
      await browser.send('Page.reload');
      await wait(`window.mdMessages && window.mdCreateFromTemplate && ${trigger} && !${trigger}.querySelector('.md-messages-dot').hidden`);
      assert.equal(await evaluate(`JSON.parse(sessionStorage.getItem('md2pdf.message-center.v1'))[0].count`), 2);
      await evaluate(`document.querySelector('#examples-link-top').click();`);
      await wait(`document.querySelector('.template-library-page')?.hidden === false`);
      await evaluate(`${trigger}.click()`);
      await wait(`${panel}?.hidden === false`);
      assert.ok(await evaluate(`${panel}.textContent.includes('系统通知 54')`), 'template view shares the current history');
      console.log('PASS message center history, filtering, focus and small-screen layout:', name);
    } finally { await browser.stop(); }
  }
} finally {
  await app.close();
  if (staticServer) await new Promise(resolve => staticServer.close(resolve));
  await rm(temp, { recursive:true, force:true });
}
