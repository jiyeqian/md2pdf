// 预览增强的结构性检查（无需浏览器）：只断言 enhancePreview 产出的 HTML/脚本文本，
// 与真实浏览器行为解耦；浏览器集成验证在 tests/browser-checks.mjs 之后单独进行。
import test from 'node:test';
import assert from 'node:assert/strict';
import { enhancePreview, previewCss, PREVIEW_MARKER } from '../src/preview.mjs';

const DOC = [
  '<!DOCTYPE html><html lang="zh-CN"><head>',
  '<meta charset="utf-8">',
  '<meta http-equiv="Content-Security-Policy" content="default-src \'none\'; script-src \'unsafe-inline\'">',
  '</head><body>',
  '<div class="toc"><div class="toc-title">目 录</div><ol><li><a href="#sec-1">甲</a></li><li><a href="#sec-2">乙</a></li></ol></div>',
  '<main>',
  '<h2 id="sec-1">甲</h2>',
  '<ol start="3"><li>三</li><li value="7">七</li><li>八</li></ol>',
  '<ol reversed><li>a</li><li>b</li></ol>',
  '<ol class="references"><li id="fn-1">ref</li></ol>',
  '<p><a href="#fig-1">图 1</a> 与 <a href="https://example.com/x">外链</a> 与 <a href="page.md">相对</a> 与 <a href="#">空锚</a></p>',
  '</main>',
  '<script>if(window.__md2pdfPagedReady){parent.postMessage({type:\'md2pdf-ready\'},\'*\')}parent.postMessage({type:\'md2pdf-error\',error:\'x\'},\'*\')</script>',
  '</body></html>',
].join('\n');

function injectedScript(html) {
  const m = /<script data-[^>]*>([\s\S]*?)<\/script>/.exec(html);
  assert.ok(m, '未找到注入脚本');
  return m[1];
}

test('注入的运行时脚本语法有效，且幂等', () => {
  const out = enhancePreview(DOC, 'general');
  assert.doesNotThrow(() => new Function(injectedScript(out)));
  const once = enhancePreview(DOC, 'general');
  const twice = enhancePreview(once, 'general');
  assert.equal(twice, once, 'enhancePreview 应幂等');
  assert.ok(out.includes('data-' + PREVIEW_MARKER + '="1"'));
});

test('保留前端 revision 约定的字面量 ready/error 字符串', () => {
  const out = enhancePreview(DOC, 'general');
  assert.ok(out.includes("type:'md2pdf-ready'"), 'ready 字面量缺失');
  assert.ok(out.includes("type:'md2pdf-error'"), 'error 字面量缺失');
});

test('分页等待按父页可见状态暂停，不以后台时钟超时报错', () => {
  const js = injectedScript(enhancePreview(DOC, 'general'));
  assert.match(js, /MD2PDF_PREVIEW_REVISION/);
  assert.match(js, /md2pdf-visibility/);
  assert.match(js, /event\.source !== parent/);
  assert.match(js, /if \(suspended \|\| failureSent \|\| readySent\) return;\s+var failed/, 'suspended preview defers both success and failure');
  assert.doesNotMatch(js, /排版超时/);
  assert.match(js, /__md2pdfMermaidError \|\| window\.__md2pdfPagedError/);
});

test('目录项被写入两位显式序号', () => {
  const out = enhancePreview(DOC, 'general');
  assert.ok(out.includes('<li data-preview-index="01">'));
  assert.ok(out.includes('<li data-preview-index="02">'));
});

