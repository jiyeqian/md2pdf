import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { Chrome, findChrome } from '../src/chrome.mjs';
import { createApp } from '../src/server.mjs';
import { buildStatic } from '../src/static-build.mjs';
import { startStaticServer } from '../src/static-server.mjs';

const app = createApp();
const {directory} = await buildStatic();
const staticServer = await startStaticServer({directory,port:0});
const temp = await mkdtemp(join(tmpdir(),'md2pdf-url-markdown-'));
const chrome = new Chrome(findChrome(),temp);
const evaluate = async expression => {
  const result = await chrome.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  assert.equal(result.exceptionDetails,undefined,JSON.stringify(result.exceptionDetails));
  return result.result.value;
};
const wait = async expression => {
  for (let i=0;i<300;i++) {
    try { if (await evaluate(`Boolean(${expression})`)) return; }
    catch (error) { if (!/context|navigated|Cannot find/.test(error.message)) throw error; }
    await new Promise(resolve=>setTimeout(resolve,50));
  }
  const status = await evaluate("document.querySelector('.md-url-markdown-status')?.textContent");
  throw new Error(`Timeout: ${expression}; status=${status}`);
};

try {
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  await chrome.start();
  const publicTest = process.env.MD2PDF_TEST_PUBLIC_URLS === '1';
  if (!publicTest) await chrome.send('Page.addScriptToEvaluateOnNewDocument',{source:`
    const setTimer = window.setTimeout.bind(window);
    window.setTimeout = (cb, ms, ...args) => setTimer(cb, cb.name === 'showReadFailure' && ms === 12000 ? 30 : ms, ...args);
    window.Worker = class {
      postMessage(url) {
        queueMicrotask(() => {
          if (this.stopped || url.endsWith('timeout.md')) return;
          if (url.endsWith('worker-error.md')) { this.onerror(); return; }
          if (url.endsWith('request-error.md') || url.endsWith('http-error.md')) {
            this.onmessage({data:{readFailed:true}});
            return;
          }
          this.onmessage({data:url.endsWith('failure.md')
            ? {error:'链接返回的是网页，请复制 Markdown 的 Raw／原始文件链接。'}
            : {file:{text:'# 测试新草稿',filename:'success.md'}}});
        });
      }
      terminate() { this.stopped = true; }
    };
  `});
  const raw = 'https://raw.githubusercontent.com/jiyeqian/md2pdf/main/';
  const bad = publicTest ? raw+'web/index.html' : 'https://files.example.org/failure.md';
  const good = publicTest ? raw+'README.md' : 'https://files.example.org/success.md';
  for (const [kind,port] of [['node',app.server.address().port],['static',staticServer.address().port]]) {
    await chrome.send('Page.navigate',{url:`http://127.0.0.1:${port}/`});
    await wait('window.mdDrafts && window.mdEditor');
    await evaluate(`mdDrafts.openFile('# 原草稿','original.md')`);
    const original = await evaluate('mdDrafts.current()');
    await evaluate(`document.querySelector('button[aria-label="打开 Markdown"]').click()`);
    const entry = `[...document.querySelectorAll('#md-drafts-menu > button')].find(b=>b.textContent==='从链接打开')`;
    await wait(entry);
    await evaluate(`${entry}.click()`);
    await wait(`document.querySelector('.md-url-markdown[open]')`);
    const input = "document.querySelector('.md-url-markdown input')";
    const verifyEmpty = async () => {
      assert.deepEqual(await evaluate(`(() => {
        const d=document.querySelector('.md-url-markdown'), e=d.querySelector('input');
        return [[...d.children].filter(x=>!x.hidden).map(x=>x.tagName),d.contains(document.activeElement),getComputedStyle(e).outlineStyle,getComputedStyle(e).boxShadow,e.enterKeyHint];
      })()`),[['INPUT'],true,'none','none','go']);
    };
    assert.deepEqual(await evaluate(`[...document.querySelectorAll('#md-drafts-menu > button')].map(b=>b.textContent)`),['从本地打开','从链接打开','从 OneDrive 打开']);
    const key = async (name, code) => {
      for (const type of ['keyDown','keyUp']) await chrome.send('Input.dispatchKeyEvent',{type,key:name,code:name,windowsVirtualKeyCode:code});
    };
    const submit = async link => {
      await evaluate(`${input}.value=${JSON.stringify(link)};${input}.focus()`);
      await key('Enter',13);
    };
    await verifyEmpty();
    await key('Escape',27);
    await wait(`!document.querySelector('.md-url-markdown')`);
    await evaluate(`document.querySelector('button[aria-label="打开 Markdown"]').click()`);
    await wait(entry);
    await evaluate(`${entry}.click()`);
    await wait(`document.querySelector('.md-url-markdown[open]')`);
    await verifyEmpty();
    await submit(bad);
    await wait(`document.querySelector('.md-url-markdown-status:not([hidden])')?.textContent.includes('返回的是网页')`);
    assert.equal(await evaluate(`${input}.value`),bad);
    assert.equal(await evaluate('mdDrafts.current()'),original);
    if (publicTest) {
      for (const [path, error] of [['package.json','只支持 Markdown'], ['web/icons/app-180.png','只支持 Markdown'], ['__url-import-missing__.md','从链接打开 Markdown 失败。']]) {
        await submit(raw+path);
        await wait(`!${input}.readOnly && document.querySelector('.md-url-markdown-status:not([hidden])')?.textContent.includes(${JSON.stringify(error)})`);
        assert.equal(await evaluate('mdDrafts.current()'),original);
      }
    }
    const result = '从链接打开 Markdown 失败。';
    const guide = '请确认链接可直接访问 Markdown 文件。若仍无法打开，可先下载文件，再选择「从本地打开」。';
    const failures = publicTest ? [raw+'__url-import-missing__.md'] :
      ['request-error.md','http-error.md','worker-error.md','timeout.md'].map(file => 'https://files.example.org/' + file);
    for (const link of failures) {
      await submit(link);
      await wait(`document.querySelector('.md-url-markdown-result')?.textContent === ${JSON.stringify(result)}`);
      assert.equal(await evaluate('mdDrafts.current()'),original);
      await evaluate("document.querySelector('.md-url-markdown-result').click()");
      assert.equal(await evaluate("document.querySelectorAll('dialog[open]').length"),1);
      assert.equal(await evaluate("document.querySelector('.md-url-markdown > div:not([hidden]) > p').textContent"),guide);
      assert.equal(await evaluate(`${input}.hidden`),true);
      await evaluate("document.querySelector('.md-url-markdown button.template-confirm-cancel').click()");
      assert.equal(await evaluate(`${input}.value`),link);
    }
    await submit(good);
    await wait(`!document.querySelector('.md-url-markdown')`);
    assert.notEqual(await evaluate('mdDrafts.current()'),original);
    assert.match(await evaluate('mdEditor.getValue()'),publicTest ? /md2pdf/ : /测试新草稿/);
    assert.equal(await evaluate(`mdDrafts.store.get(${JSON.stringify(original)}).then(record=>record.md)`),'# 原草稿');
    await evaluate('window.urlMarkdownBeforeReload = true');
    await chrome.send('Page.reload',{});
    const summary = `[...document.querySelectorAll('.md-messages-summary')].find(node => node.textContent === ${JSON.stringify(result)})`;
    await wait("!window.urlMarkdownBeforeReload && window.mdMessages && document.querySelector('.md-messages-trigger')");
    await evaluate("window.mdMessages.open()");
    await wait(summary);
    assert.equal(await evaluate(`${summary}.parentElement.querySelector('.md-messages-count')?.textContent`),publicTest?'×2':'×4');
    await evaluate(`${summary}.click()`);
    await wait("document.querySelector('.md-status-details[open]')");
    assert.equal(await evaluate("document.querySelector('.md-status-details > p').textContent"),guide);
    console.log(`${kind}: URL failure leaves draft intact, successful import creates a new draft (${publicTest?'live HTTPS':'fixture'})`);
  }
} finally {
  await chrome.stop();
  await app.close();
  await new Promise(resolve=>staticServer.close(resolve));
  await rm(temp,{recursive:true,force:true});
}
