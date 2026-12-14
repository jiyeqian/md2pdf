import { scanFootnotes, planCitation, applyChanges } from '../web/editor-doi-helpers.mjs';
import { numberedReferenceIds } from '../web/editor-analysis.mjs';
import fs from 'node:fs';
import vm from 'node:vm';
import { Lexer } from '../vendor/marked.esm.js';
import { protectedRanges } from '../web/editor-quick-actions.mjs';
// 纯解析模块 web/editor-analysis.mjs 的行为检查（无需浏览器）。
//
// 覆盖：大纲上下文（frontmatter / 围栏）、交叉引用目标与诊断、脚注与 BibTeX、
// 不可信标记的纯文本处理、slugify / uniqueId、片段渲染与补全插入范围，以及大输入边界。
//
// 与渲染层（src/render.mjs）支持字符集不一致的地方只在 docs/md-editor-iteration.md 报告，
// 不在本文件里把断言改成“现状即正确”。
//
// Run: node --test tests/editor-analysis-checks.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import {
  analyzeMarkdown,
  slugify,
  uniqueId,
  renderSnippet,
  provideCompletions,
  SNIPPETS,
  MAX_DIAGNOSTICS,
  ID_SHAPE,
} from '../web/editor-analysis.mjs';

const BT = String.fromCharCode(96);
const FENCE = BT + BT + BT;

const codes = (result) => result.diagnostics.map((d) => d.code);
const of = (result, code) => result.diagnostics.filter((d) => d.code === code);
const ctx = (text, pos) => ({ text, pos: pos == null ? text.length : pos });

// ---------------------------------------------------------------- 大纲与上下文

test('frontmatter（--- 与 +++）内的伪标题与伪引用被忽略', () => {
  const md = ['---', 'title: 演示', 'note: \\ref{fig:假}', '---', '# 真标题', '', '## 甲'].join('\n');
  const r = analyzeMarkdown(md);
  assert.deepEqual(r.headings.map((h) => [h.level, h.text, h.line]), [[1, '真标题', 5], [2, '甲', 7]]);
  assert.deepEqual(r.occurrences, []);
  assert.deepEqual(r.targets, []);

  const toml = ['+++', 'title = "x"', '+++', '# 标题'].join('\n');
  assert.equal(analyzeMarkdown(toml).headings.length, 1);
});

test('未闭合的 frontmatter 不吞正文', () => {
  const r = analyzeMarkdown(['---', '# 标题'].join('\n'));
  assert.equal(r.headings.length, 1);
  assert.equal(r.headings[0].line, 2);
});

test('反引号 / 波浪号围栏内的标题、标签与引用被忽略', () => {
  const md = [
    '## 真',
    '',
    FENCE + 'js',
    '# 假标题',
    '\\ref{fig:假}',
    '{#fig:假}',
    FENCE,
    '',
    '~~~',
    '## 假标题（波浪）',
    '~~~',
    '',
    '## 真二',
  ].join('\n');
  const r = analyzeMarkdown(md);
  assert.deepEqual(r.headings.map((h) => [h.text, h.line]), [['真', 1], ['真二', 13]]);
  assert.deepEqual(r.occurrences, []);
  assert.deepEqual(r.targets, []);
});

test('未闭合围栏吞掉其后全部内容', () => {
  const md = [FENCE, '## 甲', '## 乙'].join('\n');
  assert.deepEqual(analyzeMarkdown(md).headings, []);
});

test('围栏开合规则：更长的闭围栏可闭合；短闭围栏与带反引号的信息串不生效', () => {
  const longer = [FENCE, 'x', BT.repeat(4), '## 甲'].join('\n');
  assert.equal(analyzeMarkdown(longer).headings.length, 1);

  const shorter = [BT.repeat(4), 'x', FENCE, '## 甲'].join('\n');
  assert.equal(analyzeMarkdown(shorter).headings.length, 0);

  // 反引号信息串里含反引号：不是围栏，后面的标题应当被识别
  const infoWithTick = [FENCE + 'a' + BT + 'b', '## 甲'].join('\n');
  assert.equal(analyzeMarkdown(infoWithTick).headings.length, 1);
});

test('标题解析：闭合 #、{#id} 标签、7 个 # 与 #tag 都不是标题', () => {
  const md = ['## 甲 ##', '### 乙 {#sec:b}', '####### 丙', '#tag'].join('\n');
  const r = analyzeMarkdown(md);
  assert.deepEqual(r.headings.map((h) => [h.level, h.text, h.id]),
    [[2, '甲', null], [3, '乙', 'sec:b']]);
});

// ---------------------------------------------------------------- 目标 / 引用 / 诊断

test('图、表、公式、锚点目标的种类与顺序', () => {
  const md = [
    '图：甲 {#fig:one}',
    '',
    '表：乙 {#tab:one}',
    '',
    '$$x \\label{eq:one}$$',
    '',
    '## 章节 {#sec:one}',
  ].join('\n');
  const r = analyzeMarkdown(md);
  assert.deepEqual(r.figures.map((f) => [f.id, f.title]), [['fig:one', '甲']]);
  assert.deepEqual(r.tables.map((t) => t.id), ['tab:one']);
  assert.deepEqual(r.equations.map((e) => [e.id, e.number]), [['eq:one', 1]]);
  assert.deepEqual(r.targets.map((t) => [t.id, t.kind]),
    [['fig:one', 'figure'], ['tab:one', 'table'], ['eq:one', 'equation'], ['sec:one', 'anchor']]);
});

test('公式编号按出现顺序递增，同一行多个 \\label 也分别计数', () => {
  const md = ['$$a \\label{eq:a}$$', '', '$$b \\label{eq:b} \\label{eq:c}$$'].join('\n');
  const r = analyzeMarkdown(md);
  assert.deepEqual(r.equations.map((e) => [e.id, e.number, e.line]),
    [['eq:a', 1, 1], ['eq:b', 2, 3], ['eq:c', 3, 3]]);
});

test('引用出现位置：kind 与 offset 精确', () => {
  const md = ['见 \\ref{fig:one} 与 $\\eqref{eq:one}$'].join('\n');
  const r = analyzeMarkdown(md);
  assert.deepEqual(r.occurrences.map((o) => [o.id, o.kind, o.offset]),
    [['fig:one', 'ref', md.indexOf('\\ref')], ['eq:one', 'eqref', md.indexOf('\\eqref')]]);
});

test('重复引用同一脚注不算重复定义，也不污染补全候选项', () => {
  const md = ['见[^astrom]与[^astrom]、[^astrom]。', '', '[^astrom]: 自适应控制'].join('\n');
  const r = analyzeMarkdown(md);
  assert.equal(r.footnotes.length, 1);
  assert.equal(r.targets.length, 1);
  assert.equal(of(r, 'duplicate-id').length, 0);
  assert.deepEqual(r.occurrences.map((o) => o.kind), ['footnote-ref', 'footnote-ref', 'footnote-ref']);

  const res = provideCompletions(ctx('见[^astr'), r);
  assert.equal(res.options.length, 1);
  assert.equal(res.options[0].label, 'astrom');
});

