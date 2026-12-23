// DOT source and SVG are untrusted. These self-contained functions are serialized
// into the same document as Mermaid, in both CLI and WebApp.

export function validateDotSource(source) {
  if (source.length > 32 * 1024 || new TextEncoder().encode(source).length > 32 * 1024) return 'DOT 源码超过 32 KiB。';
  const denied = new Set(['image', 'imagepath', 'shapefile', 'stylesheet', 'fontpath', 'fontfile', '_background']);
  let lastId = '', concatenate = false, tokens = 0, depth = 0, edges = 0;
  let i = 0;
  while (i < source.length) {
    const c = source[i];
    if (/\s/.test(c)) { i++; continue; }
    if (c === '#' || source.startsWith('//', i)) {
      while (i < source.length && source[i] !== '\n') i++;
      continue;
    }
    if (source.startsWith('/*', i)) {
      const end = source.indexOf('*/', i + 2);
      if (end < 0) return 'DOT 语法错误。';
      i = end + 2;
      continue;
    }
    if (++tokens > 6000) return 'DOT 语句过于复杂。';
    if (c === '"') {
      let id = '';
      i++;
      while (i < source.length && source[i] !== '"') {
        if (source[i] === '\\' && i + 1 < source.length) {
          if (source[i + 1] === '\n') { i += 2; continue; }
          if (source[i + 1] === '\r' && source[i + 2] === '\n') { i += 3; continue; }
          if (source[i + 1] === '"') { id += '"'; i += 2; continue; }
        }
        id += source[i++];
      }
      if (source[i++] !== '"') return 'DOT 语法错误。';
      lastId = (concatenate ? lastId : '') + id;
      concatenate = false;
      continue;
    }
    if (c === '<') {
      // HTML-like labels have their own nested grammar. Do not let resource-bearing
      // IMG tags enter Graphviz, even though the Worker has no user file access.
      const start = i++;
      let angles = 1, quote = '';
      while (i < source.length && angles) {
        const char = source[i++];
        if (quote) {
          if (char === quote) quote = '';
        } else if (angles > 1 && (char === '"' || char === "'")) {
          quote = char;
        } else if (char === '<') {
          if (++angles > 48) return 'DOT 标签嵌套过深。';
        } else if (char === '>') angles--;
      }
      if (angles) return 'DOT 语法错误。';
      const html = source.slice(start, i);
      if (/<\s*img(?=[\s/>])/i.test(html)) return 'DOT 不支持读取图片或外部文件。';
      lastId = html.slice(1, -1).trim();
      concatenate = false;
      continue;
    }
    const identifier = /^[\w\u0080-\uffff]+/.exec(source.slice(i))?.[0];
    if (identifier) {
      lastId = identifier;
      concatenate = false;
      i += identifier.length;
      continue;
    }
    if (c === '=') {
      if (denied.has(lastId.toLowerCase())) return 'DOT 不支持读取图片或外部文件。';
    } else if (c === '+') {
      concatenate = true;
      i++;
      continue;
    } else if (c === '{' && ++depth > 32) return 'DOT 子图嵌套过深。';
    else if (c === '}') depth--;
    else if (source.startsWith('->', i) || source.startsWith('--', i)) {
      if (++edges > 500) return 'DOT 边数过多。';
      i++;
    }
    lastId = '';
    concatenate = false;
    i++;
  }
  return null;
}

