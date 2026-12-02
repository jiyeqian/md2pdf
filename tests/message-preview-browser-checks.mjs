import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Chrome, findChrome } from '../src/chrome.mjs';
import { createApp } from '../src/server.mjs';
import { buildStatic } from '../src/static-build.mjs';
import { startStaticServer } from '../src/static-server.mjs';

const dir = await mkdtemp(path.join(os.tmpdir(), 'md2pdf-preview-messages-'));
const app = createApp();
let staticServer;
try {
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const { directory } = await buildStatic();
  staticServer = await startStaticServer({ directory, port:0 });
  for (const [mode, server] of [['server', app.server], ['static', staticServer]]) {
    const browser = new Chrome(findChrome(), dir);
    try {
      await browser.start();
      const evaluate = async expression => {
        const result = await browser.send('Runtime.evaluate', {expression, returnByValue:true, awaitPromise:true});
        assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
        return result.result.value;
      };
      async function wait(expression) {
        for (let i = 0; i < 260; ++i) {
          if (await evaluate('Boolean(' + expression + ')')) return;
          await new Promise(resolve => setTimeout(resolve, 100));
        }
        assert.fail(expression + ' / ' + await evaluate('document.querySelector("#status")?.textContent'));
      }
      await browser.send('Emulation.setDeviceMetricsOverride', {width:1440, height:960, deviceScaleFactor:1, mobile:false});
      await browser.send('Page.navigate', {url:'http://localhost:' + server.address().port + '/'});
      await wait('window.mdDrafts && window.mdEditor && window.__MD2PDF_PREVIEW_READY__');
      const font = 'md2pdf Missing Font Fixture 8491';
      const show = 'document.querySelector("#status button")';
      const dialog = 'document.querySelector(".md-status-details[open]")';
      const write = md => evaluate('mdEditor.setValue(' + JSON.stringify(md) + ')');
      await evaluate('document.querySelector("#preview").style.display = "none"');
      await write('# Waiting for visible preview');
      await wait(show + '?.textContent === "等待显示预览区…"');
      await evaluate(show + '.click()');
      assert.ok(await evaluate(dialog + '.textContent.includes("预览区可见后自动排版。")'));
      await evaluate(dialog + '.querySelector("button").click()');
      assert.equal(await evaluate('window.__MD2PDF_PREVIEW_READY__'), false);
      await evaluate('document.querySelector("#preview").style.display = ""');
      await wait('window.__MD2PDF_PREVIEW_READY__ && document.querySelector("#status").textContent === "预览排版完成。"');
      await wait('document.querySelector("#draft-save-status").textContent === "草稿已保存到此浏览器。"');
      await write('---\nfonts:\n  body: ' + font + '\n---\n# Missing font');
      await wait(show + '?.textContent === "预览使用替代字体。"');
      assert.ok(await evaluate('!document.getElementById("preview").srcdoc.includes("font-fallback-warning")'));
      await evaluate(show + '.click()');
      assert.equal(await evaluate(dialog + '.querySelector("p").textContent'), '未能加载字体 ' + font + '，查看字体配置说明。');
      assert.equal(await evaluate(dialog + '.querySelectorAll("p").length'), 1);
      assert.ok(await evaluate(dialog + '.querySelector("p > a.md-notice-link").href.endsWith("/gb-fonts.html")'));
      const fontDialog = await evaluate(dialog + '.innerHTML');
      assert.ok(await evaluate(dialog + '.querySelector(".template-confirm-cancel").getBoundingClientRect().height <= 30'));
      await browser.send('Emulation.setDeviceMetricsOverride', {width:320, height:568, deviceScaleFactor:1, mobile:false});
      assert.ok(await evaluate(`(() => {
        const modal = ${dialog};
        const {left, right} = modal.getBoundingClientRect();
        return left >= 0 && right <= innerWidth && modal.scrollWidth <= modal.clientWidth;
      })()`));
      await browser.send('Emulation.setDeviceMetricsOverride', {width:1440, height:960, deviceScaleFactor:1, mobile:false});
      await evaluate(dialog + '.querySelector("button").click()');

      await wait('document.querySelector(".preview-surface").clientHeight > 500');
      await evaluate('mdMessages.open()');
      await wait('document.querySelector("#md-messages-panel:not([hidden])")');
      await evaluate(`[...document.querySelectorAll('#md-messages-panel .md-messages-summary')]
        .find(button => button.textContent === '预览使用替代字体。').click()`);
      assert.equal(await evaluate(dialog + '.innerHTML'), fontDialog);
      await evaluate(dialog + '.querySelector("button").click()');
      await evaluate('document.querySelector("#editor-link-top").click()');

      const surfaceRect = 'JSON.stringify(document.querySelector(".preview-surface").getBoundingClientRect())';
      const before = await evaluate(surfaceRect);
      const oldPreview = await evaluate('document.querySelector("#preview").srcdoc');
      await write('---\nfont-size: abc\n---\n# Configuration');
      await wait(show + '?.textContent.includes("配置无效")');
      assert.equal(await evaluate(surfaceRect), before, 'configuration error keeps preview geometry');
      assert.equal(await evaluate('document.querySelector("#preview").srcdoc'), oldPreview);
      assert.equal(await evaluate('document.querySelector("#download").disabled'), true);
      assert.equal(await evaluate('document.querySelector("#config-errors")'), null);
      await evaluate('window.currentMessage = ' + show + '.textContent; ' + show + '.click()');
      await wait(dialog + '?.querySelector(".config-error-jump")');
      assert.ok(await evaluate(dialog + '.querySelector(".template-confirm-cancel").getBoundingClientRect().height <= 30'));
      const line = await evaluate('Number(' + dialog + '.querySelector(".config-error-jump").textContent.match(/\\d+/)[0])');
      await evaluate(dialog + '.querySelector(".config-error-jump").click()');
      await wait('!document.querySelector(".md-status-details[open]") && mdEditor.getCursorLine() === ' + line);
      await evaluate('mdMessages.open()');
      await wait('document.querySelector("#md-messages-panel:not([hidden])")?.textContent.includes(currentMessage)');
      await evaluate(`[...document.querySelectorAll('#md-messages-panel .md-messages-summary')]
        .find(button => button.textContent === currentMessage).click()`);
      await wait(dialog + '?.querySelector(".config-error-jump")');
      await evaluate(dialog + '.querySelector(".config-error-jump").click()');
      await wait('!document.querySelector(\'[data-view="editor"]\').hidden && mdEditor.getCursorLine() === ' + line);
      await write('# Valid again');
      await wait('window.__MD2PDF_PREVIEW_READY__ && !document.querySelector("#download").disabled && !document.querySelector("#status").textContent.includes("配置无效")');
      await evaluate(`window.originalImageAssets = mdOneDrive.imageAssets;
        mdOneDrive.imageAssets = () => Promise.reject(new Error('模拟预览失败'));`);
      await write('# Simulated preview failure');
      await wait(show + '?.textContent === "预览排版失败。"');
      await evaluate(show + '.click()');
      assert.deepEqual(await evaluate(`[...${dialog}.querySelectorAll('p')].map(p => p.textContent)`),
        ['预览排版失败，请检查文档后重试。']);
      await evaluate(dialog + '.querySelector("button").click()');
      await evaluate('mdMessages.open()');
      const failure = `[...document.querySelectorAll('#md-messages-panel:not([hidden]) button.md-messages-summary')]
        .find(button => button.textContent === '预览排版失败。')`;
      await wait(failure);
      await evaluate(`(${failure}).click()`);
      assert.equal(await evaluate(dialog + '.querySelector("p").textContent'), '预览排版失败，请检查文档后重试。');
      await evaluate(dialog + '.querySelector("button").click()');
      await evaluate(`document.querySelector('#editor-link-top').click(); mdOneDrive.imageAssets = originalImageAssets;`);
      await write('# Preview recovered after failure');
      await wait('window.__MD2PDF_PREVIEW_READY__ && document.querySelector("#status").textContent === "预览排版完成。"');
      if (mode === 'static') {
        await evaluate('mdDownloadPdf()');
        await wait(show + '?.textContent.includes("静态版不支持直接下载 PDF")');
        await evaluate(show + '.click()');
        assert.equal(await evaluate(dialog + '.querySelector("a").hostname'), 'md2pdf.app.workbuddy.host');
        await evaluate(dialog + '.querySelector("button").click()');
      }
      console.log('PASS preview footer fonts, configuration, line jump, history and recovery:', mode);
    } finally {
      await browser.stop();
    }
  }
} finally {
  await app.close();
  if (staticServer) await new Promise(resolve => staticServer.close(resolve));
  await rm(dir, {recursive:true, force:true});
}
