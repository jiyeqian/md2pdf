import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chrome, findChrome } from '../src/chrome.mjs';
import { createApp } from '../src/server.mjs';
import { buildStatic } from '../src/static-build.mjs';
import { startStaticServer } from '../src/static-server.mjs';

const app = createApp();
const { directory } = await buildStatic();
const staticServer = await startStaticServer({ directory, port: 0 });
await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
try {
  for (const [name, port] of [['server', app.server.address().port], ['static', staticServer.address().port]]) {
    const chrome = new Chrome(findChrome(), await mkdtemp(join(tmpdir(), 'md2pdf-ui-controls-')));
    const evaluate = async expression => {
      const result = await chrome.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
      assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
      return result.result.value;
    };
    async function wait(expression) {
      for (let attempt = 0; attempt < 100; attempt++) {
        if (await evaluate(`Boolean(${expression})`)) return;
        await new Promise(resolve => setTimeout(resolve, 50));
      }
      assert.fail(name + ': ' + expression);
    }
    const resize = width => chrome.send('Emulation.setDeviceMetricsOverride', { width, height: 880, deviceScaleFactor: 1, mobile: false });
    const url = 'http://127.0.0.1:' + port;
    const save = "document.querySelector('button[aria-label=\"保存 Markdown\"]')";
    const pdf = "document.querySelector('#download')";
    const menu = "document.querySelector('.md-action-menu')";
    const geometry = `(() => {
      const box = ${menu}.getBoundingClientRect();
      const keys = [...${menu}.querySelectorAll('kbd')];
      return [keys.length, keys.every(key => !/[（）]/.test(key.textContent)),
        Math.abs(keys[0].getBoundingClientRect().right - keys[1].getBoundingClientRect().right) < 1,
        keys.every(key => getComputedStyle(key).whiteSpace === 'nowrap'),
        box.left >= 0 && box.right <= innerWidth];
    })()`;

    try {
      await chrome.start();
      await resize(1280);
      await chrome.send('Page.navigate', { url });
      await wait(`window.mdUi && window.mdTips && ${save} && !${pdf}.disabled`);
      await wait("document.querySelector('#app-version:not([disabled]):not([hidden])')");
      assert.equal(await evaluate("document.querySelector('#app-version').title"), '点击检查更新');
      assert.equal(await evaluate("document.querySelector('#app-check-update')"), null);
      const gutter = "document.querySelector('#editor-gutter-toggle')";
      assert.equal(await evaluate(`${gutter}.getAttribute('aria-label')`), '显示行号');
      assert.equal(await evaluate(`document.querySelector('.editor-panel').classList.contains('editor-gutters-hidden')`), true);
      assert.deepEqual(await evaluate(`[${gutter}.querySelector('svg'),document.querySelector('#editor-assistant-toggle svg')].map(el=>el.getBoundingClientRect().width)`), [18,18]);
      await evaluate(`${gutter}.click()`);
      assert.equal(await evaluate("localStorage.getItem('md2pdf.editor.gutters')"), 'shown');
      assert.equal(await evaluate("document.querySelector('.brand-icon').getAttribute('aria-label')"), '返回编辑器');
      assert.equal(await evaluate(`${pdf}.querySelector('path').getAttribute('d').startsWith('M7 9V4h10')`), true);
      const mirror = await evaluate("document.querySelector('#preview-outline-toggle path').getAttribute('transform')");
      assert.equal(mirror, 'translate(24 0) scale(-1 1)');
      for (const width of [1280, 390]) {
        await resize(width);
        assert.equal(await evaluate(`${gutter}.getAttribute('aria-label')`), '隐藏行号');
        await evaluate("document.querySelector('#create-markdown').scrollIntoView({block:'nearest'});document.querySelector('#create-markdown').click()");
        await wait("document.querySelector('#md-create-menu:not([hidden]) [data-template-id=gb]')");
        assert.equal(await evaluate("parseFloat(getComputedStyle(document.querySelector('#md-create-menu [data-template-id=gb]')).paddingInlineEnd)"), 18);
        await evaluate("document.querySelector('#create-markdown').click()");
        for (const button of [save, pdf]) {
          await evaluate(`${button}.scrollIntoView({block:'nearest'});${button}.click()`);
          await wait(menu);
          assert.deepEqual(await evaluate(geometry), [2, true, true, true, true]);
          await evaluate(`${menu}.querySelector('button').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
          await wait('!' + menu);
        }
      }

      await resize(1280);
      await evaluate("document.activeElement.blur()");
      await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      await chrome.send('Input.dispatchKeyEvent', { type: 'keyUp', key: 'Tab', code: 'Tab', windowsVirtualKeyCode: 9 });
      await evaluate(`${save}.focus()`);
      await wait("document.querySelector('.md-ui-tip kbd')");
      assert.match(await evaluate("document.querySelector('.md-ui-tip').textContent"), /^保存 Markdown(?:⌘|Ctrl\+)/);
      assert.notEqual(await evaluate(`getComputedStyle(${save}).outlineStyle`), 'none');
      await chrome.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Escape', code: 'Escape', windowsVirtualKeyCode: 27 });
      await wait("!document.querySelector('.md-ui-tip')");

      const clipped = `(async()=>{
        const span=document.createElement('span');span.style.cssText='display:block;width:160px;white-space:nowrap;overflow:hidden';
        span.textContent='仅在文字截断时显示完整内容';document.body.append(span);mdOverflowTip(span);
        const hover=()=>span.dispatchEvent(new PointerEvent('pointerover',{pointerType:'mouse',bubbles:true}));
        const leave=()=>span.dispatchEvent(new PointerEvent('pointerout',{pointerType:'mouse',bubbles:true}));
        const pause=()=>new Promise(r=>setTimeout(r,340));
        hover();await pause();const full=document.querySelector('.md-ui-tip')?.textContent;leave();
        span.style.width='12px';hover();await pause();const narrow=document.querySelector('.md-ui-tip')?.textContent;leave();
        const cleared=!document.querySelector('.md-ui-tip');span.remove();
        return [full ?? null,narrow,cleared];
      })()`;
      assert.deepEqual(await evaluate(clipped), [null, '仅在文字截断时显示完整内容', true]);

      await evaluate("document.querySelector('#examples-link-top').click()");
      await wait("!document.querySelector('[data-view=templates]').hidden");
      await evaluate("document.querySelector('.brand-icon').click()");
      await wait("!document.querySelector('[data-view=editor]').hidden");
      await evaluate("document.querySelector('#examples-link-top').click()");
      await wait("document.querySelector('[data-create-template=jjf]')");
      await evaluate("window.mdConfirmTemplate=async()=>true;document.querySelector('[data-create-template=jjf]').click()");
      await wait("window.mdEffectiveTemplateType === 'jjf' && !document.querySelector('[data-view=editor]').hidden");
      assert.equal(await evaluate("document.querySelector('[data-option-menu=type] [data-option-value=jjf]')"), null);
      assert.equal(await evaluate("document.querySelector('[data-option-menu=type] [data-option-value=\"\"]').tabIndex"), 0);
      for (const file of ['privacy.html','gb-fonts.html','onedrive-setup.html','onedrive-callback.html']) {
        await chrome.send('Page.navigate', { url: url + '/' + file });
        await wait("document.readyState === 'complete' && document.querySelector('link[href=\"./help.css\"]').sheet");
      }
      console.log(name + ': shortcut layout, focus, truncated tips, navigation and help pages passed');
    } finally { await chrome.stop(); }
  }
} finally {
  await app.close();
  await new Promise(resolve => staticServer.close(resolve));
}
