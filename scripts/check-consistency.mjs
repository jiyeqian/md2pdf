#!/usr/bin/env node
import assert from 'node:assert/strict';
import { readFile, mkdtemp, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { execFileSync } from 'node:child_process';
import { buildStatic } from '../src/static-build.mjs';
import { render } from '../src/render.mjs';
import { createApp, webDocument } from '../src/server.mjs';
import { attachSourcePositions } from '../src/editor-position.mjs';
import { syncGbExample } from './sync-gb-example.mjs';
import { VERSION } from '../src/version.mjs';
import { documentDownloadName } from '../web/editor-files.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
await syncGbExample(root,true);
assert.deepEqual(await readFile(path.join(root, 'examples/jjf.md')), await readFile(path.join(root, 'web/examples/jjf.md')), 'JJF CLI and WebApp examples match');
const build = await buildStatic();
const tmp = await mkdtemp(path.join(os.tmpdir(), 'md2pdf-consistency-'));
const nativeFetch = globalThis.fetch;
// 只为 Node 中执行已构建的浏览器模块提供本地资源读取；不替代浏览器验收。
globalThis.fetch = async (input, init) => {
  const url = new URL(input);
  if (url.protocol !== 'file:') return nativeFetch(input, init);
  return new Response(await readFile(url));
};
const browserRender = (await import(pathToFileURL(path.join(build.directory, 'src/render.mjs')))).render;
const browser = await import(pathToFileURL(path.join(build.directory, 'runtime.mjs')));
const app = createApp({publicHost:'', lanHost:''});
const normalize = html => html.replaceAll(pathToFileURL(build.directory + '/').href, 'ROOT/').replaceAll(pathToFileURL(root).href, 'ROOT/').replace(/\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2} [+-]\d{2}:\d{2}/g, 'GENERATED_AT');
function sameHtml(actual, expected, label) {
  actual=normalize(actual);expected=normalize(expected);
  if(actual===expected)return;
  let i=0;while(i<actual.length&&actual[i]===expected[i])i++;
  throw new Error(`${label}: first difference at ${i}\nactual: ${actual.slice(Math.max(0,i-60),i+160)}\nexpected: ${expected.slice(Math.max(0,i-60),i+160)}`);
}
try {
  await new Promise((resolve,reject) => {app.server.once('error',reject);app.server.listen(0,'127.0.0.1',resolve);});
  const base = `http://127.0.0.1:${app.server.address().port}`;
  assert.equal(execFileSync(process.execPath,['src/md2pdf.mjs','--version'],{cwd:root}).toString().trim(),VERSION);
  const nodeVersion = await (await nativeFetch(base+'/api/version')).json();
  const staticVersion = await (await browser.appFetch('/api/version')).json();
  assert.equal(nodeVersion.version,VERSION);assert.equal(staticVersion.version,VERSION);
  assert.equal(nodeVersion.commit,staticVersion.commit);
  for (const type of ['general','paper','gb','skill','jjf']) {
    const md = await readFile(path.join(root,'web/examples',type+'.md'),'utf8');
    const body = {md, opts:{type}};
    const opts = {type,pagedHtml:true};
    const core = await render(md,opts,{webSafe:true});
    const local = await browserRender(md,opts,{webSafe:true});
    sameHtml(local.pagedHtml,core.pagedHtml,type+': browser core');
    assert.deepEqual(local.printOptions,core.printOptions,type+': print configuration');
    const input = path.join(tmp,type+'.md'), output = path.join(tmp,type+'.html');
    await writeFile(input,md);
    execFileSync(process.execPath,['src/md2pdf.mjs',input,'--html-only','--type',type,'--paged-html=','-o',output],{cwd:root,stdio:'pipe'});
    // Web 安全渲染器将公式中的 & 序列化为 &amp;，浏览器文本等价。
    sameHtml((await readFile(output,'utf8')).replaceAll('&amp;','&'),core.pagedHtml.replaceAll('&amp;','&'),type+': CLI HTML');
    const response = await nativeFetch(base+'/api/render',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal(response.status,200,type+': Node API');
    const online = await response.json();
    const offline = await (await browser.appFetch('/api/render',{body:JSON.stringify(body)})).json();
    sameHtml(offline.html,online.html,type+': preview');
    assert.deepEqual(offline.effective,online.effective,type+': effective options');
    assert.deepEqual(offline.policy,online.policy,type+': control policy');
    const automatic = {md,opts:{}};
    const autoNode = await (await nativeFetch(base+'/api/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(automatic)})).json();
    const autoStatic = await (await browser.appFetch('/api/preview',{body:JSON.stringify(automatic)})).json();
    sameHtml(autoStatic.html,autoNode.html,type+': single-call automatic preview');
    if (type === 'jjf') {
      assert.equal(autoNode.type, 'jjf');
      assert.equal(autoStatic.type, 'jjf');
      assert.match(autoNode.html, /class="jjf-cover"/);
    }
    assert.deepEqual(autoStatic.effective,autoNode.effective,type+': automatic effective options');
    assert.deepEqual(autoStatic.resetOptions,autoNode.resetOptions,type+': reset controls');
    // Preview-only source identity attributes do not affect printable layout.
    sameHtml(online.html.replace(/ data-md2pdf-format-source-id="\d+"/g, ''),await webDocument(attachSourcePositions(core.pagedHtml,md,{type,referenceKeys:core.referenceKeys,referenceTargets:core.referenceTargets}),true,type),type+': prepared HTML');
    console.log(`✓ ${type}: CLI HTML、共用核心、Node API、静态预览与配置一致`);
  }
  const jjfHeadings = Array.from({ length: 14 }, (_, i) => `## 示例 ${i + 1} {role=appendix}`).join('\n\n');
  const jjfEdge = `---\n中文名称: JJF 测试\n---\n\n## 目录 {role=toc}\n\n## 范围\n\n正文。\n\n${jjfHeadings}\n\n\`\`\`text\n$$ x $$\n\`\`\`\n\n$$x+1$$\n\n## 附加说明\n\n说明文字。`;
  const jjfHtml = (await render(jjfEdge, { type: 'jjf' }, { webSafe: true })).html;
  sameHtml((await browserRender(jjfEdge, { type: 'jjf' }, { webSafe: true })).html, jjfHtml, 'JJF appendix edge cases');
  assert.match(jjfHtml, /data-gb-appendix="H"[\s\S]*data-gb-appendix="J"[\s\S]*data-gb-appendix="N"[\s\S]*data-gb-appendix="P"/);
  assert.doesNotMatch(jjfHtml, /data-gb-appendix="[IO]"/);
  assert.match(jjfHtml, /<code class="[^\"]*\blanguage-text">\$\$ x \$\$/);
  assert.match(jjfHtml, /\$\$x\+1\\tag\{P\.1\}\$\$/);
  assert.match(jjfHtml, /<div class="gb-end-line"[^>]*><\/div><h2[^>]*data-gb-role="additional"[^>]*>附加说明<\/h2>/);
  assert.doesNotMatch(jjfHtml, /class="toc-text">附加说明/);
  const tight = jjfEdge.replace('中文名称: JJF 测试', '中文名称: JJF 测试\n起草人行距: 紧凑\n目录行距: 21.06');
  const tightJjf = (await render(tight, { type: 'jjf' }, { webSafe: true })).html;
  assert.match(tightJjf, /<section class="jjf-authors-sheet jjf-authors-sheet-tight">/);
  assert.match(tightJjf, /<div class="toc" style="--jjf-toc-line: 21\.06pt">/);
  sameHtml((await browserRender(tight, { type: 'jjf' }, { webSafe: true })).html, tightJjf, 'JJF drafter and TOC spacing');
  const titleBreaks = jjfEdge.replace('中文名称: JJF 测试', [
    '中文名称: JJF 测试', '英文名称: Canonical title',
    '封面中文标题: |-', '  封面', '  两行', '封面英文标题: |-',
    '  Cover <line>', '  second line', '扉页中文标题: |-',
    '  扉页', '  第二行', '扉页英文标题: |-',
    '  Title sheet', '  second line', '  third line'
  ].join('\n'));
  const { html: titleBreakHtml } = await render(titleBreaks, { type: 'jjf' }, { webSafe: true });
  assert.match(titleBreakHtml, /class="jjf-cover-title">封面<br>两行<\/div>/);
  assert.match(titleBreakHtml, /class="jjf-cover-en">Cover &lt;line&gt;<br>second line<\/div>/);
  assert.match(titleBreakHtml, /class="jjf-title-name">扉页<br>第二行<\/div>/);
  assert.match(titleBreakHtml, /class="jjf-title-en">Title sheet<br>second line<br>third line<\/div>/);
  assert.match(titleBreakHtml, /class="gb-body-title">JJF 测试<\/span>/);
  sameHtml((await browserRender(titleBreaks, { type: 'jjf' }, { webSafe: true })).html, titleBreakHtml, 'JJF cover and title sheet line breaks');

  const customIssuer = titleBreaks.replace('英文名称: Canonical title', '英文名称: Canonical title\n发布单位: 示例计量研究院');
  const { html: customIssuerHtml } = await render(customIssuer, { type: 'jjf' }, { webSafe: true });
  assert.match(customIssuerHtml, /class="jjf-cover-publisher-name"><span>示<\/span>/);
  assert.doesNotMatch(customIssuerHtml, /class="jjf-cover-publisher jjf-cover-publisher-vector"/);
  sameHtml((await browserRender(customIssuer, { type: 'jjf' }, { webSafe: true })).html, customIssuerHtml, 'JJF custom issuer typography');
  for (const [issuer, pathCount] of [['国家市场监督管理总局', 10], ['国家质量监督检验检疫总局', 12]]) {
    const draft = titleBreaks.replace('英文名称: Canonical title', '英文名称: Canonical title\n发布单位: ' + issuer);
    const { html } = await render(draft, { type: 'jjf' }, { webSafe: true });
    assert.match(html, /class="jjf-cover-publisher jjf-cover-publisher-vector"/);
    assert.ok(html.includes('class="jjf-cover-ink-text">' + issuer + '</span>'));
    assert.equal((html.match(/stroke-width="\.05" stroke-linejoin="round"/g) || []).length, 15 + pathCount);
    sameHtml((await browserRender(draft, { type: 'jjf' }, { webSafe: true })).html, html, 'JJF cover compensation ' + issuer);
  }
  const invalidJjfSpacing = tight.replace('目录行距: 21.06', '目录行距: 11');
  await assert.rejects(() => render(invalidJjfSpacing, { type: 'jjf' }), /目录行距/);
  await assert.rejects(() => browserRender(invalidJjfSpacing, { type: 'jjf' }), /目录行距/);
  console.log('✓ JJF: 附录跳过 I/O、公式编号、代码原文、附加说明与终结线');
  for (const mode of ['continuous', 'page', 'odd-page']) {
    const md = `---\nchapter-start: ${mode}\n---\n# Pagination\n\n## First\n\n| A<br>B<br/>C<br />D | \`<br>\` |\n| --- | --- |\n| 1 | 2 |\n\n<!-- pagebreak -->\n\nAfter manual break\n\n## Second\n\nEnd`;
    const body = {md, opts:{}};
    const online = await (await nativeFetch(base+'/api/render',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)})).json();
    const offline = await (await browser.appFetch('/api/render',{body:JSON.stringify(body)})).json();
    sameHtml(offline.html, online.html, mode+': chapter/table preview');
    assert.equal(online.effective.chapterStart, mode);
    assert.deepEqual(offline.effective, online.effective);
    const core = await render(md, {pagedHtml:true}, {webSafe:true});
    assert.match(core.pagedHtml, /<th>A<br>B<br>C<br>D<\/th>/);
    assert.match(core.pagedHtml, /<th><code>&lt;br&gt;<\/code><\/th>/);
    const safe = await render('| A<br title="x">B |\n| --- |\n| C<br>D |', {pagedHtml:true}, {webSafe:true});
    assert.match(safe.pagedHtml, /<th>A&lt;br title=&quot;x&quot;&gt;B<\/th>/);
    assert.match(safe.pagedHtml, /C&lt;br&gt;D/);
    const input=path.join(tmp,'pagination.md'), output=path.join(tmp,'pagination.html');
    await writeFile(input,md);
    execFileSync(process.execPath,['src/md2pdf.mjs',input,'--html-only','--paged-html=','-o',output],{cwd:root,stdio:'pipe'});
    sameHtml(await readFile(output,'utf8'), core.pagedHtml, mode+': chapter/table CLI');
    sameHtml(online.html.replace(/ data-md2pdf-format-source-id="\d+"/g, ''),await webDocument(attachSourcePositions(core.pagedHtml,md),true,core.type),mode+': chapter/table prepared HTML');
  }
  console.log('✓ 章分页三种策略与表头运行时：CLI、Node、静态配置及 HTML 一致');
  for (const type of ['general','paper','gb','skill','jjf']) {
    const md='---\nfonts:\n  body: Arial\n  heading: Helvetica\n  western: Times New Roman\n  code: Menlo\n---\n# 字体一致性\n\n## 范围\n\n正文 ABC 123。`code`，x^{2}、H_{2}O、~~删除~~。';
    const body={md,opts:{type}},opts={type,pagedHtml:true};
    const core=await render(md,opts,{webSafe:true});
    const local=await browserRender(md,opts,{webSafe:true});
    sameHtml(local.pagedHtml,core.pagedHtml,type+': custom font core');
    assert.deepEqual(local.printOptions,core.printOptions);
    assert.match(core.html,/<sup class="md-superscript">2<\/sup>/);
    assert.match(core.html,/<sub class="md-subscript">2<\/sub>/);
    assert.match(core.html,/<del>删除<\/del>/);
    const response=await nativeFetch(base+'/api/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal(response.status,200);
    const online=await response.json(),offline=await(await browser.appFetch('/api/preview',{body:JSON.stringify(body)})).json();
    sameHtml(offline.html,online.html,type+': custom font preview');
    assert.deepEqual(offline.effective.fonts,{body:'Arial',heading:'Helvetica',western:'Times New Roman',code:'Menlo'});
    assert.deepEqual(offline.effective.fonts,online.effective.fonts);
    const input=path.join(tmp,'fonts-'+type+'.md'),output=path.join(tmp,'fonts-'+type+'.html');
    await writeFile(input,md);
    execFileSync(process.execPath,['src/md2pdf.mjs',input,'--type',type,'--html-only','--paged-html=','-o',output],{cwd:root,stdio:'pipe'});
    sameHtml(await readFile(output,'utf8'),core.pagedHtml,type+': custom font CLI');
  }
  for(const type of ['general','paper','gb','skill']) {
    const md='---\nfonts: {heading: "", body: "", western: "", code: ""}\n---\n# 空字体一致性\n\n## 正文\n\n文字 ABC。',opts={type,pagedHtml:true};
    const core=await render(md,opts,{webSafe:true}),local=await browserRender(md,opts,{webSafe:true});
    sameHtml(local.pagedHtml,core.pagedHtml,type+': empty font core');
    const body={md,opts:{type}},response=await nativeFetch(base+'/api/preview',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal(response.status,200);
    const online=await response.json(),offline=await(await browser.appFetch('/api/preview',{body:JSON.stringify(body)})).json();
    sameHtml(offline.html,online.html,type+': empty font preview');
    assert.deepEqual(online.effective.fonts,{body:'',heading:'',western:'',code:''});
    assert.ok(!core.html.includes('MD2PDF User'));
    const input=path.join(tmp,'fonts-empty-'+type+'.md'),output=path.join(tmp,'fonts-empty-'+type+'.html');await writeFile(input,md);
    execFileSync(process.execPath,['src/md2pdf.mjs',input,'--type',type,'--html-only','--paged-html=','-o',output],{cwd:root,stdio:'pipe'});
    sameHtml(await readFile(output,'utf8'),core.pagedHtml,type+': empty font CLI');
  }
  console.log('✓ 五种模板 fonts 映射、CLI HTML、Node 与静态预览及字体检查规则一致');
  {
    const md='---\n标准号: GB/T 39999—2026\n中文名称: 章节角色验收\ntoc: 2\n---\n## 目录 {role=toc}\n\n## 前言 {role=preface}\n\n## 范围\n\n引用[^r]，见 \\ref{sec:appendix}。\n\n## 方法 {subtitle="（规范性）" #sec:appendix role=appendix}\n\n### 子条\n\n## 参考文献 {role=bibliography}\n\n[^r]: 参考条目\n';
    const body={md,opts:{type:'gb'}},core=await render(md,{type:'gb',pagedHtml:true},{webSafe:true});
    const response=await nativeFetch(base+'/api/render',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal(response.status,200);
    const online=await response.json(),offline=await(await browser.appFetch('/api/render',{body:JSON.stringify(body)})).json();
    sameHtml(online.html,offline.html,'GB sections Node/static');
    sameHtml((await browserRender(md,{type:'gb',pagedHtml:true},{webSafe:true})).pagedHtml,core.pagedHtml,'GB sections browser core');
    const input=path.join(tmp,'gb-sections.md'),output=path.join(tmp,'gb-sections.html');
    await writeFile(input,md);
    execFileSync(process.execPath,['src/md2pdf.mjs',input,'--html-only','--paged-html=','-o',output],{cwd:root,stdio:'pipe'});
    sameHtml(await readFile(output,'utf8'),core.pagedHtml,'GB sections CLI');
    assert.match(core.html,/A\.1　子条/);
    assert.equal((core.html.match(/class="references"/g)||[]).length,1);
    assert.ok(core.warnings.some(w=>w.includes('自定义名称')));
    console.log('✓ GB章节角色、自动附录、显式目次及文献：CLI、Node、静态一致');
  }
  for (const depth of [0,1,2,3]) {
    const md=`---\n标准号: GB/T 39999—2026\n中文名称: 目录命名验收\ntitle: 旧标题\nversion: v2\ntoc: ${depth}\n---\n## 目次 {role=toc}\n\n## 范围\n\n### 次级条\n\n#### 三级条\n\n##### 四级条\n`;
    const body={md,opts:{}};
    const response=await nativeFetch(base+'/api/render',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal(response.status,200);
    const online=await response.json();
    const offline=await (await browser.appFetch('/api/render',{body:JSON.stringify(body)})).json();
    sameHtml(offline.html,online.html,`GB toc ${depth}`);
    assert.deepEqual(offline.effective,online.effective);
    assert.equal(online.effective.toc,depth!==0);
    if(depth)assert.equal(online.effective.tocDepth,depth);
    const core=await render(md,{pagedHtml:true},{webSafe:true});
    const input=path.join(tmp,'toc.md'),output=path.join(tmp,'toc.html');
    await writeFile(input,md);
    execFileSync(process.execPath,['src/md2pdf.mjs',input,'--html-only','--paged-html=','-o',output],{cwd:root,stdio:'pipe'});
    sameHtml(await readFile(output,'utf8'),core.pagedHtml,`CLI toc ${depth}`);
    if(depth===3)assert.match(core.html,/class="toc-level-2"/);
    const staticFiles=await import(pathToFileURL(path.join(build.directory,'editor-files.mjs')));
    assert.equal(staticFiles.documentDownloadName(md,new Date(),'pdf'),documentDownloadName(md,new Date(),'pdf'));
    assert.equal(documentDownloadName(md,new Date(),'pdf'),'目录命名验收_v2.pdf');
  }
  console.log('✓ GB目录0–3级、CLI/Node/静态内容及中文名称下载命名一致');
  {
    const md='---\n标准号: GB/T 39999—2026\n中文名称: 显式三级目录\ntoc: 1\n---\n## 目次 {role=toc}\n\n## 范围\n\n### 次级\n\n#### 三级\n';
    const opts={toc:true,tocDepth:3},body={md,opts};
    const response=await nativeFetch(base+'/api/render',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal(response.status,200);
    const online=await response.json(),offline=await(await browser.appFetch('/api/render',{body:JSON.stringify(body)})).json();
    assert.equal(online.effective.tocDepth,3);
    sameHtml(offline.html,online.html,'explicit depth3 preview');
    const input=path.join(tmp,'explicit-toc.md'),output=path.join(tmp,'explicit-toc.html');
    await writeFile(input,md);
    execFileSync(process.execPath,['src/md2pdf.mjs',input,'--toc','--toc-depth','3','--html-only','--paged-html=','-o',output],{cwd:root,stdio:'pipe'});
    sameHtml(await readFile(output,'utf8'),(await render(md,{...opts,pagedHtml:true},{webSafe:true})).pagedHtml,'CLI explicit depth3');
  }
  for(const sort of ['auto','input','pinyin','alphabetical']) {
    const md=`# 索引排序验收\n\n## 范围 {#sec:scope}\n\n## 索引 {role=index}\n\n:::gb-index-section lang=zh sort=${sort}\n:::gb-index\n试验 | @sec:scope\n重庆 {sort-key="chong qing"} | @sec:scope\n刚度 | @sec:scope\n:::\n:::gb-index K\n控制 | @sec:scope\n:::\n:::`;
    const body={md,opts:{type:'gb',toc:false}};
    const core=await render(md,{...body.opts,pagedHtml:true},{webSafe:true});
    sameHtml((await browserRender(md,{...body.opts,pagedHtml:true},{webSafe:true})).pagedHtml,core.pagedHtml,'index '+sort+' browser core');
    const nodeResponse=await nativeFetch(base+'/api/render',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
    assert.equal(nodeResponse.status,200);
    const online=await nodeResponse.json(),offline=await(await browser.appFetch('/api/render',{body:JSON.stringify(body)})).json();
    sameHtml(offline.html,online.html,'index '+sort+' preview');
    const input=path.join(tmp,'index.md'),output=path.join(tmp,'index.html');await writeFile(input,md);
    execFileSync(process.execPath,['src/md2pdf.mjs',input,'--type','gb','--no-toc','--html-only','--paged-html=','-o',output],{cwd:root,stdio:'pipe'});
    sameHtml(await readFile(output,'utf8'),core.pagedHtml,'index '+sort+' CLI');
  }
  console.log('✓ GB索引 auto/input/pinyin/alphabetical、强制分组及排序键：CLI、Node、静态一致');
  for(const type of ['general','paper','skill','gb']) {
    const md='# 文字一致性\n\n## 正文 {subtitle="试验 结果"}\n\n正文。\n\n## 关键词 {role=keywords}\n\n甲 / 乙；H_{2}O\n\n'+(type==='gb'?'## 方法 {role=appendix subtitle="（资料性）"}\n\n内容。\n\n':'')+':::colophon\n"**编制**：甲" | | ""\n:::';
    const opts={type,toc:false},body={md,opts};
    const core=await render(md,{...opts,pagedHtml:true},{webSafe:true});
    assert.match(core.html,/class="heading-subtitle">试验 结果/);assert.match(core.html,/甲 \/ 乙；H<sub/);
    sameHtml((await browserRender(md,{...opts,pagedHtml:true},{webSafe:true})).pagedHtml,core.pagedHtml,type+': literal content core');
    const nodeResponse=await nativeFetch(base+'/api/render',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});assert.equal(nodeResponse.status,200);
    const online=await nodeResponse.json(),offline=await(await browser.appFetch('/api/render',{body:JSON.stringify(body)})).json();sameHtml(offline.html,online.html,type+': literal content preview');
    const input=path.join(tmp,'literal-'+type+'.md'),output=path.join(tmp,'literal-'+type+'.html');await writeFile(input,md);
    execFileSync(process.execPath,['src/md2pdf.mjs',input,'--type',type,'--no-toc','--html-only','--paged-html=','-o',output],{cwd:root,stdio:'pipe'});
    sameHtml(await readFile(output,'utf8'),core.pagedHtml,type+': literal content CLI');
  }
  console.log('✓ 通用副标题、普通段落关键词、三格落款：四模板 CLI、Node、静态一致');
  for(const md of ['# 旧属性\n\n## 标题 {nature=normative}','# 旧关键词\n\n## 关键词 {role=keywords}\n\n- 甲\n- 乙','# 旧落款\n\n:::colophon\nleft: 甲\nright: 乙\n:::']) {
    const body={md,opts:{type:'general'}};
    const online=await nativeFetch(base+'/api/render',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}),offline=await browser.appFetch('/api/render',{body:JSON.stringify(body)});
    assert.equal(online.status,400);assert.equal(offline.status,400);assert.deepEqual(await offline.json(),await online.json());
    const input=path.join(tmp,'retired-content.md');await writeFile(input,md);
    assert.throws(()=>execFileSync(process.execPath,['src/md2pdf.mjs',input,'--type','general','--html-only','-o',path.join(tmp,'retired.html')],{cwd:root,stdio:'pipe'}),e=>e.status!==0);
  }
  console.log('✓ 已移除 nature、列表关键词、旧落款语法：CLI、Node、静态均拒绝');
  const invalid={md:'---\nfont-size: bad\n---\n# Invalid',opts:{}};
  const online=await nativeFetch(base+'/api/render',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(invalid)});
  const offline=await browser.appFetch('/api/render',{body:JSON.stringify(invalid)});
  assert.equal(offline.status,online.status);assert.deepEqual(await offline.json(),await online.json());
  console.log(`✓ 产品版本 v${VERSION}、提交号及非法配置诊断一致`);
  console.log('未覆盖：浏览器交互、缓存更新、真实 PDF 排版与书签、手机打印；请完成交接文档中的人工验收。');
} finally {
  globalThis.fetch = nativeFetch;
  await app.close();
  await rm(tmp,{recursive:true,force:true});
}