test('重复 ID（图标签 / 脚注定义）给出 duplicate-id 并指向首次定义行', () => {
  const md = ['图：a {#fig:one}', '', '图：b {#fig:one}', '', '[^n1]: x', '', '[^n1]: y'].join('\n');
  const r = analyzeMarkdown(md);
  const dups = of(r, 'duplicate-id');
  assert.equal(dups.length, 2);
  assert.deepEqual(dups.map((d) => [d.id, d.line]), [['fig:one', 3], ['n1', 7]]);
  assert.match(dups[0].message, /首次在第 1 行/);
});

test('缺失目标：\\ref 与 \\eqref 分别提示，且消息带原命令', () => {
  const md = ['\\ref{fig:nope}', '\\eqref{eq:nope}'].join('\n');
  const r = analyzeMarkdown(md);
  const missing = of(r, 'missing-target');
  assert.equal(missing.length, 2);
  assert.match(missing[0].message, /^\\ref\{fig:nope\}/);
  assert.match(missing[1].message, /^\\eqref\{eq:nope\}/);
  assert.deepEqual(missing.map((d) => d.line), [1, 2]);
});

test('已定义的引用不报缺失（图/表/公式/脚注）', () => {
  const md = [
    '图：a {#fig:one}',
    '表：b {#tab:one}',
    '$$x \\label{eq:one}$$',
    '[^n1]: 注',
    '',
    '见 \\ref{fig:one}、\\ref{tab:one}、\\eqref{eq:one}、[^n1]。',
  ].join('\n');
  const r = analyzeMarkdown(md);
  assert.equal(of(r, 'missing-target').length, 0);
  assert.equal(of(r, 'duplicate-id').length, 0);
});

test('空 ID 不产生目标与诊断', () => {
  const md = ['\\ref{}', '\\label{}', '{#}', '[^]: x'].join('\n');
  const r = analyzeMarkdown(md);
  assert.equal(r.targets.length, 0);
  assert.equal(r.occurrences.length, 0);
  assert.equal(r.diagnostics.length, 0);
});

test('Unicode ID 被登记为目标并给出 info 提示（与渲染层字符集不一致，见评审文档）', () => {
  const md = ['图：甲 {#fig:图}', '', '\\ref{fig:图}'].join('\n');
  const r = analyzeMarkdown(md);
  assert.deepEqual(r.targets.map((t) => t.id), ['fig:图']);
  assert.equal(of(r, 'missing-target').length, 0, '解析层认为该目标存在');
  assert.equal(ID_SHAPE.test('fig:图'), false);
  const uni = of(r, 'unicode-id');
  assert.equal(uni.length, 1);
  assert.equal(uni[0].severity, 'info');
});