export function sanitizeDotSvg(source, index) {
  const ns = 'http://www.w3.org/2000/svg';
  const xlink = 'http://www.w3.org/1999/xlink';
  if (typeof source !== 'string' || source.length > 1024 * 1024 || new TextEncoder().encode(source).length > 1024 * 1024) return null;
  // Discard the Graphviz XML preamble and external SVG DTD before parsing.
  const svgStart = /^<svg(?=[\s>])/m.exec(source);
  if (!svgStart) return null;
  const xml = source.slice(svgStart.index);
  if (/<!DOCTYPE|<!ENTITY/i.test(xml)) return null;
  const input = new DOMParser().parseFromString(xml, 'image/svg+xml').documentElement;
  if (input.namespaceURI !== ns || input.localName !== 'svg' || input.querySelector('parsererror')) return null;
  const viewBox = input.getAttribute('viewBox')?.trim().split(/[\s,]+/).map(Number);
  if (viewBox?.length !== 4 || viewBox.some(n => !Number.isFinite(n) || Math.abs(n) > 1e6) || viewBox[2] <= 0 || viewBox[3] <= 0) return null;

  const allowed = new Set(['svg','g','path','rect','circle','ellipse','line','polyline','polygon','text','tspan','textPath',
    'title','desc','defs','linearGradient','radialGradient','stop','clipPath','marker']);
  const graphics = new Set(['transform','width','height','x','y','x1','x2','y1','y2','dx','dy','cx','cy','r','rx','ry','fx','fy','d',
    'points','stroke-width','stroke-linecap','stroke-linejoin','stroke-miterlimit','stroke-dasharray','stroke-dashoffset',
    'fill-rule','opacity','fill-opacity','stroke-opacity','stop-opacity','font-size','font-weight','font-style','font-stretch','text-anchor',
    'text-decoration','dominant-baseline','baseline-shift','textLength','lengthAdjust','rotate','gradientUnits','gradientTransform',
    'spreadMethod','offset','clipPathUnits','orient','markerWidth','markerHeight','markerUnits','refX','refY','startOffset','preserveAspectRatio']);
  const paint = new Set(['fill','stroke','stop-color']);
  const fragments = new Set(['clip-path','marker-start','marker-mid','marker-end']);
  const named = new Map();
  const ids = new WeakMap();
  const nodes = [input, ...input.querySelectorAll('*')];
  if (nodes.length > 12000) return null;
  for (const [n, element] of nodes.entries()) {
    const id = element.getAttribute('id');
    if (id && element.namespaceURI === ns && allowed.has(element.localName)) {
      const local = 'md2pdf-dot-' + index + '-' + n;
      ids.set(element, local);
      if (!named.has(id)) named.set(id, local);
    }
  }
  const fragment = value => {
    const target = /^url\(\s*#([^\s()'"]+)\s*\)$/.exec(value)?.[1];
    return target && named.has(target) ? 'url(#' + named.get(target) + ')' : undefined;
  };
  const isColor = value => /^(?:[a-z]+|#[a-f\d]{3,8}|(?:rgb|hsl)a?\([+\-.,%\d\s]+\))$/i.test(value);
  function copy(element, parent, depth) {
    if (element.namespaceURI !== ns || depth > 48) return null;
    const tag = element.localName;
    // Drop outbound navigation while keeping its original geometry and label.
    if (tag === 'a') {
      for (const child of element.children) copy(child, parent, depth + 1);
      return null;
    }
    if (!allowed.has(tag) || (tag === 'svg' && depth !== 0)) return null;
    const output = document.createElementNS(ns, tag);
    if (ids.has(element)) output.id = ids.get(element);
    for (const attribute of element.attributes) {
      const { name, value } = attribute;
      if (attribute.namespaceURI !== null) continue;
      if (name === 'class') {
        const classes = value.split(/\s+/).filter(c => ['graph','node','edge','cluster'].includes(c));
        if (classes.length) output.setAttribute('class', classes.join(' '));
      } else if (name === 'font-family') {
        if (/^[\p{L}\p{N}\s"',._-]{1,240}$/u.test(value)) output.setAttribute(name, value);
      } else if (paint.has(name) || fragments.has(name)) {
        const safe = fragment(value) || (paint.has(name) && isColor(value) ? value : null);
        if (safe) output.setAttribute(name, safe);
      } else if (name === 'viewBox' && (tag === 'svg' || tag === 'marker')) {
        if (/^[0-9.,e+\-\s]+$/i.test(value)) output.setAttribute(name, value);
      } else if (graphics.has(name) && !/[<>\\]/.test(value) && !/url\s*\(/i.test(value)) {
        output.setAttribute(name, value);
      }
    }
    if (tag === 'textPath' || tag === 'linearGradient' || tag === 'radialGradient') {
      const href = element.getAttribute('href') || element.getAttributeNS(xlink, 'href');
      if (href?.startsWith('#') && named.has(href.slice(1))) output.setAttribute('href', '#' + named.get(href.slice(1)));
    }
    if (tag === 'title' || tag === 'desc') output.textContent = element.textContent;
    else for (const child of element.childNodes) {
      if (child.nodeType === 1) copy(child, output, depth + 1);
      if (child.nodeType === 3 && ['text','tspan','textPath'].includes(tag)) output.appendChild(document.createTextNode(child.nodeValue));
    }
    parent?.appendChild(output);
    return output;
  }
  const svg = copy(input, null, 0);
  for (const graph of svg.querySelectorAll('g.graph')) {
    const background = graph.querySelector(':scope > polygon')?.getAttribute('fill') || '';
    const solidBackground = isColor(background) && !/^(?:none|transparent|currentcolor)$/i.test(background);
    const halo = solidBackground ? background : 'var(--paper, white)';
    const overlay = document.createElementNS(ns, 'g');
    overlay.setAttribute('class', 'dot-edge-labels');
    for (const [i, edge] of [...graph.querySelectorAll(':scope > g.edge')].entries()) {
      const texts = [...edge.querySelectorAll(':scope > text')];
      if (!texts.length) continue;
      // Keep the actual route/arrowheads in their semantic edge group. Move the
      // original vector text (no duplicate) to the top of the same coordinate
      // system so a subsequently painted edge cannot obscure its characters.
      const label = edge.cloneNode(false);
      label.removeAttribute('id');
      label.setAttribute('class', 'dot-edge-label');
      label.setAttribute('data-md2pdf-dot-edge', i + 1);
      edge.setAttribute('data-md2pdf-dot-edge', i + 1);
      for (const text of texts) {
        text.setAttribute('paint-order', 'stroke fill');
        text.setAttribute('stroke', halo);
        text.setAttribute('stroke-width', '2.2');
        text.setAttribute('stroke-linejoin', 'round');
        label.appendChild(text);
      }
      overlay.appendChild(label);
    }
    if (overlay.childElementCount) graph.appendChild(overlay);
  }
  return svg;
}

export function renderDotDiagrams(width, height, fit, validate, sanitize) {
  const nodes = [...document.querySelectorAll('pre.dot')];
  const failures = window.__md2pdfDotFailures = [];
  const problem = reason => Object.assign(new Error(reason), { reason });
  const failureText = {
    load:'无法启动本地 Graphviz 排版资源。',
    syntax:'无法解析 DOT 或生成图表，请检查语法。',
    'output-size':'图表输出超过 1 MiB。',
  };

  function layout(url, source, timeout) {
    return new Promise((resolve, reject) => {
      let worker;
      try { worker = new Worker(url); }
      catch { reject(problem(failureText.load)); return; }
      const timer = setTimeout(() => finish(problem('Graphviz 排版超时。')), timeout);
      function finish(error, result) {
        clearTimeout(timer);
        worker.terminate();
        if (error) reject(error);
        else resolve(result);
      }
      worker.onmessage = ({data}) => {
        if (data?.error) finish(problem(failureText[data.error] || failureText.load));
        else finish(null, data);
      };
      worker.onerror = event => { event.preventDefault(); finish(problem(failureText.load)); };
      worker.onmessageerror = () => finish(problem(failureText.load));
      try { worker.postMessage(source); }
      catch { finish(problem(failureText.load)); }
    });
  }
  function shieldEdgeLabels(svg) {
    for (const text of svg.querySelectorAll('.dot-edge-label > text')) {
      try {
        const {x, y, width, height} = text.getBBox();
        if (!(width > 0 && height > 0 && [x, y, width, height].every(Number.isFinite))) continue;
        // Paint an opaque, vector backing behind the whole label, including the
        // spaces between characters. Leave the original selectable text intact.
        const background = document.createElementNS(svg.namespaceURI, 'rect');
        for (const [name, value] of Object.entries({x:x-1.5, y:y-0.8, width:width+3, height:height+1.6})) {
          background.setAttribute(name, value);
        }
        const transform = text.getAttribute('transform');
        if (transform) background.setAttribute('transform', transform);
        background.setAttribute('fill', text.getAttribute('stroke'));
        background.setAttribute('aria-hidden', 'true');
        background.setAttribute('data-md2pdf-dot-label-background', '');
        text.before(background);
        text.setAttribute('stroke', 'none');
      } catch { /* A hidden/unmeasurable SVG retains the glyph halo. */ }
    }
  }
  async function run() {
    await window.__md2pdfFontCheck?.catch(() => {});
    await document.fonts.ready;
    let url;
    const deadline = Date.now() + 14000;
    try {
      const bundled = window.md2pdfGraphvizWorkerSource;
      if (typeof bundled === 'string') url = URL.createObjectURL(new Blob([bundled], { type:'text/javascript' }));
      for (const [i, node] of nodes.entries()) {
        const index = i + 1;
        try {
          if (index > 24 || Date.now() >= deadline) throw problem('当前文档的 DOT 排版已达上限。');
          const source = node.textContent;
          const invalid = validate(source);
          if (invalid) throw problem(invalid);
          if (!url) throw problem(failureText.load);
          const data = await layout(url, source, Math.min(5000, deadline - Date.now()));
          const svg = sanitize(data?.svg, index);
          if (!svg) throw problem('Graphviz 未返回可安全显示的图表。');
          node.replaceChildren(svg);
          shieldEdgeLabels(svg);
          node.setAttribute('data-md2pdf-dot-rendered', '');
          if (/^[0-9][\d.]*$/.test(data.version)) node.setAttribute('data-md2pdf-dot-version', data.version);
        } catch (error) {
          const reason = error?.reason || failureText.load;
          const message = 'DOT 图块 ' + index + '：' + reason;
          failures.push({ index, reason, message });
          node.setAttribute('data-md2pdf-dot-failure', '');
          node.textContent = message;
        }
      }
    } finally { if (url) URL.revokeObjectURL(url); }
    await document.fonts.ready;
    if (fit) window.__md2pdfFitMermaid(width, height);
  }
  window.__md2pdfDotReady = false;
  run().catch(() => {
    window.__md2pdfDotError = 'DOT 图表未能完成排版。';
  }).finally(() => { window.__md2pdfDotReady = true; });
}
