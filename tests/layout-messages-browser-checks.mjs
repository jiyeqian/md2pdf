
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Chrome,findChrome} from '../src/chrome.mjs';
import {createApp} from '../src/server.mjs';
import {buildStatic} from '../src/static-build.mjs';
import {startStaticServer} from '../src/static-server.mjs';
import {render} from '../src/render.mjs';
import {analyzeMarkdown,provideCompletions} from '../web/editor-analysis.mjs';

const md = '---\ntype: gb\ntoc: 2\n---\n\n# 测试\n\n## 范围\n\n引用[^x]。\n\n[^x]: 来源。\n\n## 附录示例 {role=appendix}\n\n正文\n';
const fixed = md.replace('## 范围','## 目次 {role=toc}\n\n## 范围')+'\n## 参考文献 {role=bibliography}\n';
const sectionOnly = fixed;
const legacy = '---\nbibliography: false\n---\n\n# 文档\n\n正文。\n';
const paper = '---\ntype: paper\nauthors:\n  - name: 测试甲\n    affiliations: [a]\naffiliations:\n  - id: a\n    text: 已引用单位\n  - id: b\n    text: 不应保存在消息历史的机构\n---\n\n# 论文\n\n正文。\n';
const annexes = '# 测试\n' + Array.from({length:27},(_,i)=>'\n## 附录 '+i+' {role=appendix subtitle="（规范性）"}\n\n内容\n').join('');
const expected = ['gb-appendix-subtitle','gb-missing-toc','gb-missing-bibliography'];
const core = await render(md,{},{webSafe:true});
assert.deepEqual(core.layoutDiagnostics.map(x=>x.code),expected);
assert.equal(core.layoutDiagnostics[0].line,14);
const cli = await render(md);
assert.deepEqual(cli.warnings,core.warnings);
await assert.rejects(render(annexes,{type:'gb'},{webSafe:true}), /附录数量超过 A–Z/);
const config = '---\ntheme: \n---\n\n# 文档\n';
const at = config.indexOf('\n',5);
const completion = provideCompletions({text:config,pos:at,frontmatterCatalogFailed:true},analyzeMarkdown(config));
assert.equal(completion.options[0].label,'候选值未加载。');
assert.equal(completion.options[0].apply,undefined);

const app = createApp();
const {directory} = await buildStatic();
const staticServer = await startStaticServer({directory,port:0});
const temp = await mkdtemp(join(tmpdir(),'md2pdf-layout-messages-'));
const chrome = new Chrome(findChrome(),temp);
async function ev(expression) {
  const r=await chrome.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true});
  assert.equal(r.exceptionDetails,undefined,JSON.stringify(r.exceptionDetails));
  return r.result.value;
}
async function wait(expression) {
  for(let i=0;i<240;i++) {
    try { if(await ev('(async()=>Boolean('+expression+'))()')) return; }
    catch(e) { if(!/context|navigated|Cannot find/.test(e.message)) throw e; }
    await new Promise(r=>setTimeout(r,50));
  }
  throw new Error('Timeout: '+expression);
}
const q = selector => 'document.querySelector('+JSON.stringify(selector)+')';
const contains = (selector,text) => q(selector)+'?.textContent.includes('+JSON.stringify(text)+')';
const row = text => `[...document.querySelectorAll('.md-messages-summary')].find(x=>x.textContent===${JSON.stringify(text)})`;
const click = selector => ev(q(selector)+'.click()');

