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
    assert.fail(label);
  };
  const navigation = await chrome.send('Page.navigate', { url });
  assert.equal(navigation.errorText, undefined);
  await waitFor('Boolean(window.mdEditor && document.querySelector("#examples-link-top"))', 'editor ready');
  await evaluate('document.querySelector("#examples-link-top").click()');
  const card = `document.querySelector('.example-card[data-id="jjf"]')`;
  await waitFor(`Boolean(${card})`, 'JJF card is available in the template library');
  await evaluate(`${card}.scrollIntoView()`);
  await waitFor(`Boolean(${card}?.querySelector('.template-card-snapshot')?.naturalWidth)`, 'JJF card and cover image loaded');
  await evaluate(`window.mdConfirmTemplate=async()=>true;${card}.querySelector('[data-create-template]').click()`);
  await waitFor(`window.mdEffectiveTemplateType === 'jjf' && !document.querySelector('[data-view=editor]').hidden && window.mdEditor.getValue().includes('JJF')`, 'JJF document opened in editor');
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
  assert.doesNotMatch(tocText, /预热与接线/, 'deeper subclauses are omitted from the contents');
  for (const [i, page] of pages.slice(1).entries()) assert.match(page.split('\n')[0], /JJF\s*9527—2026/, `running header on sheet ${i + 2}`);
  const appendices = pages.slice(bodyPage).join('\n');
  assert.match(appendices, /附\s*录\s*A/);
  assert.match(appendices, /附\s*录\s*B/);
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
  const labels = await evaluate(`Array.from(document.querySelectorAll('.pagedjs_pages [data-labels] > [data-mml-node="mtd"]'),
    node => Array.from(node.querySelectorAll('[data-c]'), glyph => String.fromCodePoint(parseInt(glyph.dataset.c, 16))).join(''))`);
  assert.deepEqual(labels, ['1', 'B.1'], 'chapter-independent body and appendix equation numbering');
  await writeFile(staticFile, staticPdf);
  const legacy = '---\n标准号: JJF ××××—××××\n中文名称: 编号框测量示例\n全部代替标准: JJF ××××—××××（演示旧版）\n---\n\n## 范围\n\n说明。';
  const legacyPrint = await staticRuntime.renderDocument({ ...request, md: legacy }, false);
  const legacyCore = await render(legacy, request.opts, { webSafe: true });
  await chrome.printHtml(legacyPrint.html, { ...legacyCore.printOptions, webSafe: true });
  const legacyFrame = await measureFrame();
  assert.equal(legacyFrame.replacementNumber, 'JJF ××××—××××');
  assert.ok(legacyFrame.height > frame.height && legacyFrame.bottomInset >= 4, JSON.stringify(legacyFrame));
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
    browserTemplateEntry: ['server', 'static'], strictFonts, logo, frame, legacyFrame, typography,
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
