import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { Chrome, findChrome } from '../src/chrome.mjs';
import { render } from '../src/render.mjs';
import { createApp } from '../src/server.mjs';
import { buildStatic } from '../src/static-build.mjs';
import { startStaticServer } from '../src/static-server.mjs';

const run = promisify(execFile);
const input = 'web/examples/jjf.md';
const args = process.argv.slice(2);
const strictFonts = args.includes('--strict-fonts');
const output = path.resolve(args.find(arg => !arg.startsWith('--')) || 'output/pdf/jjf');
await mkdir(output, { recursive: true });
const temp = await mkdtemp(path.join(os.tmpdir(), 'md2pdf-jjf-pdf-'));
const app = createApp({ publicHost: '', lanHost: '' });
const chrome = new Chrome(findChrome(), temp);
const md = await readFile(input, 'utf8');
const nativeFetch = globalThis.fetch;
const request = { md, opts: { type: 'jjf' }, allowFontFallback: !strictFonts };
let staticServer;

async function evaluate(expression) {
  const result = await chrome.send('Runtime.evaluate', { expression, returnByValue: true });
  assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
  return result.result.value;
}

async function checkTemplateEntry(url) {
  const waitFor = async (condition, label) => {
    for (let i = 0; i < 240; i++) {
      if (await evaluate(condition)) return;
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    const state = await evaluate(`JSON.stringify({
      ready: window.__MD2PDF_PREVIEW_READY__,
      status: document.querySelector('.preview-footer')?.textContent,
      iframe: document.querySelector('#preview')?.srcdoc?.length,
      visibility: document.querySelector('#preview')?.getBoundingClientRect().toJSON()
    })`);
    assert.fail(label + ' ' + state);
  };
  const navigation = await chrome.send('Page.navigate', { url });
  assert.equal(navigation.errorText, undefined);
  await waitFor('Boolean(window.mdEditor && document.querySelector("#examples-link-top"))', 'editor ready');
  await evaluate('document.querySelector("#create-markdown").click()');
  await waitFor('Boolean(document.querySelector("#md-create-menu [data-template-id=gb]"))', 'create menu loaded');
  assert.equal(await evaluate('Boolean(document.querySelector("#md-create-menu [data-template-id=jjf]"))'), false);
  await evaluate('document.querySelector("#browse-examples").click()');
  const card = `document.querySelector('.example-card[data-id="jjf"]')`;
  await waitFor(`Boolean(${card})`, 'JJF card is available in the template library');
  assert.equal(await evaluate(`${card}.querySelector('.type-badge').textContent`), '国家规范');
  assert.equal(await evaluate(`${card}.previousElementSibling?.dataset.id`), 'gb');
  assert.equal(await evaluate(`${card}.querySelector('input[role="switch"]').checked`), false);
  await evaluate(`${card}.scrollIntoView()`);
  await waitFor(`Boolean(${card}?.querySelector('.template-card-snapshot')?.naturalWidth)`, 'JJF card and cover image loaded');
  await evaluate(`window.mdConfirmTemplate=async()=>true;${card}.querySelector('[data-create-template]').click()`);
  await waitFor(`window.mdEffectiveTemplateType === 'jjf' && !document.querySelector('[data-view=editor]').hidden && window.mdEditor.getValue().includes('JJF')`, 'JJF document opened in editor');
  await evaluate('document.querySelector("#preview").scrollIntoView({ block: "center" })');
  await waitFor(`window.__MD2PDF_PREVIEW_READY__ && /jjf-cover/.test(document.querySelector('#preview').srcdoc)`, 'JJF preview laid out');
}

async function pdfPages(file) {
  const { stdout: info } = await run('pdfinfo', [file]);
  assert.match(info, /Page size:\s+59[45](?:\.\d+)? x 84[12](?:\.\d+)? pts/);
  const { stdout: words } = await run('pdftotext', ['-layout', file, '-']);
  return words.split('\f').slice(0, -1).map(page => page.trim());
}

async function rasterDigests(file, id) {
  const folder = path.join(temp, id);
  await mkdir(folder);
  await run('pdftoppm', ['-r', '72', file, path.join(folder, 'page')]);
  const pages = (await readdir(folder)).filter(file => file.endsWith('.ppm')).sort();
  return Promise.all(pages.map(async (page) =>
    createHash('sha256').update(await readFile(path.join(folder, page))).digest('hex')));
}

function checkLayout(pages) {
  assert.ok(pages.length >= 8);
  assert.match(pages[0], /中华人民共和国国家计量技术规范/);
  assert.match(pages[0], /2026-06-11\s*发布/);
  assert.match(pages[0], /2026-12-11\s*实施/);
  assert.match(pages[0], /国\s*家\s*质\s*量\s*监\s*督\s*检\s*验\s*检\s*疫\s*总\s*局\s*发\s*布/);
  assert.match(pages[1], /归\s*口\s*单\s*位/);
  assert.match(pages[1], /代替[ \t]*JJF 9527—2021/, 'replacement is printed on one line in the title frame');
  assert.match(pages[2], /主要起草人/);
  assert.match(pages[2], /岑予衡[^\n]*\n\s*濮\s*宁/, 'each drafter has a separate line');
  const tocPage = pages.findIndex(page => /目\s*录/.test(page) && /复校时间间隔/.test(page));
  assert.ok(tocPage >= 3, 'table of contents follows the unnumbered title sheets');
  const bodyPage = pages.findIndex((page, i) => i > tocPage && /1\s+范围/.test(page) && /本示例适用于/.test(page));
  assert.ok(bodyPage > tocPage);
  assert.match(pages[tocPage], /[ⅠI]\s*$/u, 'first contents page is numbered I');
  assert.match(pages[bodyPage], /\n\s*1\s*$/, 'body folios restart at 1');
  const tocText = pages.slice(tocPage, bodyPage).join('\n');
  assert.match(tocText, /环境条件/);
  assert.match(tocText, /7\.2\.1\s+预热与接线/, 'the third TOC level includes Markdown H4');
  assert.match(tocText, /7\.2\.3\s+重复测量/);
  const procedures = pages.slice(bodyPage).join('\n');
  assert.match(procedures, /注1：.*环境记录/);
  assert.match(procedures, /注2：.*数据来源/);
  assert.match(procedures, /单位为伏特/);
  const repeatPage = pages.find(page => /重复测量记录示例/.test(page));
  assert.match(repeatPage, /现场记录[\s\S]*现场记录[\s\S]*现场记录[\s\S]*数据仅用于演示记录/);
  assert.doesNotMatch(procedures, /重复测量记录示例\s*（续）/);
  assert.match(procedures, /最大\s+最小/, 'Chinese subscripts are printed in the aligned equation');
  for (const [i, page] of pages.slice(1).entries()) assert.match(page.split('\n')[0], /JJF\s*9527—2026/, `running header on sheet ${i + 2}`);
  const appendices = pages.slice(bodyPage).join('\n');
  assert.match(procedures, /3\.1\s+示值误差\s+indication error/);
  assert.match(procedures, /3\.2\s+参考值\s+reference value/);
  assert.match(procedures, /3\.3\s+测量重复性\s+measurement repeatability/);
  assert.match(procedures, /来源：本示例第\s*7\s*章的结果计算/);
  assert.doesNotMatch(tocText, /3\.[1-3]\s+(?:示值误差|参考值|测量重复性)/);
  assert.match(appendices, /附\s*录\s*A/);
  for (const letter of ['B', 'C', 'D', 'E', 'F', 'G']) assert.match(appendices, new RegExp('附\\s*录\\s*' + letter));
  assert.match(appendices, /E\.2\.2\s+十二次示值稳定性记录/);
  assert.match(appendices, /实施过程记录/);
  const formPage = pages.findIndex(page => page.includes('数字电压指示器校准报告') && page.includes('报告专用章'));
  assert.ok(formPage > bodyPage);
  assert.match(pages[formPage + 1], /本报告所依据的技术文件/);
  assert.match(pages[formPage + 2], /常规核查[\s\S]*零点复测/);
  assert.equal(appendices.match(/①/g)?.length, 4, 'two pages each pair footnote ① with its reference');
  assert.equal(appendices.match(/②/g)?.length, 2, 'a repeated note gets a matching number on the later page');
  assert.equal(appendices.match(/环境记录应包含条件测得的时刻/g)?.length, 2);
  const recordPages = pages.filter(page => /\bR\d{3}\b/.test(page));
  assert.ok(recordPages.length >= 2, 'long appendix table spans pages');
  assert.ok(recordPages.every(page => /参考值\s*\/\s*V/.test(page)), 'each table fragment repeats the header');
  assert.equal(appendices.match(/\bR\d{3}\b/g)?.length, 64, 'all records appear exactly once');
  assert.match(recordPages.slice(1).join('\n'), /续/, 'continuation pages are marked');
  return { pageCount: pages.length, tocPage: tocPage + 1, bodyPage: bodyPage + 1, continuationPages: recordPages.length - 1 };
}

try {
  const build = await buildStatic();
  globalThis.fetch = async (input, init) => String(input).startsWith('file:')
    ? new Response(await readFile(new URL(input)))
    : nativeFetch(input, init);
  const staticRuntime = await import(pathToFileURL(path.join(build.directory, 'runtime.mjs')).href);
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  const serverUrl = `http://127.0.0.1:${app.server.address().port}`;
  const post = (route, body) => nativeFetch(`${serverUrl}${route}`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body)
  });
  const cliFile = path.join(output, 'cli.pdf');
  const fallback = strictFonts ? [] : ['--allow-font-fallback'];
  await run(process.execPath, ['src/md2pdf.mjs', input, '--type', 'jjf', ...fallback, '-o', cliFile]);
  const serverFile = path.join(output, 'server.pdf');
  const serverPdf = await post('/api/pdf', request);
  assert.equal(serverPdf.status, 200, serverPdf.status === 200 ? '' : await serverPdf.text());
  await writeFile(serverFile, Buffer.from(await serverPdf.arrayBuffer()));
  const preview = await (await post('/api/render', request)).json();
  const staticPreview = await staticRuntime.renderDocument(request, true);
  const staticPrint = await staticRuntime.renderDocument(request, false);
  for (const { html } of [preview, staticPreview, staticPrint]) {
    assert.match(html, /jjf-cover/);
    assert.match(html, /校准连接示意图/);
  }
  await chrome.start();
  const core = await render(md, { type: 'jjf', pagedHtml: true }, { webSafe: true });
  const staticFile = path.join(output, 'static.pdf');
  const staticPdf = await chrome.printHtml(staticPrint.html, {
    ...core.printOptions, requireFonts: strictFonts, requireGbFonts: false, webSafe: true, waitPaged: true
  });
  const logo = await evaluate(`(() => {
    const img = document.querySelector('.pagedjs_pages .jjf-logo');
    if (!img?.complete || !img.naturalWidth) return null;
    const r = img.getBoundingClientRect();
    return { width: r.width * 72 / 96, height: r.height * 72 / 96 };
  })()`);
  assert.ok(logo && Math.abs(logo.width - 148.1) < .1 && Math.abs(logo.height - 58.35) < .1, JSON.stringify(logo));
  const measureFrame = () => evaluate(`(() => {
    const svg = document.querySelector('.pagedjs_pages .jjf-title-frame');
    const r = svg.getBoundingClientRect();
    const replacement = svg.parentElement.querySelector('.jjf-title-code-text p');
    const range = document.createRange();
    range.selectNodeContents(replacement);
    const ink = range.getBoundingClientRect();
    return {
      motifs: svg.children.length, width: r.width * 72 / 96, height: r.height * 72 / 96,
      horizontalInset: Math.min(ink.left - r.left, r.right - ink.right) * 72 / 96,
      bottomInset: (r.bottom - ink.bottom) * 72 / 96,
      replacementNumber: replacement.querySelector('.jjf-replaced-number')?.textContent,
      replacementLines: replacement.getBoundingClientRect().height / parseFloat(getComputedStyle(replacement).lineHeight)
    };
  })()`);
  const frame = await measureFrame();
  assert.equal(frame.motifs, 40, '13 ornaments per long side, five per short side and four corners');
  assert.ok(Math.abs(frame.width - 138.93) < .1 && Math.abs(frame.height - 62.56) < .1, JSON.stringify(frame));
  assert.ok(frame.horizontalInset >= 5 && Math.abs(frame.replacementLines - 1) < .02, JSON.stringify(frame));
  assert.equal(frame.replacementNumber, 'JJF 9527—2021');
  const typography = await evaluate(`(() => {
    const root = document.querySelector('.pagedjs_pages');
    const boxes = [...root.querySelectorAll('.toc li')].map(row => row.getBoundingClientRect());
    const numbers = root.querySelectorAll('.toc .jjf-toc-number');
    const offsets = [...numbers].map(number => number.getBoundingClientRect().left);
    const figure = root.querySelector('figure.fig > figcaption');
    const chapter = root.querySelector('.gb-first-heading');
    const clause = root.querySelector('main h3[data-gb-number]');
    const subclause = root.querySelector('main h4[data-gb-number]');
    const titleSheet = root.querySelector('.jjf-title-sheet');
    const lengths = selector => [...root.querySelectorAll(selector)].map(el => el.textContent.trim().length);
    const font = element => getComputedStyle(element).fontFamily;
    const pt = px => px * .75;
    const firstAuthorRows = [...root.querySelector('.jjf-author-names').children].map(el => el.getBoundingClientRect().top);
    const thirdLevel = root.querySelector('.toc li.toc-level-2 .jjf-toc-number');
    const repeat = root.querySelector('table[data-gb-stable-key="tab:repeat"]:has(> thead tr):has(> tbody td)');
    const appendix = root.querySelector('h2.appendix');
    const page = appendix.closest('.pagedjs_page');
    const note = root.querySelector('.gb-table-group > .gb-table-note[data-gb-note-position="bottom"]');
    const term = root.querySelector('#gb-term-indication-error');
    const number = term.querySelector('.gb-term-number').getBoundingClientRect();
    const name = term.querySelector('.gb-term-name').getBoundingClientRect();
    const definition = term.querySelector('.gb-term-definition > p');
    const fontMatrix = Object.fromEntries([
      ['coverBanner', '.jjf-cover-banner'], ['coverTitle', '.jjf-cover-title'],
      ['coverEnglish', '.jjf-cover-en'], ['coverCode', '.jjf-cover-code'],
      ['coverDates', '.jjf-cover-dates time'], ['publisher', '.jjf-cover-publisher'],
      ['publishLabel', '.jjf-cover-publisher small'], ['title', '.jjf-title-name'],
      ['titleEnglish', '.jjf-title-en'], ['titleCode', '.jjf-title-code-text > div'],
      ['replacedCode', '.jjf-replaced-number'], ['replacementLabel', '.jjf-replaced-label'],
      ['titleLabel', '.jjf-title-meta dt'], ['titleValue', '.jjf-title-meta dd'],
      ['draftLabel', '.jjf-author-label'], ['draftValue', '.jjf-author-name'],
      ['tocTitle', '.toc-title'], ['tocRow', '.toc li'], ['intro', 'main h2.front'],
      ['bodyTitle', '.gb-body-title'], ['header', '.jjf-fixed-header'],
      ['headerPrefix', '.jjf-fixed-header-prefix'],
      ['clause', 'main > section p'], ['chapter', '.gb-first-heading'],
      ['termEnglish', '.jjf-term-heading .gb-term-name'], ['subclause', 'main h3[data-gb-number]'],
      ['figureCaption', 'figure.fig > figcaption'], ['figureNote', '.gb-figure-note'],
      ['figureText', 'figure.fig .mermaid .nodeLabel'],
      ['tableCell', 'main td'], ['tableCaption', 'table caption'], ['note', 'main .gb-note:not(.gb-figure-note, .gb-unlabelled)'],
      ['footnote', '.pagedjs_footnote_area .gb-footnote'], ['appendix', 'h2.appendix']
    ].map(([key,selector]) => {
      const element = root.querySelector(selector);
      const style = getComputedStyle(element);
      return [key, [style.fontFamily, pt(parseFloat(style.fontSize)), style.fontWeight]];
    }));
    const header = root.querySelector('.jjf-fixed-header');
    const headerParts = [header.firstElementChild.textContent, header.lastChild.textContent];
    const titleLines = Object.fromEntries([
      ['cover', '.jjf-cover-en'], ['title', '.jjf-title-en']
    ].map(([key,selector]) => [key, [...root.querySelector(selector).childNodes].filter(node => node.nodeType === 3).map(node => {
      const range = document.createRange();
      range.selectNode(node);
      return { text: node.textContent, rows: range.getClientRects().length };
    })]));
    const coverGlyphs = ['.jjf-cover-banner', '.jjf-cover-publisher-vector'].map(selector =>
      root.querySelectorAll(selector + ' svg path[stroke-width=".05"][stroke-linejoin=round]').length
    );
    const diagramLabels = [...root.querySelectorAll('figure.fig .mermaid .nodeLabel')].filter(label => label.textContent.trim()).map(label => {
      const lineHeight = pt(parseFloat(getComputedStyle(label).lineHeight));
      const range = document.createRange();
      range.selectNodeContents(label);
      const text = range.getBoundingClientRect();
      const frame = label.closest('foreignObject')?.getBoundingClientRect();
      return { lineHeight, top: frame ? pt(text.top - frame.top) : null };
    });
    const tableFrames = [...root.querySelectorAll('svg[data-gb-table-rules]')].map(svg =>
      [...svg.querySelectorAll('path')].filter(path => parseFloat(path.getAttribute('stroke-width')) > .7).length
    );
    return {
      rowSteps: boxes.slice(1).map((r, i) => (r.top - boxes[i].top) * 72 / 96),
      numberAlignment: Math.max(...offsets) - Math.min(...offsets),
      chapter: font(chapter), clause: font(clause), subclause: font(subclause), caption: font(figure),
      drafterLengths: lengths('.jjf-author-name'),
      organizationLengths: lengths('.jjf-title-meta dd > div'),
      explanationMatches: titleSheet.querySelector('.jjf-title-explanation').textContent.includes(
        titleSheet.querySelector('.jjf-title-meta dd > div').textContent
      ),
      clauseWeight: getComputedStyle(clause).fontWeight,
      thirdLevelWidth: pt(thirdLevel.getBoundingClientRect().width),
      authorStep: pt(firstAuthorRows[1] - firstAuthorRows[0]),
      bodyLineHeight: pt(parseFloat(getComputedStyle(root.querySelector('main p')).lineHeight)),
      legendLineHeight: pt(parseFloat(getComputedStyle(root.querySelector('.gb-equation-legend td')).lineHeight)),
      repeatHeaderDepth: repeat.tHead.rows.length,
      repeatHeaderBreak: repeat.tHead.querySelector('th[rowspan="2"] > br')?.parentElement.textContent.trim(),
      denseTableAlignment: getComputedStyle(root.querySelector('table[data-gb-stable-key="tab:stability"] tbody td')).textAlign,
      fontMatrix, headerParts, titleLines, coverGlyphs, diagramLabels,
      reportHasSixParagraphs: root.querySelector('.jjf-form-report').querySelectorAll(':scope > p').length === 6,
      repeatHeights: [...repeat.tBodies].flatMap(group => [...group.rows]).map(row => pt(row.getBoundingClientRect().height)),
      appendixTitleStep: pt(appendix.querySelector('.gb-appendix-title').getBoundingClientRect().top -
        appendix.querySelector('.gb-appendix-number').getBoundingClientRect().top),
      bodyPageBottom: pt(page.querySelector('.pagedjs_area').getBoundingClientRect().bottom - page.getBoundingClientRect().top),
      tableNoteFont: font(note),
      tableNoteDisplay: getComputedStyle(note.querySelector('p')).display,
      tableNoteLineHeight: pt(parseFloat(getComputedStyle(note).lineHeight)),
      repeatResultRows: repeat.tBodies[0].rows[0].lastElementChild.rowSpan,
      termHeadingDifference: pt(Math.abs(number.top - name.top)),
      termDefinitionStep: pt(definition.getBoundingClientRect().top - name.top),
      termNameFont: font(term.querySelector('.gb-term-name')),
      tableFrames,
      belowFigure: figure.previousElementSibling.getBoundingClientRect().bottom <= figure.getBoundingClientRect().top
    };
  })()`);
  assert.ok(typography.rowSteps.length > 0 && typography.rowSteps.every(value => Math.abs(value - 18.05) < .05), JSON.stringify(typography));
  assert.ok(typography.numberAlignment < 1, 'TOC chapter and clause numbers start at the same position');
  assert.match(typography.chapter, /GB Hei/);
  assert.match(typography.clause, /GB Song/);
  assert.match(typography.subclause, /GB Song/);
  assert.deepEqual(typography.drafterLengths, [3, 2, 3, 3, 3, 2, 3]);
  assert.deepEqual(typography.organizationLengths, [13, 9, 12, 17, 9, 13]);
  assert.ok(typography.explanationMatches);
  assert.equal(typography.clauseWeight, '400');
  assert.match(typography.caption, /GB Song/);
  assert.ok(typography.belowFigure, 'caption follows the figure');
  assert.ok(Math.abs(typography.thirdLevelWidth - 42.5) < .05);
  assert.ok(Math.abs(typography.authorStep - 26.974) < .05);
  assert.ok(Math.abs(typography.bodyLineHeight - 18.05) < .05);
  assert.ok(Math.abs(typography.legendLineHeight - 18.05) < .05);
  assert.equal(typography.repeatHeaderDepth, 3);
  assert.equal(typography.repeatHeaderBreak, '数据来源');
  assert.equal(typography.repeatResultRows, 3);
  assert.equal(typography.repeatHeights.length, 3);
  assert.equal(typography.denseTableAlignment, 'center');
  const fontGroups = [
    ['GB Cover', 26, 'coverBanner'], ['GB Cover', 18, 'publisher'],
    ['GB Hei', 26, 'coverTitle'], ['GB Hei', 22, 'title tocTitle intro'],
    ['GB Hei', 16, 'bodyTitle'], ['JJF Latin Bold', 14, 'coverCode coverEnglish titleEnglish titleCode replacedCode'],
    ['JJF Latin Bold', 10.5, 'headerPrefix'],
    ['GB Hei', 14, 'coverDates publishLabel titleLabel draftLabel appendix'],
    ['GB Hei', 12, 'chapter'], ['GB Hei', 10.5, 'header tableCaption'],
    ['GB Song', 14, 'titleValue draftValue replacementLabel'], ['GB Song', 12, 'tocRow clause'],
    ['GB Song', 10.5, 'figureCaption tableCell'], ['GB Song', 9, 'figureNote figureText'],
    ['JJF Fang', 10.5, 'note'], ['JJF Fang', 9, 'footnote']
  ];
  for (const [family, size, keys] of fontGroups) {
    for (const key of keys.split(' ')) {
      const [actualFamily, actualSize, actualWeight] = typography.fontMatrix[key];
      if (family === 'JJF Latin Bold') assert.equal(actualWeight, '700', key);
      assert.ok(actualFamily.includes(family), key + ': ' + actualFamily);
      assert.ok(Math.abs(actualSize - size) < .02, key + ': ' + actualSize);
    }
  }
  for (const key of ['clause', 'subclause', 'termEnglish', 'figureCaption', 'tableCell', 'note', 'footnote']) {
    assert.match(typography.fontMatrix[key][0], /^"JJF Latin",/, key);
  }
  for (const key of ['chapter', 'bodyTitle', 'appendix', 'tableCaption']) {
    const [family, , weight] = typography.fontMatrix[key];
    assert.match(family, /^"JJF Latin Heading", "GB Hei"/, key);
    assert.equal(weight, '400', key + ': Chinese black type keeps its normal CSS weight');
  }
  for (const key of ['coverDates', 'header', 'tocRow', 'titleValue']) {
    assert.doesNotMatch(typography.fontMatrix[key][0], /JJF Latin/, key);
  }
  assert.deepEqual(typography.headerParts, ['JJF', ' 9527—2026']);
  assert.deepEqual(typography.coverGlyphs, [15, 12], 'cover artwork contains one path per character');
  assert.equal(typography.diagramLabels.length, 3);
  assert.ok(typography.diagramLabels.every(label => Math.abs(label.lineHeight - 12.15) < .03 && Number.isFinite(label.top) && label.top >= 0),
    '9 pt diagram labels fit within their SVG containers: ' + JSON.stringify(typography.diagramLabels));
  assert.equal(typography.titleLines.cover.length, 2);
  assert.equal(typography.titleLines.title.length, 3);
  for (const lines of Object.values(typography.titleLines)) assert.ok(lines.every(line => line.rows === 1), JSON.stringify(lines));
  assert.equal(typography.titleLines.cover.map(line => line.text).join(' '), typography.titleLines.title.map(line => line.text).join(' '));
  assert.ok(typography.reportHasSixParagraphs);
  assert.ok(typography.repeatHeights.every(height => Math.abs(height - 24) < .05));
  assert.ok(Math.abs(typography.appendixTitleStep - 37.35) < .05);
  assert.ok(Math.abs(typography.bodyPageBottom - 779.5) < .15);
  assert.match(typography.tableNoteFont, /JJF Fang/);
  assert.equal(typography.tableNoteDisplay, 'block');
  assert.ok(Math.abs(typography.tableNoteLineHeight - 16.9) < .05);
  assert.ok(typography.termHeadingDifference < .05, JSON.stringify(typography));
  assert.ok(Math.abs(typography.termDefinitionStep - 18.05) < .05, JSON.stringify(typography));
  assert.match(typography.termNameFont, /GB Song/);
  assert.ok(typography.tableFrames.length > 4 && typography.tableFrames.every(count => count === 1),
    'each JJF table fragment has exactly one heavier frame');
  const labels = await evaluate(`Array.from(document.querySelectorAll('.pagedjs_pages [data-labels] > [data-mml-node="mtd"]'),
    node => Array.from(node.querySelectorAll('[data-c]'), glyph => String.fromCodePoint(parseInt(glyph.dataset.c, 16))).join(''))`);
  assert.deepEqual(labels, ['(1)', '(2)', '(B.1)', '(C.1)', '(D.1)', '(D.2)', '(D.3)', '(F.1)', '(F.2)'], 'chapter-independent body and appendix equation numbering');
  await writeFile(staticFile, staticPdf);
  const longUnit = '虚构计量技术联合实验室'.repeat(3);
  const legacy = `---
标准号: JJF ××××—××××
中文名称: 编号框测量示例
全部代替标准: JJF ××××—××××（演示旧版）
归口单位: ${longUnit}
解释单位: ${longUnit}
主要起草人: [示例甲, 示例乙]
起草人行距: 紧凑
目录行距: 21.06
toc: 2
---

## 目录 {role=toc}

## 范围

说明。

### 次级条文

说明二。Regular 12、**Bold 34**、*Italic 56*、***BoldItalic 78***。

:::gb-table
heights: auto 30
head:
| 默认 | 顶端 | 居中 | 底端 |
body:
| 示值 | {align=right valign=top} 示值 | {valign=middle} 示值 | {valign=bottom} 示值 |
:::
`;
  const legacyPrint = await staticRuntime.renderDocument({ ...request, md: legacy }, false);
  const legacyCore = await render(legacy, request.opts, { webSafe: true });
  const legacyPdf = await chrome.printHtml(legacyPrint.html, { ...legacyCore.printOptions, webSafe: true });
  if (strictFonts) {
    const fontProbe = path.join(temp, 'body-font-faces.pdf');
    await writeFile(fontProbe, legacyPdf);
    const { stdout } = await run('pdffonts', [fontProbe]);
    for (const face of ['TimesNewRomanPSMT', 'TimesNewRomanPS-BoldMT', 'TimesNewRomanPS-ItalicMT', 'TimesNewRomanPS-BoldItalicMT']) {
      assert.ok(stdout.includes('+' + face + ' '), 'PDF embeds ' + face);
    }
  }
  const legacyFrame = await measureFrame();
  assert.equal(legacyFrame.replacementNumber, 'JJF ××××—××××');
  assert.ok(legacyFrame.height > frame.height && legacyFrame.bottomInset >= 4, JSON.stringify(legacyFrame));
  const legacyLayout = await evaluate(`(() => {
    const pages = document.querySelectorAll('.pagedjs_page');
    const explanation = pages[1].querySelector('.jjf-title-explanation');
    const authorRows = pages[2].querySelector('.jjf-author-names').children;
    const tocRows = document.querySelectorAll('.pagedjs_pages .toc li');
    const difference = (a, b) => (b.getBoundingClientRect().top - a.getBoundingClientRect().top) * .75;
    return {
      explanationLines: explanation.getBoundingClientRect().height / parseFloat(getComputedStyle(explanation).lineHeight),
      explanationText: explanation.textContent,
      authorStep: difference(authorRows[0], authorRows[1]),
      tocStep: difference(tocRows[0], tocRows[1])
    };
  })()`);
  assert.ok(Math.abs(legacyLayout.explanationLines - 2) < .02, JSON.stringify(legacyLayout));
  assert.match(legacyLayout.explanationText, /负责解释$/);
  assert.ok(Math.abs(legacyLayout.authorStep - 19.96) < .05);
  assert.ok(Math.abs(legacyLayout.tocStep - 21.06) < .05);
  const cellAlignment = await evaluate(`Array.from(document.querySelectorAll('.pagedjs_pages .gb-table-row-height > td'), cell => {
    const style = getComputedStyle(cell);
    const range = document.createRange();
    range.selectNodeContents(cell);
    return {
      vertical: style.verticalAlign,
      horizontal: style.textAlign,
      paddingBias: parseFloat(style.paddingTop) - parseFloat(style.paddingBottom),
      textTop: range.getBoundingClientRect().top - cell.getBoundingClientRect().top
    };
  })`);
  assert.deepEqual(cellAlignment.map(cell => cell.vertical), ['middle', 'top', 'middle', 'bottom']);
  assert.equal(cellAlignment[1].horizontal, 'right');
  assert.ok(cellAlignment[0].paddingBias > 0);
  assert.ok(cellAlignment.slice(1).every(cell => cell.paddingBias === 0));
  assert.ok(cellAlignment[1].textTop < cellAlignment[2].textTop && cellAlignment[2].textTop < cellAlignment[3].textTop);
  // Make the grid slightly narrower before pagination, as a browser's glyph
  // rounding can do. The renderer must lay out the same rows for both media.
  const stressNumbers = `<script>addEventListener('load', () => {
    const paginate = PagedPolyfill.preview.bind(PagedPolyfill);
    PagedPolyfill.preview = (...args) => {
      for (const number of document.querySelectorAll('.gb-decimal')) {
        for (const part of ['int', 'frac', 'suffix']) {
          const key = '--gb-' + part + '-width';
          const width = parseFloat(number.style.getPropertyValue(key));
          if (width) number.style.setProperty(key, Math.max(0, width - 1.35) + 'px');
        }
      }
      return paginate(...args);
    };
  });</script>`;
  await chrome.printHtml(staticPrint.html.replace('<head>', '<head>' + stressNumbers), {
    ...core.printOptions, requireFonts: strictFonts, requireGbFonts: false, webSafe: true, waitPaged: true
  });
  const tableGeometry = `(() => {
    const pages = [...document.querySelectorAll('.pagedjs_page')];
    const range = document.createRange();
    const textRects = node => {
      range.selectNodeContents(node);
      return [...range.getClientRects()].filter(rect => rect.width > 0);
    };
    const records = [];
    let borderDrift = 0;
    let decimalDrift = 0;
    for (const page of pages) for (const table of page.querySelectorAll('table[data-gb-stable-key="tab:records"]')) {
      const rows = [...table.querySelectorAll('tbody tr')].filter(row => /^R[0-9]{3}$/.test(row.cells[0]?.textContent.trim()));
      records.push(rows.map(row => row.cells[0].textContent.trim()));
      const rect = table.getBoundingClientRect();
      const frames = [...page.querySelectorAll('svg[data-gb-table-rules]')];
      borderDrift = Math.max(borderDrift, Math.min(...frames.map(frame => {
        const bounds = frame.getBoundingClientRect();
        return Math.max(Math.abs(bounds.top - rect.top), Math.abs(bounds.bottom - rect.bottom));
      })));
      const dots = rows.map(row => row.cells[1].querySelector('.gb-decimal').children[1].getBoundingClientRect().left);
      decimalDrift = Math.max(decimalDrift, Math.max(...dots) - Math.min(...dots));
    }
    const numbers = [...document.querySelectorAll('.pagedjs_pages .gb-decimal')];
    const split = numbers.filter(number => {
      const tops = [...number.children].flatMap(part => textRects(part).map(rect => rect.top));
      return Math.max(...tops) - Math.min(...tops) > 1;
    });
    const processTables = [...document.querySelectorAll('.pagedjs_pages table[data-gb-stable-key="tab:process"]')];
    const processHeaders = processTables.flatMap(table => [...table.querySelectorAll('thead th')]);
    const processCells = processTables.flatMap(table => [...table.querySelectorAll('tbody td')]);
    const remarks = processCells.find(cell => cell.textContent.includes('有异常'));
    const processTable = processTables.find(table => table.tHead?.rows[0]?.cells.length === 4);
    const sample = document.querySelector('.pagedjs_pages table[data-gb-stable-key="tab:records"]');
    const header = getComputedStyle(sample.tHead.rows[0].cells[0]);
    return {
      pages: pages.length, records, borderDrift, decimalDrift,
      bodyAlignment: getComputedStyle(sample.tBodies[0].rows[0].cells[0]).verticalAlign,
      headerAlignment: header.verticalAlign,
      headerPaddingBias: parseFloat(header.paddingTop) - parseFloat(header.paddingBottom),
      values: numbers.map(number => number.textContent),
      split: split.map(number => number.textContent),
      processHeadersCentered: processHeaders.every(cell => getComputedStyle(cell).textAlign === 'center'),
      processCellsAligned: processCells.every(cell => {
        const style = getComputedStyle(cell);
        return style.textAlign === 'left' && style.verticalAlign === 'middle';
      }),
      processWidths: [...processTable.tHead.rows[0].cells].map(cell =>
        100 * cell.getBoundingClientRect().width / processTable.getBoundingClientRect().width),
      remarkLines: new Set(textRects(remarks).map(rect => rect.top)).size,
      remarkBreak: remarks.querySelector('br')?.nextSibling?.textContent.trim(),
      manualBreak: !!document.querySelector('.pagedjs_pages table:has(.gb-decimal) th > br')
    };
  })()`;
  const screenTables = await evaluate(tableGeometry);
  await chrome.send('Emulation.setEmulatedMedia', { media: 'print' });
  const printTables = await evaluate(tableGeometry);
  await chrome.send('Emulation.setEmulatedMedia', { media: '' });
  for (const layout of [screenTables, printTables]) {
    assert.equal(layout.bodyAlignment, 'middle');
    assert.equal(layout.headerAlignment, 'middle');
    assert.ok(layout.headerPaddingBias > 0);
    assert.deepEqual(layout.split, [], 'integer, decimal and suffix stay on one line');
    assert.ok(layout.values.length >= 192 && ['10.000', '0.0005', '-0.001'].every(value => layout.values.includes(value)));
    assert.ok(layout.decimalDrift < .1, 'decimal points in a column line up');
    assert.ok(layout.borderDrift < 1, 'the table frame follows the table height');
    assert.ok(layout.processHeadersCentered, 'process headers remain centered');
    assert.ok(layout.processCellsAligned, 'process cells are left-aligned and vertically centered');
    for (const [index, width] of [12, 24, 26, 38].entries()) {
      assert.ok(Math.abs(layout.processWidths[index] - width) < 1, 'process column width ' + (index + 1));
    }
    assert.equal(layout.remarkLines, 2, 'both checkboxes fit above the remarks label');
    assert.equal(layout.remarkBreak, '异常说明：');
    assert.ok(layout.manualBreak, 'manual line breaks in table labels are preserved');
    assert.equal(layout.records.flat().length, 64);
  }
  assert.deepEqual(printTables.records, screenTables.records);
  if (strictFonts) {
    assert.equal(screenTables.pages, 22);
    assert.equal(printTables.pages, 22);
    assert.deepEqual(screenTables.records.map(rows => rows.at(-1)), ['R023', 'R050', 'R064']);
  }

  await chrome.send('Network.setBlockedURLs', { urls: [] });
  staticServer = await startStaticServer({ directory: build.directory, port: 0 });
  await checkTemplateEntry(serverUrl);
  await checkTemplateEntry(`http://127.0.0.1:${staticServer.address().port}`);
  const pages = await Promise.all([cliFile, serverFile, staticFile].map(pdfPages));
  const reports = pages.map(checkLayout);
  assert.deepEqual(reports[1], reports[0]);
  assert.deepEqual(reports[2], reports[0]);
  const [cliInk, serverInk, staticInk] = await Promise.all(
    [cliFile, serverFile, staticFile].map((file, i) => rasterDigests(file, String(i)))
  );
  assert.equal(cliInk.length, reports[0].pageCount);
  for (const [name, ink] of [['server', serverInk], ['static', staticInk]]) {
    assert.equal(ink.length, cliInk.length, name);
    for (const [i, sha] of ink.entries()) assert.equal(sha, cliInk[i], `${name} raster page ${i + 1} matches CLI`);
  }
  const report = {
    cli: reports[0], server: reports[1], static: reports[2],
    browserTemplateEntry: ['server', 'static'], strictFonts, logo, frame, legacyFrame, legacyLayout, typography,
    rasterDpi: 72, pixelIdentical: true, rasterSha256: cliInk
  };
  await writeFile(path.join(output, 'report.json'), JSON.stringify(report, null, 2) + '\n');
  console.log(report);
} finally {
  globalThis.fetch = nativeFetch;
  await chrome.stop();
  if (staticServer) await new Promise(resolve => staticServer.close(resolve));
  await app.close();
  await rm(temp, { recursive: true, force: true });
}
