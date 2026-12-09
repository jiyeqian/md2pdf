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
          const good = url.endsWith('success.md');
          this.onmessage({data:good ? {file:{text:'# 测试新草稿',filename:'success.md'}} : {
            failure:url.endsWith('too-large.md') ? 'url-markdown:size' : 'url-markdown:read'
          }});
        });
      }
      terminate() { this.stopped = true; }
    };
  `});
  const raw = 'https://raw.githubusercontent.com/jiyeqian/md2pdf/main/';
  const fixtures = 'https://files.example.org/';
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
    const read = ['从链接打开 Markdown 失败。', '请确认链接可直接访问 Markdown 文件。若仍无法打开，可先下载文件，再选择「从本地打开」。'];
    const size = ['文件超过 2 MiB。', '请先下载 Markdown 文件，再选择「从本地打开」。'];
    const save = ['导入的草稿未保存。', '当前草稿未被替换，请重试。'];
    const failed = async (link, [result, guide]) => {
      await submit(link);
      await wait(`!${input}.readOnly && document.querySelector('.md-url-markdown-result')?.textContent === ${JSON.stringify(result)}`);
      assert.equal(await evaluate('mdDrafts.current()'),original);
      await evaluate("document.querySelector('.md-url-markdown-result').click()");
      assert.equal(await evaluate("document.querySelectorAll('dialog[open]').length"),1);
      assert.equal(await evaluate("document.querySelector('.md-url-markdown > div:not([hidden]) > p').textContent"),guide);
      assert.equal(await evaluate(`${input}.hidden`),true);
      await evaluate("document.querySelector('.md-url-markdown button.template-confirm-cancel').click()");
      assert.equal(await evaluate(`${input}.value`),link);
    };
    const readLinks = [
      '', 'http://files.example.org/invalid.md',
      ...(publicTest ? ['web/index.html','package.json','web/icons/app-180.png','__url-import-missing__.md'].map(file => raw+file) :
        ['failure.md','request-error.md','http-error.md','worker-error.md','timeout.md','empty.md','encoding.md'].map(file => fixtures+file))
    ];
    for (const link of readLinks) await failed(link,read);
    if (!publicTest) for (let i=0; i<2; i++) await failed(fixtures+'too-large.md',size);
    await evaluate("window.urlTestSave = mdDrafts.store.save; mdDrafts.store.save = () => Promise.reject(new Error('模拟存储失败'))");
    await failed(good,save);
    if (!publicTest) await evaluate("mdEditor.setValue('# 尚未保存的原草稿')");
    await failed(good,save);
    await evaluate("mdDrafts.store.save = window.urlTestSave");
    if (!publicTest) await evaluate("mdEditor.setValue('# 原草稿')");
    await submit(good);
    await wait(`!document.querySelector('.md-url-markdown')`);
    assert.notEqual(await evaluate('mdDrafts.current()'),original);
    assert.match(await evaluate('mdEditor.getValue()'),publicTest ? /md2pdf/ : /测试新草稿/);
    assert.equal(await evaluate(`mdDrafts.store.get(${JSON.stringify(original)}).then(record=>record.md)`),'# 原草稿');
    await evaluate('window.urlMarkdownBeforeReload = true');
    await chrome.send('Page.reload',{});
    const summary = result => `[...document.querySelectorAll('.md-messages-summary')].find(node => node.textContent === ${JSON.stringify(result)})`;
    await wait("!window.urlMarkdownBeforeReload && window.mdMessages && document.querySelector('.md-messages-trigger')");
    await evaluate("window.mdMessages.open()");
    for (const [[result, guide], count] of [[read,readLinks.length],[save,2],...(publicTest ? [] : [[size,2]])]) {
      const row = summary(result);
      await wait(row);
      assert.equal(await evaluate(`${row}.parentElement.querySelector('.md-messages-count')?.textContent`),'×'+count);
      await evaluate(`${row}.click()`);
      await wait("document.querySelector('.md-status-details[open]')");
      assert.equal(await evaluate("document.querySelector('.md-status-details > p').textContent"),guide);
      await evaluate("document.querySelector('.md-status-details button.template-confirm-cancel').click()");
      await wait("!document.querySelector('.md-status-details')");
    }
    await wait(summary('已从链接打开 Markdown。'));
    assert.equal(await evaluate("[...document.querySelectorAll('.md-messages-summary')].some(x=>x.textContent.startsWith('草稿未保存：'))"),false);
    console.log(`${kind}: URL failure leaves draft intact, successful import creates a new draft (${publicTest?'live HTTPS':'fixture'})`);
  }
} finally {
  await chrome.stop();
  await app.close();
  await new Promise(resolve=>staticServer.close(resolve));
  await rm(temp,{recursive:true,force:true});
}
