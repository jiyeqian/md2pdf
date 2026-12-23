import { parseDocument } from '../vendor/yaml/yaml.mjs';

// Match the common-indent normalization of mermaid.run() for code blocks.
export function normalizeMermaidSource(source) {
  const lines = source.replace(/\r\n?/g, '\n').trimEnd().split('\n');
  let indent = Infinity;
  for (const line of lines) if (line.trim()) indent = Math.min(indent, /^[ \t]*/.exec(line)[0].length);
  return lines.map(line => line.slice(indent)).join('\n').trim().replace(/<br\s*\/?>/gi, '<br/>');
}

// This only decides which local script to include, never which layout runs.
// The browser always asks Mermaid for the effective per-diagram configuration.
export function mermaidMayRequestElk(source) {
  const text = normalizeMermaidSource(source);
  if (text.includes('%%{')) return true; // Legacy init directives may override YAML.
  const frontmatter = /^---\s*\n([\s\S]*?)\n---\s*\n/.exec(text);
  if (!frontmatter) return false;
  try {
    const yaml = parseDocument(frontmatter[1], {merge:true});
    if (yaml.errors.length || yaml.warnings.length) return true;
    return yaml.toJS({maxAliasCount:50})?.config?.layout === 'elk';
  } catch { return true; }
}

// Shared script for CLI, preview and both Web PDF paths. Keep it self-contained:
// render.mjs serializes this function into a trusted document script.
export function renderMermaidDiagrams(config, width, height, fit, normalizeSource) {
  const nodes = [...document.querySelectorAll('pre.mermaid')];
  const failures = window.__md2pdfMermaidFailures = [];
  const layouts = window.__md2pdfMermaidLayouts = [];
  let active;
  let registered = false;

  const reasonFor = (error, run) => {
    // Mermaid syntax errors may print the source. Never copy diagram text or stack traces
    // into the Message Center/CLI; app-owned diagnostics are already specific.
    if (error?.md2pdfReason) return error.md2pdfReason;
    if (run.stage === 'parse') return '源码解析失败，尚未执行布局。';
    return run.requested === 'dagre' ? 'Dagre 布局或渲染失败。' : 'Mermaid 无法完成此图的渲染。';
  };
  const problem = reason => Object.assign(new Error(reason), { md2pdfReason: reason });
  const withTimeout = async (operation, reason) => {
    let timer;
    try {
      return await Promise.race([operation, new Promise((_, reject) => {
        timer = setTimeout(() => reject(problem(reason)), 12000);
      })]);
    } finally { clearTimeout(timer); }
  };
  function registerElk(mermaid) {
    const elk = window.md2pdfMermaidElk?.find(layout => layout.name === 'elk');
    if (!elk || typeof elk.loader !== 'function') throw problem('无法加载本地 ELK 布局资源。');
    if (registered) return;
    try {
      mermaid.registerLayoutLoaders([{
        ...elk,
        async loader() {
          let module;
          try {
            module = await withTimeout(Promise.resolve().then(() => elk.loader()), '加载 ELK 布局超时。');
            if (typeof module?.render !== 'function') throw problem('ELK 布局资源不完整。');
          } catch (error) {
            throw problem(error?.md2pdfReason || '无法加载 ELK 布局引擎。');
          }
          return {
            ...module,
            async render(...args) {
              const run = active;
              if (!run || run.requested !== 'elk') throw problem('此图未明确请求 ELK 布局。');
              const event = { index:run.index, requested:'elk', engine:'elk' };
              layouts.push({ ...event, status:'started' });
              try {
                const result = await withTimeout(Promise.resolve().then(() => module.render(...args)), 'ELK 布局计算超时。');
                run.elkCompleted = true;
                layouts.push({ ...event, status:'completed' });
                return result;
              } catch (error) {
                throw problem(error?.md2pdfReason || 'ELK 无法完成此图的布局计算。');
              }
            },
          };
        },
      }]);
      registered = true;
    } catch { throw problem('无法注册 ELK 布局引擎。'); }
  }

  function fail(node, run, error) {
    const reason = reasonFor(error, run);
    const requested = run.requested;
    const detail = requested ? '请求 ' + (requested === 'elk' ? 'ELK（elk）' : 'Dagre（dagre）') + ' 布局，未生成图表。' : '';
    const message = 'Mermaid 图块 ' + run.index + '：' + detail + reason;
    failures.push({ index:run.index, requested, reason, message });
    node.setAttribute('data-md2pdf-mermaid-failure', '');
    node.textContent = message;
  }
  async function render() {
    const mermaid = window.mermaid;
    mermaid?.initialize({ ...config, suppressErrorRendering:true });
    // Font metrics must settle before either layout engine measures labels.
    await window.__md2pdfFontCheck?.catch(() => {});
    await document.fonts.ready;

    // Mermaid's site config during render is shared; one diagram at a time.
    for (const [i, node] of nodes.entries()) {
      const run = { index:i + 1, requested:null, stage:'loading', elkCompleted:false };
      active = run;
      try {
        if (!mermaid) throw problem('无法加载本地 Mermaid 渲染资源。');
        const source = normalizeSource(node.textContent);
        // Use Mermaid's real per-graph YAML/directive parser, not a layout text match.
        run.stage = 'parse';
        const parsed = await mermaid.parse(source);
        run.requested = parsed.config?.layout === 'elk' ? 'elk' : 'dagre';
        run.stage = 'render';
        if (run.requested === 'elk') {
          registerElk(mermaid);
        }
        // A stable ID per block prevents marker/label IDs colliding across graphs.
        const { svg, bindFunctions } = await mermaid.render('mermaid-' + run.index, source, node);
        if (run.requested === 'elk' && !run.elkCompleted) throw problem('此图未运行 ELK，可能不支持该布局。');
        node.innerHTML = svg;
        bindFunctions?.(node);
        if (run.elkCompleted) node.setAttribute('data-md2pdf-mermaid-layout', 'elk');
      } catch (error) { fail(node, run, error); }
      finally { active = undefined; }
      node.setAttribute('data-processed', 'true');
    }

    await document.fonts.ready;
    // The first pass handles normal documents; GB/JJF fit during their page layout.
    if (fit) window.__md2pdfFitMermaid(width, height);
  }
  window.__md2pdfMermaidReady = false;
  render().catch(() => {
    window.__md2pdfMermaidError = 'Mermaid 图表未能完成排版。';
  }).finally(() => { window.__md2pdfMermaidReady = true; });
}
