import assert from 'node:assert/strict';
import { cp, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { basename, join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { Chrome, findChrome } from '../src/chrome.mjs';
import { render } from '../src/render.mjs';
import { createApp, webDocument } from '../src/server.mjs';
import { startStaticServer } from '../src/static-server.mjs';

const tmp = await mkdtemp(join(tmpdir(), 'md2pdf-mermaid-centering-'));
const out = process.env.MD2PDF_DIAGRAM_EVIDENCE ? resolve(process.env.MD2PDF_DIAGRAM_EVIDENCE) : tmp;
const B = await readFile(new URL('./fixtures/diagrams/b.md', import.meta.url), 'utf8');
const fence = source => '\x60\x60\x60mermaid\n' + source + '\n\x60\x60\x60';
const tall = fence('flowchart TD\n' + Array.from({length:22}, (_, i) => 'N' + i + '[Tall step ' + i + ']').join(' --> '));
const fixtures = {
  elk:B, dagre:B.replace('layout: elk', 'layout: dagre'),
  captioned:'图：人物关系\n\n' + B, tall,
};
const evidence = {};
const chrome = new Chrome(findChrome(), tmp);
const app = createApp();
let host;

// Read rendered geometry from the SVG and its actual drawn content independently.
function geometry() {
  const scope = document.querySelector('html.md2pdf-preview-flow #md2pdf-preview-flow')
    || document.querySelector('.pagedjs_pages') || document;
  const pre = scope.querySelector('main pre.mermaid');
  const svg = pre?.querySelector(':scope > svg');
  if (!svg) return null;
  const view = svg.viewBox.baseVal, ink = svg.getBBox();
  const a = pre.getBoundingClientRect(), b = svg.getBoundingClientRect();
  const shapes = [...svg.querySelectorAll('g.node, g.edgePaths path, g.edgeLabel, g.cluster')]
    .map(el => el.getBoundingClientRect()).filter(r => r.width || r.height);
  const left = Math.min(...shapes.map(r => r.left)), right = Math.max(...shapes.map(r => r.right));
  const edges = [...svg.querySelectorAll('g.edgePaths path')];
  return {
    preWidth:a.width, svgWidth:b.width, svgHeight:b.height, viewBox:[view.x,view.y,view.width,view.height],
    outer:[b.left-a.left,a.right-b.right], content:[left-b.left,b.right-right],
    bbox:[ink.x,ink.y,ink.width,ink.height],
    outerCenterErrorCssPx:Math.abs((b.left+b.right-a.left-a.right)/2),
    bboxCenterDeltaSvgUnits:[ink.x+ink.width/2-view.x-view.width/2,ink.y+ink.height/2-view.y-view.height/2],
    fitted:svg.hasAttribute('data-md2pdf-mermaid-fitted'),
    layout:pre.getAttribute('data-md2pdf-mermaid-layout') || 'dagre',
    nodes:svg.querySelectorAll('g.node').length, edges:edges.length,
    arrows:edges.filter(edge => getComputedStyle(edge).markerEnd !== 'none').length,
    caption:pre.closest('figure')?.querySelector('figcaption')?.textContent,
  };
}
const ev = async (expression, contextId) => {
  const r = await chrome.send('Runtime.evaluate', {expression, contextId, returnByValue:true, awaitPromise:true});
  if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
  return r.result.value;
};
async function wait(test, label, seconds = 30) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end; await delay(100)) {
    try { const result = await test(); if (result) return result; }
    catch { /* Navigation can replace a frame before its new script context exists. */ }
  }
  throw Error('Timeout: ' + label);
}
const measure = async contextId => ev('(' + geometry.toString() + ')()', contextId);
function verify(key, value, mode) {
  evidence[key] = value;
  assert.ok(value, key + ': missing diagram');
  assert.ok(value.outer.every(n => n >= -1), key + ': SVG clipped ' + JSON.stringify(value));
  assert.ok(Math.abs(value.outer[0]-value.outer[1]) <= 1, key + ': off-centre ' + JSON.stringify(value));
  assert.ok(Math.abs(value.svgWidth/value.svgHeight/(value.viewBox[2]/value.viewBox[3])-1) < .02, key + ': altered aspect ratio');
  if (mode === 'tall') return assert.ok(value.fitted, key + ': tall diagram did not fit the page');
  assert.equal(value.layout, mode === 'dagre' ? 'dagre' : 'elk', key);
  assert.deepEqual([value.nodes,value.edges,value.arrows], [8,11,7], key);
  assert.ok(value.content.every(n => n >= -1) && Math.abs(value.content[0]-value.content[1]) < 2, key + ': content shifted in its own SVG');
  if (mode === 'captioned') assert.match(value.caption, /人物关系/);
}
async function webCase(name, port) {
  await chrome.send('Network.enable');
  await chrome.send('Network.setBlockedURLs',{urls:['https://*']});
  const url = 'http://127.0.0.1:' + port + '/';
  await chrome.send('Page.navigate',{url});
  await wait(() => ev('location.href === ' + JSON.stringify(url) + ' && window.mdEditor && !!window.__MD2PDF_APP_READY__'), name + ' editor ready');
  // Cross-origin isolation is intentional. The fixture adds a measurement-only script to
  // the normal srcdoc and reads its report instead of changing iframe sandbox privileges.
  const script = '<script>addEventListener("message", event => {' +
    'if(event.source!==parent||event.data?.type!=="md2pdf-center-probe")return;' +
    'parent.postMessage({type:"md2pdf-center-report",mode:document.documentElement.classList.contains("md2pdf-preview-flow")?"flow":"paged",' +
    'value:(' + geometry.toString() + ')()},"*");});</script>';
  await ev(`(() => {
    const property=Object.getOwnPropertyDescriptor(HTMLIFrameElement.prototype,"srcdoc");
    Object.defineProperty(HTMLIFrameElement.prototype,"srcdoc",{...property,set(value){
      if(this.id==="preview" && value.includes("居中验收")) value=value.replace("</body>", ${JSON.stringify(script)}+"</body>");
      property.set.call(this,value);
    }});
    window.centerReports={};
    addEventListener("message", event=>{
      if(event.source===document.querySelector("#preview")?.contentWindow && event.data?.type==="md2pdf-center-report")
        window.centerReports[event.data.mode]=event.data.value;
    });
  })()`);
  await ev('mdEditor.setValue(' + JSON.stringify('# 居中验收\n\n'+B) + ');document.querySelector("#markdown").dispatchEvent(new Event("input",{bubbles:true}));void 0;');
  await wait(() => ev('window.__MD2PDF_PREVIEW_READY__ && document.querySelector("#preview").srcdoc.includes("居中验收") && document.querySelector("#status").textContent.includes("预览排版完成")'), name + ' preview ready');
  const probe = mode => wait(() => ev(`document.querySelector("#preview").contentWindow.postMessage({type:"md2pdf-center-probe"},"*");window.centerReports.${mode}`), name + ' ' + mode + ' geometry');
  verify(name+'-paged', await probe('paged'), 'elk');
  await ev('document.querySelector("[data-preview-mode-toggle]").click();void 0');
  verify(name+'-flow', await probe('flow'), 'elk');
  await writeFile(join(out,name+'-flow.png'),Buffer.from((await chrome.send('Page.captureScreenshot',{format:'png'})).data,'base64'));
}
try {
  await mkdir(out,{recursive:true});
  await chrome.start();
  await chrome.send('Emulation.setDeviceMetricsOverride',{width:1440,height:1024,deviceScaleFactor:1,mobile:false});
  for (const [mode,md] of Object.entries(fixtures)) {
    const r = await render(md,{pagedHtml:true});
    for (const [name,html] of [['raw',r.html],['paged',r.pagedHtml]]) {
      const pdf = await chrome.printHtml(await webDocument(html,false,r.type),{waitMermaid:true,waitPaged:name==='paged',webSafe:true,footer:false,header:false});
      verify(mode+'-'+name, await measure(), mode);
      if (mode === 'elk') await writeFile(join(out,mode+'-'+name+'.pdf'),pdf);
    }
  }
  await new Promise((ok,no) => app.server.once('error',no).listen(0,'127.0.0.1',ok));
  await webCase('server',app.server.address().port);
  // Compile an isolated copy: never replace the running user's dist/static.
  const isolated = join(tmp,'static-source'); await mkdir(isolated);
  for (const file of ['assets','src','vendor','web','templates','package.json']) {
    await cp(new URL('../'+file,import.meta.url),join(isolated,file),{recursive:true,
      filter:source => basename(source) !== 'onedrive-config.json'});
  }
  const {buildStatic} = await import(pathToFileURL(join(isolated,'src/static-build.mjs')));
  const {directory} = await buildStatic();
  host = await startStaticServer({directory,port:0});
  await webCase('static',host.address().port);
  console.log('PASS: unchanged Mermaid aspect and edge semantics; raw, paged, and both real workbenches centre visible diagrams');
} finally {
  await writeFile(join(out,'mermaid-centering.json'),JSON.stringify(evidence,null,2));
  await chrome.stop();
  if (host) await new Promise(ok => host.close(ok));
  await app.close();
  await rm(tmp,{recursive:true,force:true});
}
