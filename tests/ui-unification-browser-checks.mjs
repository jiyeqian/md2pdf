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
      const style = getComputedStyle(${menu}.firstElementChild);
      return [style.paddingInlineStart, style.paddingInlineEnd, style.minHeight, getComputedStyle(${menu}).rowGap, keys.length, keys.every(key => !/[（）]/.test(key.textContent)),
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
      assert.equal(await evaluate("document.querySelector('#app-version').title"), '检查并更新');
      assert.equal(await evaluate("document.querySelector('#app-check-update')"), null);
      const gutter = "document.querySelector('#editor-gutter-toggle')";
      assert.equal(await evaluate(`${gutter}.getAttribute('aria-label')`), '显示行号');
      assert.equal(await evaluate(`document.querySelector('.editor-panel').classList.contains('editor-gutters-hidden')`), true);
      assert.deepEqual(await evaluate(`[${gutter}.querySelector('svg'),document.querySelector('#editor-assistant-toggle svg')].map(el=>el.getBoundingClientRect().width)`), [18,18]);
      const gutterGeometry = `(() => {
        const button=${gutter}, footer=button.closest('.editor-footer'), icon=button.querySelector('svg').getBoundingClientRect();
        const box=footer.getBoundingClientRect(), style=getComputedStyle(button);
        return {gaps:[icon.left-box.left,icon.top-box.top-parseFloat(getComputedStyle(footer).borderTopWidth),box.bottom-icon.bottom],
          border:style.borderLeftWidth,background:style.backgroundColor};
      })()`;
      const beforeGutter = await evaluate(gutterGeometry);
      assert.deepEqual(beforeGutter,{gaps:[6.5,6.5,6.5],border:'0px',background:'rgba(0, 0, 0, 0)'});
      await evaluate(`${gutter}.click()`);
      assert.equal(await evaluate("localStorage.getItem('md2pdf.editor.gutters')"), 'shown');
      assert.deepEqual(await evaluate(gutterGeometry),beforeGutter);
      assert.match(await evaluate(`document.querySelector('[data-nav-icon="templates"] path').getAttribute('d')`),/M3\.5 7.*M7\.5 7V3/);
      assert.match(await evaluate(`document.querySelector('[data-nav-icon="editor"] path').getAttribute('d')`),/M13 4H6.*M11 13l1-3/);
      assert.deepEqual(await evaluate(`(() => {
        const svg=document.querySelector('#preview-outline-tab-thumbnails svg');
        return [svg.getAttribute('fill'),svg.querySelector('path').getAttribute('d')];
      })()`),['none','M6 3h8l4 4v14H6zM14 3v4h4']);
      assert.equal(await evaluate("document.querySelector('.brand-icon').getAttribute('aria-label')"), '返回编辑器');
      assert.equal(await evaluate(`${pdf}.querySelector('path').getAttribute('d').startsWith('M7 9V4h10')`), true);
      const mirror = await evaluate("document.querySelector('#preview-outline-toggle path').getAttribute('transform')");
      assert.equal(mirror, 'translate(24 0) scale(-1 1)');
      await evaluate("mdDrafts.openFile('# 菜单高亮试验', '菜单高亮.md')");
      for (const width of [1280, 390]) {
        await resize(width);
        assert.equal(await evaluate(`${gutter}.getAttribute('aria-label')`), '隐藏行号');
        await evaluate("document.querySelector('#create-markdown').scrollIntoView({block:'nearest'});document.querySelector('#create-markdown').click()");
        await wait("document.querySelector('#md-create-menu:not([hidden]) [data-template-id=gb]')");
        assert.equal(await evaluate("parseFloat(getComputedStyle(document.querySelector('#md-create-menu [data-template-id=gb]')).paddingInlineEnd)"), 12);
        await evaluate("document.querySelector('#create-markdown').click()");
        const drafts = "document.querySelector('#md-drafts-menu:not([hidden])')";
        const openFile = "document.querySelector('.editor-panel button[aria-label=\"打开 Markdown\"]')";
        await evaluate(`${openFile}.click()`);
        await wait(`${drafts}?.querySelector('[aria-current=true]')`);
        assert.deepEqual(await evaluate(`(() => {
          const menu = ${drafts}, active = menu.querySelector('[aria-current=true]');
          const row = active.closest('.md-draft-row');
          const left = el => el.getBoundingClientRect().left;
          const menuText = left(menu.firstElementChild) + parseFloat(getComputedStyle(menu.firstElementChild).paddingLeft);
          const select = row.querySelector('.md-draft-select').getBoundingClientRect();
          const titleLeft = select.right + parseFloat(getComputedStyle(row).columnGap);
          return [getComputedStyle(row).backgroundColor, !menu.querySelector('.md-draft-mark'),
            Math.abs(select.left - menuText) < 1 && Math.abs(left(active.querySelector('.md-draft-title')) - titleLeft) < 1,
            Math.abs(left(active.querySelector('small')) - titleLeft) < 1];
        })()`), ['rgb(225, 234, 245)', true, true, true]);
        await evaluate(`${openFile}.click()`);
        await wait('!' + drafts);
        for (const control of ['type', 'theme', 'toc', 'numbering']) {
          const trigger = `document.querySelector('[data-option-trigger="${control}"]')`;
          const pressed = `${trigger}.closest('details').querySelector('[aria-checked=true]')`;
          assert.deepEqual(await evaluate(`(() => {
            const active = ${pressed};
            return [getComputedStyle(active).backgroundColor, getComputedStyle(active, '::before').content,
              getComputedStyle(active).paddingLeft === getComputedStyle(active.parentElement.querySelector('[aria-checked=false]')).paddingLeft];
          })()`), ['rgb(225, 234, 245)', 'none', true]);
        }
        for (const button of [save, pdf]) {
          await evaluate(`${button}.scrollIntoView({block:'nearest'});${button}.click()`);
          await wait(menu);
          assert.deepEqual(await evaluate(geometry), ['12px', '12px', '28px', '2px', 2, true, true, true, true]);
          await evaluate(`${menu}.querySelector('button').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
          await wait('!' + menu);
        }
      }

      await resize(1280);
      const theme = "document.querySelector('[data-option-trigger=theme]')";
      await evaluate(`${theme}.scrollIntoView({block:'nearest'});${theme}.click()`);
      const themeMenu = "document.querySelector('details[open] [data-option-menu=theme]')";
      await wait(themeMenu);
      const hoverPoint = await evaluate(`(() => {
        const rect = ${themeMenu}.querySelector('[aria-checked=false]').getBoundingClientRect();
        return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 };
      })()`);
      await chrome.send('Input.dispatchMouseEvent', { type: 'mouseMoved', ...hoverPoint });
      assert.deepEqual(await evaluate(`[true,false].map(selected =>
        getComputedStyle(${themeMenu}.querySelector('[aria-checked='+selected+']')).backgroundColor)`),
      ['rgb(225, 234, 245)', 'rgb(242, 246, 251)']);
      await evaluate(`${theme}.closest('details').open = false`);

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

      const clipped = `(() => {
        const span = document.createElement('span');
        span.tabIndex = 0;
        span.style.cssText = 'position:fixed;inset:0 auto auto 0;width:360px;white-space:nowrap;overflow:hidden';
        span.textContent = '仅在文字截断时显示完整内容';
        document.body.append(span);
        mdOverflowTip(span);
        const tip = () => document.querySelector('.md-ui-tip')?.textContent ?? null;
        span.focus({preventScroll:true}); const full = tip(); span.blur();
        span.style.width = '12px';
        span.focus({preventScroll:true}); const narrow = tip(); span.blur();
        const cleared = tip() === null; span.remove();
        return [full, narrow, cleared];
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