test('脚注定义与 BibTeX 条目被收集，正文引用不重复入库', () => {
  const md = [
    '见[^r1]与[^r1]。',
    '',
    '[^r1]: @article{r1, author = {张三}, title = {标题}, journal = {期刊}, year = {2026},}',
  ].join('\n');
  const r = analyzeMarkdown(md);
  assert.equal(r.footnotes.length, 1);
  assert.equal(r.footnotes[0].id, 'r1');
  assert.match(r.footnotes[0].body, /^@article\{/);
  assert.deepEqual(codes(r), ['missing-bibliography']);
});

test('手写章节号提示：不一致给出应有序号，缺失给出缺失提示', () => {
  const md = ['# 标题', '## 2.1 甲', '## 乙'].join('\n');
  const r = analyzeMarkdown(md);
  const nums = of(r, 'heading-number');
  assert.equal(nums.length, 1);
  assert.equal(nums[0].line, 2);
  assert.match(nums[0].message, /按顺序应为 1）/);
  const miss = of(r, 'heading-number-missing');
  assert.equal(miss.length, 1);
  assert.equal(miss[0].line, 3);
});

// ---------------------------------------------------------------- 不可信标记

test('恶意标记只作为纯文本保留，不产生 HTML', () => {
  const evil = '<script>alert(1)</script><img src=x onerror=alert(2)>';
  const md = ['# ' + evil, '', '![<b>' + evil + '</b> {#fig:evil}](a.png)', '', FENCE, evil, FENCE].join('\n');
  const r = analyzeMarkdown(md);
  assert.equal(r.headings[0].text, evil, '标题文本原样保留（未转义、未注入）');
  assert.ok(r.figures[0].title.includes(evil), '图题注保留原始文本');
  assert.ok(!('html' in r), '结果里没有 HTML 字段');
  const strings = Object.values(r).filter((v) => typeof v === 'string');
  assert.ok(!strings.some((s) => s.includes('&lt;')), '没有 HTML 转义痕迹');
  assert.equal(r.headings.length, 1, '围栏内的恶意行不进入大纲');
});

// ---------------------------------------------------------------- slugify / uniqueId

test('slugify：转小写、压缩分隔符、裁剪长度，缺失回落到 fallback', () => {
  assert.equal(slugify('Hello World!'), 'hello-world');
  assert.equal(slugify('  --A__b-- '), 'a-b');
  assert.equal(slugify('总体指标', 'item'), 'item');
  assert.equal(slugify('', 'item'), 'item');
  assert.equal(slugify(null, 'item'), 'item');
  assert.equal(slugify('a'.repeat(40)).length, 32);
  assert.match(slugify('图 1.2'), /^[a-z0-9-]*$/);
});

test('uniqueId：Set / 数组都可用，冲突时递增且返回值一定不冲突', () => {
  assert.equal(uniqueId('a', []), 'a');
  assert.equal(uniqueId('a', new Set(['a'])), 'a-2');
  assert.equal(uniqueId('a', ['a', 'a-2']), 'a-3');
  assert.equal(uniqueId('', ['x']), 'x-2');
  const taken = new Set(['fig-x', 'fig-x-2']);
  const id = uniqueId('fig-x', taken);
  assert.equal(id, 'fig-x-3');
  assert.ok(!taken.has(id));
});

// ---------------------------------------------------------------- 片段

test('renderSnippet：未知片段抛错', () => {
  assert.throws(() => renderSnippet('nope'), /未知片段/);
});

test('renderSnippet：占位符全部被填充，不残留 {{…}}', () => {
  for (const name of Object.keys(SNIPPETS)) {
    if (SNIPPETS[name].text == null) continue;
    const keys = [...new Set([...SNIPPETS[name].text.matchAll(/\{\{(\w+)\}\}/g)].map((m) => m[1]))];
    const values = {};
    for (const k of keys) values[k] = '值-' + k;
    const { text } = renderSnippet(name, values);
    assert.ok(!/\{\{/.test(text), name + ' 残留占位符：' + text.slice(0, 160));
  }
});

test('renderSnippet：BibTeX 片段产出可被解析的单层花括号条目', () => {
  const { text, id } = renderSnippet('bibliography');
  assert.match(text, new RegExp('@article\{' + id + ',\s*\n'));
  assert.ok(text.includes('author = '), '字段被填充');
});

test('renderSnippet：wrap 类片段不产出整段文本', () => {
  for (const name of ['bold', 'italic', 'code']) {
    assert.equal(typeof SNIPPETS[name].wrap, 'string');
    assert.deepEqual(renderSnippet(name), { text: '', id: null });
  }
});

test('renderSnippet：ID 为 ASCII 安全串，重复插入互不冲突', () => {
  for (const name of Object.keys(SNIPPETS)) {
    const { id } = renderSnippet(name, { title: 'Robot Arm 2' }, { taken: [] });
    if (id == null) continue;
    assert.match(id, /^(?:(?:fig|tab|eq):)?[A-Za-z0-9][A-Za-z0-9_-]*$/, name + ' 的 ID 形态：' + id);
  }
  const taken = new Set();
  const ids = [];
  for (let i = 0; i < 50; i += 1) {
    const { id } = renderSnippet('figure', { title: 'Robot Arm' }, { taken });
    ids.push(id);
    taken.add(id);
  }
  assert.equal(new Set(ids).size, 50);
  assert.deepEqual(ids.slice(0, 3), ['fig:robot-arm', 'fig:robot-arm-2', 'fig:robot-arm-3']);
});

test('Mermaid 片段接受共用图片 ID 并保留可引用的图题', () => {
  const { text, id } = renderSnippet('figure', { title: 'Mermaid 图表' }, { idBase: 'figure-3' });
  assert.equal(id, 'fig:figure-3');
  assert.ok(text.startsWith('图：Mermaid 图表 {#fig:figure-3}\n\n'));
  const result = analyzeMarkdown(text);
  assert.equal(result.figures[0].id, id);
  assert.equal(result.figures[0].title, 'Mermaid 图表');
});

test('公式片段：唯一 \\label，不追加自动引用句，回灌解析器无缺失诊断', () => {
  const { text, id } = renderSnippet('formula');
  assert.equal(id, 'eq:equation-1');
  assert.ok(text.includes('\\label{' + id + '}'));
  assert.ok(!text.includes('\\eqref{'), '不应自动追加 \\eqref 引用句');
  assert.ok(!text.includes('如式'), '不应自动生成「如式 … 所示」句子');
  const r = analyzeMarkdown(text);
  assert.deepEqual(r.equations.map((e) => e.id), [id]);
  assert.deepEqual(codes(r), []);
});

test('公式编号从 1 开始、跳过已有最大编号，并与图片或旧式标签分开', () => {
  const next = taken => renderSnippet('formula', {}, { taken }).id;
  assert.equal(next(new Set(['eq:formula', 'eq:custom-9', 'fig:image-15'])), 'eq:equation-1');
  assert.equal(next(['eq:equation-1','eq:formula-3','eq:equation-3-2']), 'eq:equation-4');
  assert.equal(next(['eq:formula-2','eq:equation-5']), 'eq:equation-6');
  assert.equal(next(['eq:formula-9007199254740992']), 'eq:equation-9007199254740993');
});

test('分配编号时保留正文的悬空引用，但不计算代码或不匹配的引用命令', () => {
  const tick = String.fromCharCode(96);
  const source = [
    '---', String.raw`title: '\ref{fig:figure-90}'`, '---', '',
    String.raw`见 \ref{fig:image-5} 和 \eqref{eq:formula-7}。`, '',
    String.raw`- 列表中的 \ref{tab:table-4}`, '',
    String.raw`[^note]: \ref{fig:figure-6}`, '',
    tick + String.raw`\ref{fig:figure-91}` + tick, '',
    FENCE + 'md', String.raw`\eqref{eq:equation-92}`, FENCE, '',
    '    ' + String.raw`\ref{tab:table-93}`, '',
    String.raw`\\ref{fig:figure-94} \eqref{tab:table-95} \ref{eq:equation-96}`,
  ].join('\n');
  const reserved = numberedReferenceIds(source);
  assert.deepEqual([...reserved], ['fig:image-5','eq:formula-7','tab:table-4','fig:figure-6']);
  assert.equal(renderSnippet('formula', {}, {taken:reserved}).id,'eq:equation-8');
  assert.equal(renderSnippet('table', {}, {taken:reserved}).id,'tab:table-5');
  const diagnostics = analyzeMarkdown(source).diagnostics;
  assert.ok(diagnostics.some(d => d.code === 'missing-target' && d.id === 'fig:image-5'));
});

test('普通、BibTeX 和 DOI 共享 ref-N 序列，保留已有正文引用', () => {
  let md = '未定义的旧引用 [^ref-5]；代码 `[^ref-99]`。';
  for (const [kind, expected] of [['footnote', 'ref-6'], ['bibliography','ref-7']]) {
    const result = renderSnippet(kind, {}, {taken:scanFootnotes(md).taken});
    assert.equal(result.id,expected);
    md += '\n\n'+result.text;
  }
  const result = planCitation({markdown:md, at:0, doi:'10.1000/example', bibtex:'@article{originalKey, doi={10.1000/example}}'});
  assert.equal(result.id,'ref-8');
  const out = applyChanges(md,result.changes);
  assert.match(out, /\[\^ref-8\]: @article\{originalKey,/);
  assert.match(out, /旧引用 \[\^ref-5\]/);
});

test('脚注 / 表格片段自洽：ID 一致且回灌解析器无缺失诊断', () => {
  const fn = renderSnippet('footnote');
  const r1 = analyzeMarkdown(fn.text);
  assert.equal(r1.footnotes.length, 1);
  assert.equal(r1.footnotes[0].id, fn.id);
  assert.deepEqual(codes(r1), ['missing-bibliography']);

  const tb = renderSnippet('table', { title: '指标' });
  assert.equal(tb.id, 'tab:table-1');
  assert.equal(renderSnippet('table', {title:'附表'}, {taken:['tab:old','tab:table-5','eq:formula-9']}).id, 'tab:table-6');
  const r2 = analyzeMarkdown(tb.text);
  assert.deepEqual(r2.tables.map((t) => t.id), [tb.id]);
  assert.deepEqual(codes(r2), []);
});

// ---------------------------------------------------------------- 补全

const FIXTURE = [
  '## 甲',
  '',
  '图：图一 {#fig:one}',
  '',
  '表：表一 {#tab:one}',
  '',
  '$$x \\label{eq:one}$$',
  '',
  '[^n1]: 注一',
  '',
  '见[^n1]与[^n1]。',
].join('\n');
const FA = analyzeMarkdown(FIXTURE);

test('provideCompletions：[^ 前缀给出脚注候选与正确插入范围', () => {
  const text = '参见[^n';
  const res = provideCompletions(ctx(text), FA);
  assert.equal(res.from, text.lastIndexOf('n'));
  assert.deepEqual(res.options.map((o) => [o.label, o.type, o.apply]), [['n1', 'footnote', 'n1]']]);

  const none = provideCompletions(ctx('参见[^zz'), FA);
  assert.equal(none.from, '参见[^zz'.indexOf('zz'));
  assert.deepEqual(none.options, [], '已触发但无匹配候选');
});

test('文献引用只补全文档中已有定义，确认时替换原闭括号', () => {
  const text = '[^paper]: 普通文献\n\n[^bib]: @article{bib, title={论文}}\n\n参见[^]';
  const pos = text.lastIndexOf(']');
  const result = provideCompletions({ text, pos }, analyzeMarkdown(text));
  assert.deepEqual(result.options.map((option) => option.label), ['paper', 'bib']);
  assert.equal(result.to, text.length);
  for (const option of result.options) {
    const applied = text.slice(0, result.from) + option.apply + text.slice(result.to);
    assert.ok(applied.endsWith('[^' + option.label + ']'));
  }
  const missing = provideCompletions(ctx('[^'), analyzeMarkdown('正文无文献'));
  assert.deepEqual(missing.options, []);
});

test('provideCompletions：\\ref{ 前缀按已输入 ID 过滤并给出正确插入范围', () => {
  const text = '如图 \\ref{fig:';
  const res = provideCompletions(ctx(text), FA);
  assert.equal(res.from, text.indexOf('fig:'), '替换范围应覆盖已输入的 fig:');
  assert.deepEqual(res.options.map((o) => o.label), ['fig:one']);
});

test('provideCompletions：\\eqref{ 前缀按已输入 ID 过滤并给出正确插入范围', () => {
  const text = '式 \\eqref{eq:';
  const res = provideCompletions(ctx(text), FA);
  assert.equal(res.from, text.indexOf('eq:'), '替换范围应覆盖已输入的 eq:');
  assert.deepEqual(res.options.map((o) => o.label), ['eq:one']);
});

test('provideCompletions：\\ref 候选排除脚注，\\eqref 候选以公式为主', () => {
  const res = provideCompletions(ctx('\\ref{'), FA);
  const labels = res.options.map((o) => o.label);
  assert.ok(labels.includes('fig:one') && labels.includes('tab:one'));
  assert.ok(!labels.includes('eq:one'), '公式使用 eqref，普通 ref 仅匹配图表');
  assert.ok(!labels.includes('n1'), '脚注 ID 不作为 \\ref 候选');
});

test('provideCompletions：未触发 / 上下文无效时返回 null', () => {
  assert.equal(provideCompletions(ctx('普通文字'), FA), null);
  assert.equal(provideCompletions(ctx('已闭合 \\ref{fig:one}'), FA), null);
  assert.equal(provideCompletions(null, FA), null);
  assert.equal(provideCompletions({ text: 'x' }, FA), null);
  assert.equal(provideCompletions(ctx('\\ref{fig:'), null), null);
});

test('补全替换已有标识尾部和定界符，光标可落在完整引用之后', () => {
  for (const [text, pos, expected] of [
    ['图 \\ref{fig:ow}。', '图 \\ref{fig:o'.length, '图 \\ref{fig:one}。'],
    ['注[^n]。', '注[^n'.length, '注[^n1]。'],
  ]) {
    const result = provideCompletions({ text, pos }, FA);
    assert.ok(result.options.length);
    const output = text.slice(0, result.from) + result.options[0].apply + text.slice(result.to);
    assert.equal(output, expected);
  }
});

test('frontmatter 与行内代码中的引用示例不参与补全或缺失检查', () => {
  assert.equal(provideCompletions(ctx('---\nname: \\ref{fig:'), FA), null);
  assert.equal(provideCompletions(ctx('示例 `\\ref{fig:'), FA), null);
  assert.equal(analyzeMarkdown('示例 `\\ref{fig:missing}`').occurrences.length, 0);
});

test('provideCompletions：代码围栏内不触发', () => {
  const text = ['## 甲', '', FENCE + 'js', 'const x = \\ref{fig:', FENCE].join('\n');
  const pos = text.indexOf('\\ref{fig:') + '\\ref{fig:'.length;
  assert.equal(provideCompletions({ text, pos }, FA), null, '围栏内的 \\ref{ 不应触发补全');
});

// ---------------------------------------------------------------- 规模与边界

test('空输入与非字符串输入返回空结果', () => {
  for (const src of ['', null, undefined, 42]) {
    const r = analyzeMarkdown(src);
    assert.deepEqual(r.counts, { headings: 0, targets: 0, occurrences: 0, diagnostics: 0, truncated: false });
    assert.deepEqual(r.diagnostics, []);
  }
});

test('约 200KB 输入：耗时可控、诊断条数封顶并标记截断', () => {
  let big = '';
  for (let i = 0; i < 4000; i += 1) {
    big += '## 章节 ' + i + '\n\n段落 \\ref{fig:missing' + i + '} 与 [^n' + i + ']: 定义\n\n';
  }
  assert.ok(big.length > 190000, '样本大小 ' + big.length);
  const t0 = Date.now();
  const r = analyzeMarkdown(big);
  const dt = Date.now() - t0;
  assert.ok(dt < 2000, '耗时 ' + dt + 'ms（上限 2000ms）');
  assert.equal(r.diagnostics.length, MAX_DIAGNOSTICS);
  assert.equal(r.counts.truncated, true);
  assert.equal(r.counts.headings, 4000);
  assert.equal(r.counts.diagnostics, r.diagnostics.length);
});

test('超长单行：无灾难性回溯，耗时可控', () => {
  const line = '\u53c2\u89c1 \\ref{fig:a}'.repeat(8000);
  assert.ok(line.length > 100000);
  const t0 = Date.now();
  const r = analyzeMarkdown(line);
  const dt = Date.now() - t0;
  assert.ok(dt < 2000, '耗时 ' + dt + 'ms（上限 2000ms）');
  assert.equal(r.occurrences.length, 8000);
  assert.equal(r.diagnostics.length, MAX_DIAGNOSTICS);
});

test('图表片段不追加引用例句，分割线使用独立段落', () => {
  assert.ok(!SNIPPETS.figure.text.includes('如图'));
  assert.equal(SNIPPETS.rule.text, '\n\n---\n\n');
});

test('列表操作在空白行插入标记，同时保留多行中的空段', () => {
  const source = fs.readFileSync(new URL('../web/editor-pro.js', import.meta.url), 'utf8');
  const fn = source.slice(source.indexOf('function transformLines('), source.indexOf('\nfunction ', source.indexOf('function transformLines(') + 1));
  for (const [value, kind, expected] of [['', 'ul-dash', '- '], ['   ', 'ol', '1. '], ['甲\n\n乙', 'ul-dash', '- 甲\n\n- 乙']]) {
    let result;
    const lines = value.split('\n');
    const sandbox = {
      getApi: () => ({ getValue: () => value, replaceRange: (a, b, text) => { result = value.slice(0, a) + text + value.slice(b); } }),
      coreHelpers: () => ({ offsetToLine: (text, pos) => text.slice(0, pos).split('\n').length, lineToOffset: (text, line) => text.split('\n').slice(0, line - 1).reduce((n, x) => n + x.length + 1, 0) }),
      HEADING_PREFIX: {}, LIST_MARK: { 'ul-dash': '- ', ol: '1. ' }, ANY_LIST_MARK: /^\s*(?:[-*+] |\d+\. )/, selectRange() {},
    };
    vm.runInNewContext(fn + `\n;transformLines({from:0,to:${lines.length > 1 ? value.length : 0}},'${kind}');`, sandbox);
    assert.equal(result, expected);
  }
});

test('引用插入展示已有候选；无候选保留空引用并提示', () => {
  const source = fs.readFileSync(new URL('../web/editor-pro.js', import.meta.url), 'utf8');
  const start = source.indexOf('function insertReference(');
  const fn = source.slice(start, source.indexOf('\nfunction ', start + 1));
  for (const mode of ['ref', 'eqref', 'noteref']) for (const candidates of [true, false]) {
    let inserted, selection, opened = 0;
    const status = { textContent: '' };
    const sandbox = {
      getApi: () => ({ getValue: () => '', getSelection: () => ({ from: 0, to: 0 }), replaceRange: (a, b, text) => { inserted = text; }, startCompletion: () => { opened++; } }),
      analyzeValue: () => ({}), analyzeAndCache: () => ({}), provideCompletions: () => ({ options: candidates ? [{ label: 'existing' }] : [] }),
      selectRange: (a, b) => { selection = [a, b]; },
      window: { mdStatus: { set: (_source, _key, text) => { status.textContent = text; } } },
    };
    vm.runInNewContext(fn + `\n;insertReference('${mode}');`, sandbox);
    const open = mode === 'noteref' ? '[^' : '\\' + mode + '{';
    assert.equal(inserted, open + (mode === 'noteref' ? ']' : '}'));
    assert.equal(opened, candidates ? 1 : 0);
    assert.equal(selection[0], open.length);
    assert.equal(selection[1], open.length);
    assert.equal(!!status.textContent, !candidates);
  }
});


test('short reference commands use icon entry rather than textual completion', () => {
  for (const input of ['\\', '\\r', '\\e', '\\b']) {
    assert.equal(provideCompletions({ text: input, pos: input.length }, analyzeMarkdown(input)), null);
  }
});

test('编辑事件、防抖分析与补全复用同一份分析结果', () => {
  const source = fs.readFileSync(new URL('../web/editor-pro.js', import.meta.url), 'utf8');
  const calls = [];
  const modules = {
    './runtime-request.mjs': { appFetch: async () => ({ ok:true, json:async () => ({}) }) },
    './editor-quick-actions.mjs': { installQuickActions() {} },
    './editor-analysis.mjs': {
      analyzeMarkdown(value) { calls.push(value); return { source:value, headings:[], targets:[], footnotes:[], occurrences:[], diagnostics:[], counts:{headings:0,targets:0,occurrences:0,diagnostics:0,truncated:false} }; },
      renderSnippet() { return {text:''}; }, provideCompletions(_context, analysis) { return {options:[{label:analysis.source}]}; },
    },
  };
  const listeners = new Map(), timers = new Map(); let nextTimer = 0, completion, currentValue = '';
  const panel = { append(){} };
  function fakeNode() {
    const children=[];
    return { classList:{add(){}}, append(...nodes){children.push(...nodes);}, appendChild(node){children.push(node);}, replaceChildren(...nodes){children.splice(0,children.length,...nodes);},
      addEventListener(){}, setAttribute(){}, querySelector(){return fakeNode();}, querySelectorAll(){return [];}, closest(){return null;}, style:{}, dataset:{}, hidden:false, textContent:'', type:'' };
  }
  const doc = { dispatchEvent() {}, addEventListener(type, fn) { listeners.set(type, fn); }, querySelector(selector) { return selector === '.editor-panel' ? panel : null; }, createElement:fakeNode };
  const sidebarContent = fakeNode();
  const sidebars = { icons:{outline:"",assistant:""}, create:()=>({content:sidebarContent,addView({content}){sidebarContent.append(content);}}) };
  const editor = { __mounted:true, getValue:()=>currentValue, getSelection:()=>({from:0,to:0,text:''}), setCompletions(fn){completion=fn;},
    replaceRange(){}, setSelection(){}, focus(){}, dispatchEvent(){}, startCompletion(){} };
  const sandbox = { console, window:{mdEditor:editor, mdEditorTools:{}, mdPanelSidebars:sidebars, requestAnimationFrame:fn=>fn()},
    document:doc, CustomEvent:class { constructor(type,init){this.type=type;this.detail=init?.detail;} }, setTimeout(fn){const id=++nextTimer;timers.set(id,fn);return id;}, clearTimeout(id){timers.delete(id);},
    setInterval(){}, clearInterval(){}, URL, fetch:async()=>({ok:true,json:async()=>({})}),
    importModule:specifier=>modules[specifier] };
  const transformed = source.replace(/^import \{ appFetch \} from '\.\/runtime-request\.mjs';\n/m,'')
    .replace(/^import \{ installQuickActions \} from '\.\/editor-quick-actions\.mjs';\n/m,'')
    .replace(/^import \{[\s\S]*?\} from '\.\/editor-analysis\.mjs';\n/m,'')
    .replaceAll('appFetch(', 'fixture.importModule("./runtime-request.mjs").appFetch(')
    .replaceAll('installQuickActions(', 'fixture.importModule("./editor-quick-actions.mjs").installQuickActions(')
    .replaceAll('analyzeMarkdown(', 'fixture.importModule("./editor-analysis.mjs").analyzeMarkdown(')
    .replaceAll('renderSnippet(', 'fixture.importModule("./editor-analysis.mjs").renderSnippet(')
    .replaceAll('provideCompletions(', 'fixture.importModule("./editor-analysis.mjs").provideCompletions(');
  // Run the actual module body in an isolated browser-like scope. Imports are replaced with counting fixtures.
  const wrapped = transformed.replace("'use strict';", "'use strict';\nconst fixture=globalThis.__fixture;");
  const context = vm.createContext({ __fixture:sandbox, fixture:sandbox, console, window:sandbox.window, document:doc, CustomEvent:sandbox.CustomEvent,
    setTimeout:sandbox.setTimeout, clearTimeout:sandbox.clearTimeout, URL, Promise, Map, Set, Array, Object, String, Number, Math, RegExp, JSON });
  vm.runInContext(wrapped, context);
  listeners.get('md-editor-ready')();
  assert.equal(calls.length,1,'initial document is analyzed once');
  currentValue = '# 粘贴长文\n'.repeat(6000);
  listeners.get('md-editor-change')({detail:{value:currentValue}});
  assert.equal(calls.length,1,'ordinary edit does not synchronously analyze a large document');
  currentValue += '新输入';
  listeners.get('md-editor-change')({detail:{value:currentValue}});
  assert.equal(calls.length,1,'consecutive edits do not synchronously analyze');
  assert.equal(timers.size,1,'only latest document is queued');
  [...timers.values()].forEach(fn=>fn());
  assert.equal(calls.length,2,'debounced analysis only analyzes the latest edit');
  const offered = completion({text:currentValue,pos:currentValue.length});
  assert.equal(offered.options[0].label,currentValue);
  assert.equal(calls.length,2,'completion consumer reuses the same analyzed text');
  currentValue += '\n追加';
  completion({text:currentValue,pos:currentValue.length});
  assert.equal(calls.length,3,'a changed completion context is analyzed once');
});

test('frontmatter fields match independent of document type and preserve optimal caret', () => {
  const complete = (body, typed) => {
    const text = '---\n' + body + '\n---';
    const pos = text.lastIndexOf(typed) + typed.length;
    return provideCompletions({ text, pos }, analyzeMarkdown(text));
  };
  assert.equal(complete('title: Existing\n标准', '标准').options.some(o => o.label === '标准号'), true);
  assert.equal(complete('title: Existing\ntit', 'tit').options.some(o => o.label === 'title'), true);
  const scalar = complete('author:', 'author').options[0];
  assert.equal(scalar.apply, 'author: ""');
  assert.equal(scalar.selectionOffset, scalar.apply.length - 1);
  const list = complete('起草单', '起草单').options[0];
  assert.equal(list.apply, '起草单位: \n  - ');
  assert.equal(list.selectionOffset, list.apply.length);
  assert.deepEqual(complete('zzzz', 'zzzz').options, []);
  assert.equal(complete('  tit', 'tit'), null);
  assert.equal(complete('author: someone', 'author'), null);
  assert.equal(complete('header', 'header').options[0].label, 'header');
  assert.equal(complete('font-size: 12\nfont', 'font').options.some(o => o.label === 'fontSize'), false);
});

test('field completion replaces remaining key and existing colon only once', () => {
  const text = '---\nauthor: \n---';
  const pos = text.indexOf('author') + 3;
  const result = provideCompletions({ text, pos }, analyzeMarkdown(text));
  const option = result.options.find(o => o.label === 'author');
  assert.equal(text.slice(0, result.from) + option.apply + text.slice(result.to), '---\nauthor: ""\n---');
  const listText = '---\n起草单位:\n---';
  const list = provideCompletions({ text: listText, pos: listText.indexOf('起草单位') + 2 }, analyzeMarkdown(listText));
  assert.equal(listText.slice(0, list.from) + list.options[0].apply + listText.slice(list.to), '---\n起草单位: \n  - \n---');
  assert.equal(provideCompletions({ text: '---\ntit', pos: 7 }, analyzeMarkdown('---\ntit')), null);
});

test('field catalog contains only config definitions and supported documented metadata', async () => {
  const { FRONTMATTER_FIELDS, CONFIG_FIELDS, FM_ALIASES, METADATA_FIELDS } = await import('../src/frontmatter-fields.mjs');
  assert.equal(FRONTMATTER_FIELDS.length, new Set(FRONTMATTER_FIELDS).size);
  for (const field of CONFIG_FIELDS) {
    const preferred = FM_ALIASES[field]?.[0] || field;
    assert.ok(FRONTMATTER_FIELDS.includes(preferred));
    if (preferred !== field) assert.ok(!FRONTMATTER_FIELDS.includes(field));
  }
  assert.ok(FRONTMATTER_FIELDS.includes('toc-depth'));
  assert.ok(!FRONTMATTER_FIELDS.includes('tocDepth'));
  assert.ok(!FRONTMATTER_FIELDS.includes('colophon'));
  const renderer = ['render.mjs', 'paper-authors.mjs'].map(file => fs.readFileSync(new URL('../src/' + file, import.meta.url), 'utf8')).join('\n');
  const docs = fs.readFileSync(new URL('../docs/gb-template.md', import.meta.url), 'utf8');
  const files = fs.readFileSync(new URL('../web/editor-files.mjs', import.meta.url), 'utf8');
  for (const field of METADATA_FIELDS) assert.ok(renderer.includes(field) || docs.includes('`' + field + '`') || (field === 'version' && files.includes("frontmatterScalar(markdown, 'version')")), field);
});


test('frontmatter value recommendations are scoped, canonical and use parser definitions', async () => {
  const { frontmatterValueCatalog, parseFrontmatter, resolveDocumentOptions } = await import('../src/config.mjs');
  const { FRONTMATTER_FIELDS, FEATURES } = await import('../src/frontmatter-fields.mjs');
  const catalog = frontmatterValueCatalog();
  const complete = body => {
    const text = '---\n' + body + '\n---';
    const pos = text.length - 4;
    return provideCompletions({ text, pos, frontmatterValues: catalog }, analyzeMarkdown(text));
  };
  assert.deepEqual(complete('toc-depth: ').options.map(o => o.label), ['1', '2', '3']);
  assert.deepEqual(complete('toc: ').options.map(o => o.label), ['0', '1', '2', '3']);
  assert.deepEqual(complete('header: ').options.map(o => o.label), ['true', 'false']);
  assert.deepEqual(complete('bibliography: ').options.map(o => o.label), ['footnote', 'bib']);
  assert.deepEqual(complete('toc-depth: 2').options.map(o => o.label), ['2']);
  assert.deepEqual(complete('numbering: ').options.map(o => o.label), catalog.numbering);
  assert.deepEqual(complete('chapter-start:').options.map(o => o.label), ['continuous', 'page', 'odd-page']);
  for (const field of ['theme', 'type', 'number-scheme']) {
    const key = field === 'number-scheme' ? 'numberScheme' : field;
    assert.deepEqual(complete(field + ': ').options.map(o => o.label), catalog[key]);
  }
  assert.deepEqual(complete('enable: \n  - ').options.map(o => o.label), Object.keys(FEATURES));
  assert.deepEqual(complete('disable: \n  - toc\n  - gb').options.map(o => o.label), ['gb-cover', 'gb-defaults']);
  assert.equal(complete('author: abc'), null);
  assert.equal(complete('title: ""'), null);
  assert.equal(complete('custom:\n  - toc'), null);
  assert.equal(complete('title: |\n  enable:\n  - toc'), null);
  assert.ok(FRONTMATTER_FIELDS.includes('colophon-enabled'));
  assert.ok(!FRONTMATTER_FIELDS.includes('colophonEnabled'));
  assert.ok(!FRONTMATTER_FIELDS.includes('ics'));
  assert.ok(!FRONTMATTER_FIELDS.includes('ccs'));
  for (const field of ['author', 'date', '发布日期', '实施日期', '全部代替标准', '代替标准']) {
    const candidate = complete(field).options.find(o => o.label === field);
    assert.equal(candidate.apply, field + ': ""');
    assert.equal(candidate.selectionOffset, candidate.apply.length - 1);
  }
  for (const field of ['tags']) {
    const candidate = complete(field).options.find(o => o.label === field);
    assert.equal(candidate.apply, field + ': \n  - ');
    assert.equal(candidate.selectionOffset, candidate.apply.length);
  }
  assert.equal(complete('font-size').options[0].apply, 'font-size: ');
  const quoted = complete('tit').options.find(o => o.label === 'title');
  assert.equal(quoted.apply, 'title: ""');
  assert.equal(quoted.selectionOffset, quoted.apply.length - 1);
  const enumeration = complete('toc-depth').options[0];
  assert.equal(enumeration.apply, 'toc-depth: ');
  assert.equal(enumeration.startCompletion, true);
  const list = complete('enable').options[0];
  assert.equal(list.apply, 'enable: \n  - ');
  assert.equal(list.startCompletion, true);
  const source = '---\ncolophon-enabled: false\n---\nBody';
  const parsed = parseFrontmatter(source);
  assert.equal(resolveDocumentOptions({}, parsed.fm).colophonEnabled, false);
  assert.equal(resolveDocumentOptions({}, { colophonEnabled: false }).colophonEnabled, false);
  assert.throws(() => parseFrontmatter('---\nheader: true\nheader: false\n---'), /重复字段/);
});


test('confirming frontmatter values supplies a missing colon separator only once', async () => {
  const { frontmatterValueCatalog, parseFrontmatter } = await import('../src/config.mjs');
  for (const [input, value, expected] of [
    ['type:', 'general', 'type: general'],
    ['type:gen', 'general', 'type: general'],
    ['type: general', 'general', 'type: general'],
    ['type:  gen', 'general', 'type:  general'],
    ['toc-depth:', '2', 'toc-depth: 2'],
    ['header:', 'true', 'header: true'],
  ]) {
    const text = '---\n' + input + '\n---';
    const result = provideCompletions({ text, pos: 4 + input.length, frontmatterValues: frontmatterValueCatalog() }, analyzeMarkdown(text));
    const option = result.options.find(o => o.label === value);
    const completed = text.slice(0, result.from) + option.apply + text.slice(result.to);
    assert.equal(completed, '---\n' + expected + '\n---');
    assert.doesNotThrow(() => parseFrontmatter(completed));
  }
});

test('version is recommended as a quoted filename metadata field',()=>{
 const text='---\nvers\n---';
 const result=provideCompletions({text,pos:8},analyzeMarkdown(text));
 assert.equal(result.options[0].label,'version');
 assert.equal(result.options[0].apply,'version: ""');
 assert.equal(result.options[0].selectionOffset,'version: "'.length);
});


test('pagebreak insertion preserves selections, isolates the marker and reuses existing newlines', () => {
  const source=fs.readFileSync(new URL('../web/editor-pro.js',import.meta.url),'utf8');
  const start=source.indexOf('function insertPagebreak(');
  const fn=source.slice(start,source.indexOf('\nfunction ',start+1));
  for(const [input,from,to,expected,cursor] of [
    ['',0,0,'<!-- pagebreak -->\n',19],
    ['abc',1,1,'a\n<!-- pagebreak -->\nbc',21],
    ['abc',0,3,'abc\n<!-- pagebreak -->\n',23],
    ['abc\nnext',0,3,'abc\n<!-- pagebreak -->\nnext',23],
    ['abc\n\nnext',4,4,'abc\n<!-- pagebreak -->\nnext',23],
  ]){
    let value=input,position,edits=0;
    const sandbox={getApi:()=>({getValue:()=>value,replaceRange(a,b,insert){value=value.slice(0,a)+insert+value.slice(b);edits++;}}),selectRange(a,b){assert.equal(a,b);position=a;}};
    vm.runInNewContext(fn+`\ninsertPagebreak({from:${from},to:${to}});`,sandbox);
    assert.equal(value,expected);assert.equal(position,cursor);assert.equal(edits,1);
  }
});

test('GB 指令补全只在有效 GB 模板的块起始位置出现', () => {
  const complete = (text, templateType = 'gb', pos = text.length) => provideCompletions({ text, pos, templateType }, analyzeMarkdown(text));
  const all = complete(':::');
  assert.equal(all.options.length, 23);
  assert.ok(all.options.every(option => (option.label.startsWith('gb-')||['kicker','colophon'].includes(option.label)) && option.detail));
  assert.deepEqual(complete(':::gb-figure-f').options, []);
  assert.deepEqual(complete(':::', 'general').options.map(o=>o.label),['kicker','colophon']);
  assert.equal(complete('正文 :::'), null);
  assert.equal(complete('```\n:::'), null);
  assert.equal(complete('---\ntitle: x\n:::'), null);
  assert.equal(complete('`:::gb-'), null);
  assert.equal(complete('---\ntitle: x\n---\n:::', 'gb').options.length, 23);
});

test('GB 指令补全插入有效参数与成对结构，并复用已有关闭行', () => {
  const apply = (text, label, pos = text.length) => {
    const result = provideCompletions({ text, pos, templateType: 'gb' }, analyzeMarkdown(text));
    const option = result.options.find(item => item.label === label);
    assert.ok(option);
    return { text: text.slice(0, result.from) + option.apply + text.slice(result.to), option };
  };
  assert.match(apply(':::', 'gb-term').text, /^:::gb-term\n.+\nterm name\n\n.+\n:::$/);
  assert.match(apply(':::', 'gb-index').text, /^:::gb-index\n.+ \| @sec:section\n:::$/);
  assert.match(apply(':::', 'gb-note scope=table position=bottom label="注："').text, /^:::gb-note scope=table position=bottom label=\"注：\"\n/);
  const closed = apply(':::gb-\n:::', 'gb-note', 6);
  assert.equal(closed.text, ':::gb-note\n注的内容\n:::');
  assert.equal(closed.option.selectionOffset, 'gb-note\n'.length);
  assert.equal(apply(':::gb-note\n:::', 'gb-note', 6).text, ':::gb-note\n注的内容\n:::');
});

test('GB 补全保留已有非空块，并正确跳过嵌套块和代码围栏', () => {
  const complete = text => {
    const pos = text.indexOf('\n');
    const result = provideCompletions({ text, pos, templateType: 'gb' }, analyzeMarkdown(text));
    const option = result.options.find(item => item.label === 'gb-note');
    return text.slice(0, result.from) + option.apply + text.slice(result.to);
  };
  for (const body of ['已有正文', ':::gb-example\n嵌套\n:::\n后文', '```\n:::\n```\n后文']) {
    const text = ':::gb-\n' + body + '\n:::';
    assert.equal(complete(text), ':::gb-note\n' + body + '\n:::');
  }
  const unclosed = ':::gb-\n```\n:::\n```';
  assert.equal(complete(unclosed), ':::gb-note\n注的内容\n:::\n```\n:::\n```', '围栏内闭合行不应被误认');
});

test('示例补全提供标签独立和同行两种明确选项',()=>{
  const text=':::gb-ex';
  const result=provideCompletions({text,pos:text.length,templateType:'gb'},analyzeMarkdown(text));
  assert.equal(result.options.length,2);
  assert.match(result.options.find(o=>o.label==='gb-example').apply,/^gb-example\n/);
  assert.match(result.options.find(o=>o.label==='gb-example layout=inline').apply,/^gb-example layout=inline\n/);
});


test('新索引补全优先提供中英分区并保留旧分组入口',()=>{
  const text=':::gb-index';
  const result=provideCompletions({text,pos:text.length,templateType:'gb'},analyzeMarkdown(text));
  assert.deepEqual(result.options.map(o=>o.label),['gb-index-section','gb-index-section lang=en','gb-index']);
  assert.match(result.options[0].apply,/^gb-index-section lang=zh\n/);
  assert.match(result.options[1].apply,/^gb-index-section lang=en\n/);
  assert.ok(result.options[0].apply.endsWith(':::\n:::'));
});

test('fonts and common content completion use the requested editable defaults',async()=>{
 const complete=(text,templateType='general',pos=text.length)=>provideCompletions({text,pos,templateType},analyzeMarkdown(text));
 const text='---\nfon\n---';
 const option=complete(text,'general',text.indexOf('fon')+3).options.find(o=>o.label==='fonts');
 assert.equal(option.apply,'fonts:\n  heading: "PostScript Name or Full Name"\n  body: ""\n  western: ""\n  code: ""');
 const {parseFrontmatter}=await import('../src/config.mjs');assert.doesNotThrow(()=>parseFrontmatter('---\n'+option.apply+'\n---'));
 const existing='---\nfon\n  body: Arial\n---';
 assert.equal(complete(existing,'general',existing.indexOf('fon')+3).options.find(o=>o.label==='fonts').apply,'fonts:');
 const {prepareDocumentContent}=await import('../src/document-content.mjs');
 const defaults={kicker:'技术报告',colophon:'"编制：方鸿渐" | "审核：褚慎明、韩学愈、李广智" | "校对：范进、孔乙己、李梅亭"'};
 for(const templateType of ['general','paper','skill','gb'])for(const [name,body]of Object.entries(defaults)) {
  const prefix=':::'+name.slice(0,2),o=complete(prefix,templateType).options.find(o=>o.label===name);
  assert.equal(o.apply,name+'\n'+body+'\n:::');
  assert.doesNotThrow(()=>prepareDocumentContent(':::'+o.apply));
  const root=complete(':::',templateType).options.find(o=>o.label===name);assert.equal(root.apply,o.apply);
 }
});

test('heading level shifts affect selected real headings, preserve selection and clamp at Markdown limits', () => {
  const source=fs.readFileSync(new URL('../web/editor-pro.js',import.meta.url),'utf8');
  const start=source.indexOf('function shiftHeadingLevels(');
  const fn=source.slice(start,source.indexOf('\nfunction ',start+1));
  function harness(input,from=0,to=input.length){
    let value=input,edits=0;
    const sandbox={selection:{from,to},analyzeAndCache:analyzeMarkdown,Lexer,protectedRanges,
      coreHelpers:()=>({offsetToLine:(text,pos)=>text.slice(0,pos).split('\n').length,lineToOffset:(text,line)=>text.split('\n').slice(0,line-1).reduce((n,s)=>n+s.length+1,0)}),
      getApi:()=>({getValue:()=>value,replaceRanges(changes){for(const change of changes.slice().reverse())value=value.slice(0,change.from)+change.insert+value.slice(change.to);edits++;}}),
      selectRange(from,to){sandbox.selection={from,to};},
    };
    const context=vm.createContext(sandbox);vm.runInContext(fn,context);
    return {shift(delta){sandbox.delta=delta;vm.runInContext('shiftHeadingLevels(selection,delta)',context);},get value(){return value;},get selection(){return sandbox.selection;},get edits(){return edits;}};
  }
  const input='---\ntitle: "# metadata"\ndescription: |\n  ## YAML\n---\n# First\nplain text\n  ## Emoji 😀 {#id}\n```md\n## code\n```\n~~~\n### code\n~~~\n    # indented code\n\\# escaped\n###### Last\n### Closed ###';
  const env=harness(input);env.shift(1);
  const expected=input.replace('# First','## First').replace('  ## Emoji','  ### Emoji').replace('### Closed ###','#### Closed ###');
  assert.equal(env.value,expected);assert.deepEqual(env.selection,{from:0,to:expected.length});assert.equal(env.edits,1);
  const levels=harness('# A\n## B\n### C\n#### D\n##### E\n###### F');
  for(let i=0;i<8;i++)levels.shift(1);
  assert.deepEqual(analyzeMarkdown(levels.value).headings.map(h=>h.level),[6,6,6,6,6,6]);
  for(let i=0;i<8;i++)levels.shift(-1);
  assert.deepEqual(analyzeMarkdown(levels.value).headings.map(h=>h.level),[1,1,1,1,1,1]);
  const boundary=harness('# A');boundary.shift(-1);assert.equal(boundary.value,'# A');assert.equal(boundary.edits,0);
  const endAtNextLine=harness('# A\n## B\n### C',0,4);endAtNextLine.shift(1);
  assert.equal(endAtNextLine.value,'## A\n## B\n### C');assert.deepEqual(endAtNextLine.selection,{from:0,to:5});
  const cursor=harness('# A\n## B',6,6);cursor.shift(1);
  assert.equal(cursor.value,'## A\n### B');assert.deepEqual(cursor.selection,{from:8,to:8});assert.equal(cursor.edits,1);
  const selected=harness('# A\n## B\n### C',5,7);selected.shift(1);
  assert.equal(selected.value,'# A\n### B\n### C');assert.equal(selected.edits,1);
  const setext=harness('一级\n===\n\n二级\n---\n\n```md\n伪标题\n---\n```\n\n$$\n公式\n---\n$$');
  setext.shift(1);
  assert.equal(setext.value,'一级\n---\n\n### 二级\n\n```md\n伪标题\n---\n```\n\n$$\n公式\n---\n$$');
  const selectedSetext=harness('一级\n===\n\n二级\n---',4,6);selectedSetext.shift(1);
  assert.equal(selectedSetext.value,'一级\n---\n\n二级\n---');
  const plain=harness('ordinary text');plain.shift(1);assert.equal(plain.edits,0);
});

test('JJF keeps GB block and section assist while accepting its directory and appendix titles', () => {
  const text = [
    '## 目录 {role=toc}', '## 引言 {role=introduction}',
    '## 范围 {#sec:scope}', ':::gb-term id=voltage', '电压', 'voltage', ':::', '## 校准记录 {role=appendix}'
  ].join('\n');
  const analysis = analyzeMarkdown(text, { templateType: 'jjf' });
  assert.ok(analysis.targets.some(target => target.id === 'sec:scope' && target.kind === 'section'));
  assert.ok(analysis.targets.some(target => target.id === 'voltage' && target.kind === 'term'));
  assert.ok(!analysis.diagnostics.some(item => ['gb-section-title', 'gb-appendix-subtitle'].includes(item.code)));
  const prefix = ':::gb-';
  const completion = provideCompletions({ text: prefix, pos: prefix.length, templateType: 'jjf' }, analysis);
  assert.ok(completion.options.some(option => option.label === 'gb-equation'));
  assert.ok(completion.options.some(option => option.label === 'gb-form'));
  const gb = provideCompletions({ text: prefix, pos: prefix.length, templateType: 'gb' }, analysis);
  assert.ok(!gb.options.some(option => option.label === 'gb-form'));
});
