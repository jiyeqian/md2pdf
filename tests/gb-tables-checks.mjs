import test from 'node:test';
import assert from 'node:assert/strict';
import { Marked } from '../vendor/marked.esm.js';
import { prepareGbContent, transformGbContent } from '../src/gb-content.mjs';

const marked = new Marked({ gfm: true });
const parse = source => { const block = prepareGbContent(source); return block.restore(marked.parse(block.body), marked); };
const table = text => `:::gb-table\n${text}\n:::`;

test('复杂表格支持合并单元格、列宽、转义竖线和行内 Markdown', () => {
  const html = parse(table('widths: 20 35 35\nhead:\n| {rowspan=2} 项目 | {colspan=2} **指标** |\n| 甲 | 乙 |\nbody:\n| {rowspan=2} A\\|B | 1 | 2 |\n| 3 | 4 |\n| C | 5 | 6 |'));
  assert.match(html, /<colgroup><col style="width:22\.222/);
  assert.match(html, /<th rowspan="2">项目<\/th><th colspan="2"><strong>指标<\/strong>/);
  assert.match(html, /<td rowspan="2">A\|B<\/td>/);
  assert.equal((html.match(/<tbody>/g) || []).length, 2);
  assert.match(transformGbContent(html + '\n<div class="gb-table-note"><p>注</p></div>', ''), /<tfoot><tr class="gb-table-notes"><td colspan="3">/);
});

test('拒绝错误尺寸、缺格、重叠、跨行组、无效结构及未闭合块', () => {
  const invalid = [
    'head:\n| A | B |\nbody:\n| 1 |',
    'widths: 1 1\nhead:\n| A | B |\nbody:\n| {colspan=3} x |',
    'head:\n| {rowspan=2} A | B |\nbody:\n| 1 | 2 |',
    'head:\n| A | B | C |\nbody:\n| x | {rowspan=2} y | z |\n| {colspan=2} q |',
    'widths: 1 0\nhead:\n| A | B |\nbody:\n| 1 | 2 |',
    'head:\n| A |\nbody:\n| {rowspan=0} B |',
    'head:\n| A |\nbody:\n| {colspan=1 onclick=x} B |',
    'head:\n| A |\nbody:',
  ];
  for (const value of invalid) assert.throws(() => parse(table(value)), error => error.status === 400);
  assert.throws(() => parse(':::gb-table\nhead:\n| A |'), error => error.status === 400);
});

test('复杂表按物理行顺序应用最小行高，auto 保留自动排版', () => {
  const contents = 'head:\n| 序号 | 项目 |\nbody:\n| {rowspan=2} 1 | 甲 |\n| 乙 |';
  const html = parse(table('heights: auto 24 52.4\n' + contents));
  assert.match(html, /<thead><tr><th>序号/);
  assert.match(html, /<tr class="gb-table-row-height" style="height:24pt"><td rowspan="2">1/);
  assert.match(html, /<tr class="gb-table-row-height" style="height:52.4pt"><td>乙/);
  for (const heights of ['', 'auto 24', '24 auto auto 24', '0 24 24', 'auto 10px 20']) {
    assert.throws(() => parse(table('heights: ' + heights + '\n' + contents)), /行高|总行数/);
  }
});

test('限制链接协议和 HTML，围栏内语法保持原样', () => {
  const html = parse(table('head:\n| 标题 |\nbody:\n| <script>x</script> |'));
  assert.doesNotMatch(html, /<script>/);
  assert.match(html, /&lt;script&gt;/);
  const source = '```text\n:::gb-table\nhead:\n| A |\n:::\n```';
  assert.equal(parse(source), marked.parse(source));
});

test('复杂表仅允许表头内无属性的手动换行，代码和其他 HTML 保持字面内容', async () => {
  const { render } = await import('../src/render.mjs');
  const source = '# 标题\n\n' + table('head:\n| 甲<br>乙<BR />丙<br/>丁 `<br>` <b>文字</b> <br id="x"> <code><br></code> |\nbody:\n| 戊<br>己 |');
  for (const context of [{}, { webSafe: true }]) {
    const { html } = await render(source, { type: 'gb' }, context);
    const heading = /<thead>([\s\S]*?)<\/thead>/.exec(html)[1];
    assert.match(heading, /甲<br\s*\/?>乙<br\s*\/?>丙<br\s*\/?>丁/);
    assert.match(heading, /<code>&lt;br&gt;<\/code> &lt;b&gt;文字&lt;\/b&gt;/);
    assert.match(heading, /&lt;br id=&quot;x&quot;&gt; &lt;code&gt;&lt;br&gt;&lt;\/code&gt;/);
    assert.match(html, /<td>戊&lt;br&gt;己<\/td>/);
  }
});

test('核心渲染在 CLI 和 webSafe 模式保留复杂表格及数学，其他模板不解释块', async () => {
  const { render } = await import('../src/render.mjs');
  const source = '# 标题\n\n表：测试\n\n' + table('head:\n| A | B |\nbody:\n| **内容** | $x+1$ |');
  const cli = await render(source, { type: 'gb' });
  const web = await render(source, { type: 'gb' }, { webSafe: true });
  for (const result of [cli, web]) {
    assert.match(result.html, /<table class="tbl" id="tab-1">/);
    assert.match(result.html, /<td><strong>内容<\/strong><\/td><td>\$x\+1\$<\/td>/);
  }
  const other = await render(source, { type: 'general' });
  assert.doesNotMatch(other.html, /<colgroup><col style="width:50%">/);
  assert.match(other.html, /:::gb-table/);
});


test('GB 校准注释仅在代码围栏外移除，CLI 和 webSafe 一致', async () => {
  const { render } = await import('../src/render.mjs');
  const source = '# 标题\n\n<!-- gb-check:location -->\n\n```text\n<!-- gb-check:in-code -->\n```';
  for (const context of [{}, { webSafe: true }]) {
    const result = await render(source, { type: 'gb' }, context);
    assert.doesNotMatch(result.html, /gb-check:location/);
    assert.match(result.html, /gb-check:in-code/);
  }
  const other = await render(source, { type: 'general' }, { webSafe: true });
  assert.match(other.html, /gb-check:location/);
});

test('GB 参考文献填入显式章节并排在索引前', async () => {
  const {render}=await import('../src/render.mjs');
  const md='---\ntitle: 次序\n---\n\n## 范围\n正文[^ref]。\n\n## 参考文献 {role=bibliography}\n\n## 索引 {role=index}\n\n:::gb-index G\n关键词 | 1\n:::\n\n[^ref]: 参考文件';
  const gb=await render(md,{type:'gb'});
  const main=/<main>([\s\S]*?)<\/main>/.exec(gb.html)[1];
  const references = main.indexOf('gb-references-title');
  const index = main.indexOf('gb-index-title');
  assert.ok(references >= 0 && index > references);
});

test('通用模板缺少参考文献声明时不自动追加文献表', async () => {
  const {render}=await import('../src/render.mjs');
  const normal=await render('# 次序\n\n## 范围\n\n正文[^ref]。\n\n[^ref]: 参考文件',{type:'general'});
  const body=/<main>([\s\S]*?)<\/main>/.exec(normal.html)[1];
  assert.doesNotMatch(body,/<ol class="references">/);
  assert.ok(normal.warnings.some(w=>w.includes('role=bibliography')));
});


test('单元格图片和不允许的链接在 CLI 和 webSafe 中以相同错误拒绝', async () => {
  const { render } = await import('../src/render.mjs');
  for (const value of ['![图](photo.png)', '![图](https://example.com/a.png)', '![图](data:image/png;base64,AAAA)', '[文](other.md)', '[文](javascript:alert%281%29)', '[文](javascript&#58;alert)']) {
    const source = '# 标题\n\n' + table('head:\n| 标题 |\nbody:\n| ' + value + ' |');
    const errors = [];
    for (const context of [{}, { webSafe: true }]) {
      try { await render(source, { type: 'gb' }, context); assert.fail('应拒绝 ' + value); }
      catch (error) { assert.equal(error.status, 400, value); errors.push(error.message); }
    }
    assert.equal(errors[0], errors[1], value);
  }
});

test('安全链接和代码内字面图片、链接均可跨模式渲染', async () => {
  const { render } = await import('../src/render.mjs');
  const source = '# 标题\n\n' + table('head:\n| 标题 |\nbody:\n| [网页](https://example.com) [锚点](#here) `![图片](a.png) [链接](b.md)` |');
  for (const context of [{}, { webSafe: true }]) {
    const { html } = await render(source, { type: 'gb' }, context);
    assert.match(html, /href="https:\/\/example\.com"/);
    assert.match(html, /href="#here"/);
    assert.match(html, /<code>!\[图片\]\(a\.png\) \[链接\]\(b\.md\)<\/code>/);
  }
});

test('JJF supports 13 physical columns and nested appendix table numbers', async () => {
  const { render } = await import('../src/render.mjs');
  const cell = '| ' + Array.from({ length: 13 }, (_, i) => i + 1).join(' | ') + ' |';
  const dense = table('head:\n| {colspan=13} 测量值 |\nbody:\n' + cell);
  const source = '# 校准\n\n## 表格示例 {role=appendix}\n\n表 A.2：结果\n\n表：结果第一表 {#tab:dense} {number=A.2.1}\n\n' + dense
    + '\n\n表：结果后续表\n\n| 标题 |\n| --- |\n| 数据 |\n\n引用 \\ref{tab:dense}。';
  const { html } = await render(source, { type: 'jjf' }, { webSafe: true });
  assert.match(html, /jjf-table-group-title">表 A\.2　结果/);
  assert.match(html, /<caption>表 A\.2\.1　结果第一表<\/caption>/);
  assert.match(html, /<caption>表 A\.3　结果后续表<\/caption>/);
  assert.match(html, /class="ref">A\.2\.1<\/a>/);
  await assert.rejects(render(source, { type: 'gb' }), /尺寸超出范围|列数/);
  await assert.rejects(render(source.replace('number=A.2.1', 'number=B.2.1'), { type: 'jjf' }), /子表编号须属于当前附录/);
});

test('JJF uses physical columns for alignment and supports explicit cell lines', () => {
  const marked = new Marked({ gfm: true });
  const source = ':::gb-table\naligns: left center right\nhead:\n| 甲 | 乙 | 丙 |\nbody:\n| {rowspan=2} A | B | A<br>B |\n| {align=right valign=middle lines=true} 甲\\n乙 | 1 |\n:::';
  const block = prepareGbContent(source);
  const html = block.restore(marked.parse(block.body), marked, true);
  assert.match(html, /<thead><tr><th>甲<\/th>/);
  assert.match(html, /rowspan="2" style="text-align:left">A<\/td><td style="text-align:center">B/);
  assert.match(html, /style="text-align:right;vertical-align:middle">甲<br>乙<\/td>/);
  assert.match(html, /style="text-align:right">A&lt;br&gt;B/);
  const bad = prepareGbContent(source.replace('left center right', 'left center'));
  assert.throws(() => bad.restore(marked.parse(bad.body), marked, true), /物理列数/);
});