test('有序列表序号规则：start / value / reversed 均在脚本中出现', () => {
  const js = injectedScript(enhancePreview(DOC, 'general'));
  assert.match(js, /hasAttribute\("reversed"\)/);
  assert.match(js, /getAttribute\("start"\)/);
  assert.match(js, /getAttribute\("value"\)/);
  assert.match(js, /data-md2pdf-n/);
  assert.match(js, /setAttribute\("data-md2pdf-n"/);
});

test('非 gb：注入 counter-free 屏幕样式与列表/目录序号规则', () => {
  const out = enhancePreview(DOC, 'general');
  assert.ok(out.includes('md2pdf-preview-screen'));
  assert.ok(out.includes('@media screen'));
  assert.ok(out.includes('.toc li[data-preview-index]::before'));
  assert.ok(out.includes('ol > li[data-md2pdf-n]::before'));
  assert.ok(out.includes('.web-page-number::before'));
  assert.ok(out.includes('background: #8f959e'));
  assert.ok(out.includes('.pagedjs_page { background: #fff'));
});

test('gb：保留屏幕样式但不注入 counter 规则', () => {
  const out = enhancePreview(DOC, 'gb');
  assert.ok(out.includes('@media screen'));
  assert.ok(out.includes('md2pdf-preview-screen'));
  assert.ok(!out.includes('ol > li[data-md2pdf-n]::before'), 'gb 不应注入列表序号规则');
  assert.ok(!out.includes('.toc li[data-preview-index]::before'), 'gb 不应注入目录序号规则');
  const js = injectedScript(out);
  assert.match(js, /if \(!IS_GB\) stampLists\(\)/, 'gb 不应执行列表标记');
});

test('内链拦截：仅拦原生 #、安全解码、无选择器插值、外链不动', () => {
  const js = injectedScript(enhancePreview(DOC, 'general'));
  assert.match(js, /getAttribute\("href"\)/, '必须读原生属性而非解析后的 href');
  assert.match(js, /href\.charAt\(0\) !== "#"/);
  assert.match(js, /event\.preventDefault\(\)/);
  assert.match(js, /decodeURIComponent\(frag\)/);
  assert.match(js, /if \(!frag\) return;/, '空 # 应无害返回');
  assert.match(js, /document\.querySelector\("\.pagedjs_pages"\)/, '优先在分页副本内查找');
  assert.match(js, /findByAttr\(scope, "id", id\)/, 'id 精确匹配');
  assert.match(js, /findByAttr\(scope, "data-id", id\)/, 'data-id 回退');
  assert.match(js, /getAttribute\(attr\)/);
  assert.doesNotMatch(js, /querySelector\([^)]*\+\s*id/, '不得把 id 拼进选择器');
  assert.match(js, /scrollIntoView/);
  assert.doesNotMatch(js, /location\.(?:hash|href|reload)\s*=/, '不得导航或刷新');
});

test('保留页码 / 字体就绪 / 自适应 / 错误检测', () => {
  const js = injectedScript(enhancePreview(DOC, 'general'));
  assert.match(js, /document\.fonts\.ready\.then/);
  assert.match(js, /web-page-number/);
  assert.match(js, /pages\.forEach/);
  assert.match(js, /\.style\.zoom/);
  assert.match(js, /__md2pdfMermaidError/);
  assert.match(js, /__md2pdfPagedError/);
  assert.doesNotMatch(js, /排版超时/);
});

test('安全边界不变：不注入 base、不改 CSP、不削弱沙箱约定', () => {
  const out = enhancePreview(DOC, 'general');
  assert.ok(!/<base\b/i.test(out), '不应注入 base');
  assert.ok(out.includes("content=\"default-src 'none'; script-src 'unsafe-inline'\""), 'CSP 应原样保留');
  assert.ok(!out.includes('sandbox=') || DOC.includes('sandbox='), '不应改写 sandbox');
  assert.ok(!out.includes('unsafe-eval'), '不应放宽脚本来源');
});

test('previewCss：gb 与非 gb 规则集不同', () => {
  assert.notEqual(previewCss('gb'), previewCss('general'));
  assert.ok(previewCss('gb').includes('@media screen'));
  assert.ok(!previewCss('gb').includes('data-md2pdf-n'));
});

test('非字符串输入抛错；无 body 时追加在末尾', () => {
  assert.throws(() => enhancePreview(null), TypeError);
  const noBody = '<html><head></head><main><ol><li>a</li></ol></main></html>';
  const out = enhancePreview(noBody, 'general');
  assert.ok(out.includes('md2pdf-preview-screen'));
  assert.ok(out.trimEnd().endsWith('</script>'));
});


test('预览 iframe 将 Escape 桥接给父窗口且不拦输入法组合', () => {
  const js = injectedScript(enhancePreview(DOC, 'general'));
  assert.match(js, /document\.addEventListener\("keydown"/);
  assert.match(js, /event\.key === "Escape" && !event\.isComposing/);
  assert.match(js, /parent\.postMessage\(\{type:'md2pdf-exit-fullscreen'\}/);
});


test('可信落款链接：按专用 data 属性 + 精确官方 URL 拦截，回传消息不含 URL 参数', () => {
  const js = injectedScript(enhancePreview(DOC, 'general'));
  const url = 'https://github.com/jiyeqian/md2pdf';
  assert.ok(js.includes('var REPO_URL = ' + JSON.stringify(url)), '脚本应内嵌官方 URL 常量');
  assert.match(js, /getAttribute\("data-md2pdf-open-repo"\) === "1"/);
  assert.match(js, /href === REPO_URL/);
  assert.match(js, /parent\.postMessage\(\{type:'md2pdf-open-repo'\}, '\*'\)/);
  assert.ok(js.includes("type:'md2pdf-open-repo'"), '供前端 injectRevision 注入 revision');
  assert.doesNotMatch(js, /type:'md2pdf-open-repo'[^}]*url/, '消息不得携带 URL 参数');
});

test('预览缩放：100% 使用固定页面基准，仅在空间不足时缩小', () => {
  const js = injectedScript(enhancePreview(DOC, 'general'));
  assert.match(js, /var ZOOM_MIN = 20, ZOOM_MAX = 200, ZOOM_STEP = 5;/);
  assert.match(js, /var zoom = 100;/);
  assert.match(js, /var scale = Math\.min\(zoom \/ 100, available \/ page\.offsetWidth\);/);
  assert.doesNotMatch(js, /if \(z === zoom\) return;/, '重复期望比例也应重新适配并回报实际值');
});

test('预览缩放：只接受 parent 消息，校验有限数值并夹到 20–200', () => {
  const js = injectedScript(enhancePreview(DOC, 'general'));
  assert.match(js, /event\.data\.type !== "md2pdf-preview-zoom"/);
  assert.match(js, /if \(event\.source !== parent \|\| !event\.data \|\| event\.data\.type !== "md2pdf-preview-zoom"\) return;/);
  assert.match(js, /if \(!Number\.isFinite\(z\)\) return;/);
  assert.match(js, /Math\.max\(ZOOM_MIN, Math\.min\(ZOOM_MAX, Math\.round\(z \/ ZOOM_STEP\) \* ZOOM_STEP\)\)/);
  assert.match(js, /zoom = z;\s*fit\(\);/);
});

test('预览缩放：指针按下时向父窗口回传纯消息类型（关闭浮层接口）', () => {
  const js = injectedScript(enhancePreview(DOC, 'general'));
  assert.match(js, /document\.addEventListener\("pointerdown", function \(\) \{/);
  assert.match(js, /parent\.postMessage\(\{type:'md2pdf-preview-pointerdown'\}, '\*'\)/);
  assert.doesNotMatch(js, /type:'md2pdf-preview-pointerdown'[^}]*\w/, 'pointerdown 消息不得携带参数');
});


test('预览缩放保留期望值，自动适配后回报实际比例并保持 12px 留白', () => {
  const js = injectedScript(enhancePreview(DOC, 'general'));
  const fitBody = js.match(/function fit\(\) \{([\s\S]*?)\n  \}/)[1];
  const fit = new Function('document', 'zoom', 'parent', fitBody);
  for (const [width, desired, expectedScale] of [
    [1200, 100, 1], [600, 100, 576 / 794], [1200, 100, 1],
    [1200, 80, 0.8], [600, 80, 576 / 794], [1200, 80, 0.8],
    [1600, 150, 1.5], [300, 100, 276 / 794], [20, 100, 1 / 794],
  ]) {
    const bodyStyle = {}, pageStyle = {}, messages = [];
    const document = {
      documentElement: {clientWidth: width},
      body: {style: {setProperty: (key, value) => bodyStyle[key] = value}},
      querySelector: selector => selector === '.pagedjs_page' ? {offsetWidth: 794} : {
        style: {setProperty: (key, value) => pageStyle[key] = value,
          set zoom(value) { pageStyle.zoom = value; }},
      },
    };
    fit(document, desired, {postMessage: message => messages.push(message)});
    assert.ok(Math.abs(pageStyle.zoom - expectedScale) < 0.000001);
    assert.equal(bodyStyle.padding, '12px 0');
    assert.ok(Math.abs(parseFloat(pageStyle.gap) * expectedScale - 12) < 0.000001);
    assert.equal(messages[0].type, 'md2pdf-preview-zoom-state');
    assert.ok(Math.abs(messages[0].zoom - expectedScale * 100) < 0.000001);
  }
});

test('hidden preview measurements do not overwrite its display scale', () => {
  const js = injectedScript(enhancePreview(DOC, 'general'));
  const body = js.match(/function fit\(\) \{([\s\S]*?)\n  \}/)[1];
  const fit = new Function('document', 'zoom', 'parent', body);
  for (const size of [{clientWidth:0,clientHeight:600},{clientWidth:600,clientHeight:0}]) {
    fit({documentElement:size,querySelector(){throw new Error('hidden preview must not be measured');}},100,{postMessage(){throw new Error('hidden preview must not publish a scale');}});
  }
});
