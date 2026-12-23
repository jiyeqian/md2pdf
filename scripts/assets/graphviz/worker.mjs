import { Graphviz } from '@hpcc-js/wasm-graphviz';

// The compiled WASM is embedded; deny network I/O from this disposable worker.
// No host files, user files, images or other Graphviz options are supplied.
globalThis.fetch = () => Promise.reject(new Error('Graphviz worker is local-only'));
globalThis.XMLHttpRequest = undefined;

self.onmessage = async ({ data }) => {
  let graphviz;
  try {
    if (typeof OffscreenCanvas !== 'function') throw new Error('OffscreenCanvas unavailable');
    graphviz = await Graphviz.load();
  } catch {
    self.postMessage({ error: 'load' });
    return;
  }
  try {
    const svg = graphviz.layout(data, 'svg', 'dot');
    if (typeof svg !== 'string' || !svg.length) self.postMessage({ error: 'syntax' });
    else if (svg.length > 1024 * 1024 || new TextEncoder().encode(svg).length > 1024 * 1024) self.postMessage({ error: 'output-size' });
    else self.postMessage({ svg, version: graphviz.version() });
  } catch { self.postMessage({ error: 'syntax' }); }
};