try {
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
  await chrome.start();
  await chrome.send('Page.addScriptToEvaluateOnNewDocument',{source:`
    const realFetch=fetch.bind(window);
    window.fetch=(input, options)=>String(input).endsWith('/api/frontmatter-values')
      ? Promise.resolve(new Response(null,{status:503})) : realFetch(input,options);
  `});
  for(const [runtime,port] of [['node',app.server.address().port],['static',staticServer.address().port]]) {
    const origin = 'http://127.0.0.1:'+port;
    await chrome.send('Page.navigate',{url:origin+'/'});
    await wait('window.mdDrafts && window.mdEditor && window.mdMessages');
    const diagnostics = await ev(`(async()=>{
      const req = window.__MD2PDF_STATIC_BASE__ ? (await import('./runtime-request.mjs')).appFetch : fetch;
      const check = async (url,doc,extra={}) => (await req(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({md:doc,...extra})})).json();
      return [(await check('/api/render',${JSON.stringify(md)})).layoutDiagnostics,
        (await check('/api/resolve',${JSON.stringify(md)},{checkExport:true})).layoutDiagnostics,
        (await check('/api/resolve',${JSON.stringify(legacy)},{checkExport:true})).layoutDiagnostics,
        (await check('/api/resolve',${JSON.stringify(paper)},{checkExport:true})).authorDiagnostics];
    })()`);
    assert.deepEqual(diagnostics[0],core.layoutDiagnostics);
    assert.deepEqual(diagnostics[1],core.layoutDiagnostics);
    assert.deepEqual(diagnostics[2].map(x=>x.code),['legacy-bibliography']);
    assert.equal(diagnostics[3].length,1);
    if (runtime === 'node') {
      await ev(`mdEditor.setValue(${JSON.stringify(config)}); mdEditor.setSelection(${at},${at}); mdEditor.startCompletion()`);
      await wait(contains('.cm-tooltip-autocomplete','候选值未加载。'));
      await click('.cm-completionInfo .md-operation-result');
      await wait(contains('.cm-completionInfo .md-operation-guidance:not([hidden])','可直接手动输入。'));
      assert.equal(await ev('mdEditor.getValue()'),config);
    }
    await ev(`mdDrafts.openFile(${JSON.stringify(md)},'验收.md')`);
    await wait(contains('#status','排版有 3 类警告。'));
    await click('#status button');
    await wait(contains('.md-status-details[open]','第 14 行'));
    await click('.md-status-details .template-confirm-cancel');
    await wait('!'+q('.md-status-details'));
    await ev("window.exportContinued=0; window.mdExportWithFontConsent=async()=>{window.exportContinued++;throw Object.assign(new Error('test exit'),{code:'EXPORT_CANCELLED'});}");
    await ev('void mdPrintDocument()');
    await wait(contains('.md-missing-sections-dialog[open]','本次导出不会包含目次、文献列表。是否继续？'));
    assert.equal(await ev("document.querySelectorAll('.md-missing-sections-dialog[open]').length"),1);
    await click('.md-missing-sections-dialog .template-confirm-cancel');
    await wait('!'+q('.md-missing-sections-dialog')+' && !'+q('#download')+'.disabled');
    assert.equal(await ev('window.exportContinued'),0);
    await ev('void mdPrintDocument()');
    await wait(q('.md-missing-sections-dialog[open]'));
    await click('.md-missing-sections-dialog .primary');
    await wait('window.exportContinued===1 && !'+q('#download')+'.disabled');

    await ev(`mdEditor.setValue(${JSON.stringify(sectionOnly)});`);
    await wait(contains('#status','标准章节需核对。'));
    await ev('void mdPrintDocument()');
    await wait('window.exportContinued===2 && !'+q('#download')+'.disabled');
    assert.equal(await ev("Boolean(document.querySelector('.md-missing-sections-dialog[open]'))"),false);

    await ev(`mdEditor.setValue(${JSON.stringify('# 普通文档\n\n正文。')})`);
    await wait(q('#options')+"?.dataset.documentType==='general'");
    await ev(`(() => {
      const field = document.querySelector('#options input[data-range-slider="fontSize"]');
      field.setCustomValidity('invalid test value');
      field.closest('details').open=true;
    })()`);
    await ev('void mdPrintDocument()');
    await wait(contains('#status','请检查排版选项。'));
    assert.equal(await ev('window.exportContinued'),2);
    await ev('window.mdMessages.open()');
    await click('.md-messages-strip [data-filter="source"][data-value="preview"]');
    for(const text of ['目次未生成。','文献列表未生成。','标准章节需核对。','请检查排版选项。']) {
      await wait(row(text));
      assert.equal(await ev('Boolean('+row(text)+".parentElement.querySelector('.md-messages-count'))"),false);
    }
    assert.equal(await ev(row('目次未生成。')+".parentElement.querySelector('small')?.textContent"),'已恢复');
    await ev(row('请检查排版选项。')+'.click()');
    await wait(contains('.md-status-details[open]','定位无效选项'));
    await click('.md-status-details .config-error-jump');
    await wait("document.activeElement.validity?.customError");
    await ev("document.activeElement.setCustomValidity('')");
    await ev(`mdDrafts.openFile(${JSON.stringify(paper)},'paper.md')`);
    await wait(contains('#status','部分作者单位未进入排版。'));
    await ev('window.mdMessages.open()');
    await wait(row('部分作者单位未进入排版。'));
    assert.doesNotMatch(await ev(q('#md-messages-panel')+'.textContent'),/不应保存在消息历史/);
    if (runtime === 'node') {
      await ev(`(async()=>{
        await mdMessages.ready;
        const transaction=IDBDatabase.prototype.transaction;
        IDBDatabase.prototype.transaction=function(stores,mode,...args){
          if(this.name==='md2pdf-messages' && mode==='readwrite') throw new DOMException('simulated DB failure','InvalidStateError');
          return transaction.call(this,stores,mode,...args);
        };
        mdMessages.publish({category:'preview',level:'error',key:'test-storage',text:'本地回退测试。'});
      })()`);
      await wait("JSON.parse(localStorage.getItem('md2pdf.message-center.v1.fallback'))?.records.some(r=>r.text==='本地回退测试。')");
      assert.equal(await ev(q('.md-messages-storage')+'.hidden'),true);
      await ev('window.beforeReload=true');
      await chrome.send('Page.reload');
      await wait('!window.beforeReload && window.mdMessages && window.mdEditor');
      await ev('window.mdMessages.open()');
      await wait(row('本地回退测试。'));
      await ev(`(async()=>{
        await mdMessages.ready;
        const write=Storage.prototype.setItem;
        Storage.prototype.setItem=function(key,value){
          if(key==='md2pdf.message-center.v1.fallback') throw new DOMException('simulated quota','QuotaExceededError');
          return write.call(this,key,value);
        };
        mdMessages.publish({category:'preview',level:'error',key:'test-storage-2',text:'内存回退测试。'});
      })()`);
      await wait(q('.md-messages-storage:not([hidden])'));
      await click('.md-messages-storage button');
      await wait(contains('.md-status-details[open]','刷新后可能丢失。'));
      assert.equal(await ev('Boolean('+row('消息历史未保存。')+')'),false);
    }
    console.log('PASS '+runtime+': structured warnings, grouped history, combined export gate and field focus');
  }
} finally {
  await chrome.stop();
  await app.close();
  await new Promise(r=>staticServer.close(r));
  await rm(temp,{recursive:true,force:true});
}

