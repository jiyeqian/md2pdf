import { enhancePreview } from './preview.mjs';
const DOC_CSP = "default-src 'none'; script-src 'unsafe-inline' data:; style-src 'unsafe-inline'; img-src data:; font-src data:; connect-src 'none'; base-uri 'none'; form-action 'none'; frame-src 'none'";
export function prepareWebDocument(html, { scripts, logoUrl, logoData, preview = false, type = 'general' }) {
  // Only DOT needs private Blob Workers and WebAssembly. No general JS eval or
  // network access is enabled, and ordinary documents keep the original policy.
  const dot = html.includes('/vendor/graphviz/graphviz-worker.min.js"></script>');
  const csp = dot ? DOC_CSP.replace("script-src 'unsafe-inline' data:", "script-src 'unsafe-inline' 'wasm-unsafe-eval' data:") + '; worker-src blob:' : DOC_CSP;
  for (const [url, data] of scripts) {
    html = html.replaceAll(`<script src="${url}"></script>`, () => `<script src="${data}"></script>`);
    html = html.replaceAll(`<script src="${url}" id="MathJax-script"></script>`, () => `<script id="MathJax-script" src="${data}"></script>`);
  }
  if (logoUrl) html = html.replaceAll(logoUrl, logoData);
  html = html.replace('<meta charset="utf-8">', `<meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="${csp}"><meta name="referrer" content="no-referrer">`);
  return preview ? enhancePreview(html, type) : html;
}
