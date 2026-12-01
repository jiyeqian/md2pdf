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
    if (await evaluate(`(async () => Boolean(await (${expression})))()` )) return;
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

      const trigger = 'document.querySelector(".md-messages-trigger")';
      const panel = 'document.querySelector("#md-messages-panel")';
      await evaluate(`mdMessages.publish({category:'editor',level:'error',text:'保存失败。',key:'save'});
        mdMessages.publish({category:'preview',level:'warning',text:'预览警告。',key:'preview'});`);
      await evaluate(`${trigger}.click()`);
      await wait(`${panel}.hidden === false`);
      assert.ok(await evaluate(`${panel}.textContent.includes('保存失败。') && ${panel}.textContent.includes('预览警告。')`));
      await evaluate(`const filter=${panel}.querySelector('[data-filter=source]');filter.value='editor';filter.dispatchEvent(new Event('change'));`);
      assert.ok(await evaluate(`${panel}.textContent.includes('保存失败。') && !${panel}.textContent.includes('预览警告。')`));
      await evaluate(`const levelFilter=${panel}.querySelector('[data-filter=level]');levelFilter.value='warning';levelFilter.dispatchEvent(new Event('change'));`);
      assert.ok(await evaluate(`${panel}.textContent.includes('暂无消息')`));
      await evaluate(`${panel}.querySelector('[data-action=read]').click()`);
      assert.equal(await evaluate(`${trigger}.querySelector('.md-messages-dot').hidden`), true);
      await evaluate(`document.querySelector('#editor-link-top').click()`);
      await wait(`${panel}.hidden`);
      await browser.send('Emulation.setDeviceMetricsOverride', { width:320, height:660, deviceScaleFactor:1, mobile:false });
      await evaluate(`${trigger}.click()`);
      await wait(`${panel}.hidden === false`);
      assert.ok(await evaluate(`document.documentElement.scrollWidth <= innerWidth`), 'message center fits on a narrow screen');
      await evaluate(`${panel}.querySelector('[data-action=clear]').click();${panel}.querySelector('[data-action=undo]').click()`);
      await evaluate(`for (const filter of ${panel}.querySelectorAll('select')) { filter.value='all'; filter.dispatchEvent(new Event('change')); }`);
      assert.ok(await evaluate(`${panel}.textContent.includes('保存失败。')`), 'clear can be undone');
      await evaluate(`for(let index=0;index<55;index++) mdMessages.publish({category:'system',level:'warning',text:'系统通知 '+index,key:'fixture-'+index});
        mdMessages.publish({category:'system',level:'warning',text:'系统通知 54',key:'fixture-54'});`);
      assert.ok(await evaluate(`${panel}.textContent.includes('发生 2 次')`));
      assert.equal(await evaluate(`${panel}.querySelectorAll('.md-messages-item').length`), 30);
      await evaluate(`${panel}.querySelector('[data-action=more]').click()`);
      assert.ok(await evaluate(`${panel}.textContent.includes('系统通知 0')`), 'more than 50 entries retained');
      await wait(`new Promise(resolve => { const r=indexedDB.open('md2pdf-messages'); r.onsuccess=()=>{const q=r.result.transaction('records').objectStore('records').getAll();q.onsuccess=()=>resolve(q.result?.length >= 57 && q.result.some(item=>item.text==='系统通知 54' && item.count===2));}; })`);
      await evaluate(`window.__messageTestBeforeReload = true`);
      await browser.send('Page.reload');
      await wait(`!window.__messageTestBeforeReload && window.mdMessages && window.mdCreateFromTemplate`);
      await evaluate(`mdMessages.ready`);
      await wait(`${panel}.hidden === false`);
      assert.ok(await evaluate(`${panel}.textContent.includes('系统通知 54') && ${panel}.textContent.includes('发生 2 次')`), await evaluate(`${panel}.textContent.slice(0,500)`));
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
