export const MAX_URL_MARKDOWN_BYTES = 2 * 1024 * 1024;
const markdownExtension = /\.(?:md|markdown|mdown)$/i;
const markdownType = /^(?:text\/(?:markdown|x-markdown)|application\/markdown)$/;
const invalidLink = '请输入公开的 HTTPS Markdown 直链。';
const htmlError = '链接返回的是网页，请复制 Markdown 的 Raw／原始文件链接。';
const typeError = '此入口只支持 Markdown 文档，请提供 .md 直链。';
const sizeError = '文档超过 2 MiB，请先下载，再从本地打开。';

export const urlMarkdownFailures = Object.freeze({
  'url-markdown:read': Object.freeze({
    text:'从链接打开 Markdown 失败。',
    guidance:'请确认链接可直接访问 Markdown 文件。若仍无法打开，可先下载文件，再选择「从本地打开」。'
  }),
  'url-markdown:size': Object.freeze({
    text:'文件超过 2 MiB。',
    guidance:'请先下载 Markdown 文件，再选择「从本地打开」。'
  }),
  'url-markdown:save': Object.freeze({
    text:'导入的草稿未保存。',
    guidance:'当前草稿未被替换，请重试。'
  })
});

export class UrlMarkdownSizeError extends Error {
  constructor() { super(sizeError); }
}

export function urlMarkdownAddress(value) {
  let url;
  try { url = new URL(value.trim()); } catch { throw new Error(invalidLink); }
  const host = url.hostname.replace(/\.$/, '').toLowerCase();
  if (url.protocol !== 'https:' || url.username || url.password ||
      (url.port && url.port !== '443') || !host.includes('.') ||
      /^\d+(?:\.\d+){3}$|^\[|(?:^|\.)(?:localhost|local|internal|test|invalid|onion|home\.arpa)$/.test(host)) throw new Error(invalidLink);
  url.hash = '';
  return url;
}

function markdownName(url) {
  const name = url.pathname.split('/').at(-1);
  try { return decodeURIComponent(name).replace(/[\x00-\x1f\x7f/\\]/g, '_').slice(0, 180); }
  catch { return ''; }
}

export async function readUrlMarkdown(value, fetcher = fetch) {
  const url = urlMarkdownAddress(value);
  let response;
  try {
    response = await fetcher(url.href, { credentials:'omit', mode:'cors', referrerPolicy:'no-referrer', redirect:'error', cache:'no-store' });
  } catch {
    throw new Error('无法读取链接。来源可能限制跨站访问或使用了跳转，请复制最终直链，或先下载再从本地打开。');
  }
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    throw new Error(`链接读取失败（HTTP ${response.status}）。请检查这是可公开访问的直链。`);
  }
  const type = (response.headers.get('content-type') || '').split(';')[0].trim().toLowerCase();
  const name = markdownName(url);
  if (type === 'text/html' || type === 'application/xhtml+xml') {
    await response.body?.cancel().catch(() => {});
    throw new Error(htmlError);
  }
  const genericText = ['', 'text/plain', 'application/octet-stream'].includes(type);
  const supported = markdownType.test(type) || (genericText && markdownExtension.test(name));
  // Raw code hosts often label HTML files text/plain; diagnose them as pages, never import them.
  if (!supported && !(genericText && /\.html?$/i.test(name))) {
    await response.body?.cancel().catch(() => {});
    throw new Error(typeError);
  }
  if (Number(response.headers.get('content-length')) > MAX_URL_MARKDOWN_BYTES) {
    await response.body?.cancel().catch(() => {});
    throw new UrlMarkdownSizeError();
  }
  if (!response.body) throw new Error('链接没有返回正文。');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal:true});
  let bytes = 0, text = '';
  try {
    for (;;) {
      const {done, value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_URL_MARKDOWN_BYTES) throw new UrlMarkdownSizeError();
      text += decoder.decode(value, {stream:true});
    }
    text += decoder.decode();
  } catch (error) {
    await reader.cancel().catch(() => {});
    if (error instanceof UrlMarkdownSizeError) throw error;
    throw new Error('无法读取 UTF-8 Markdown 正文。请确认文件编码，或先下载再从本地打开。');
  } finally { reader.releaseLock(); }
  const start = text.trimStart().replace(/^(?:<!--[\s\S]*?-->\s*)+/, '');
  if (!text.trim()) throw new Error('链接没有返回正文。');
  if (/^(?:<!doctype\s+html\b|<(?:html|head|body)(?:\s|>))/i.test(start)) throw new Error(htmlError);
  if (!supported || /[\x00-\x08\x0e-\x1f\x7f]/.test(text) ||
      /^(?:%PDF-|PK\x03\x04|<\?xml\b|<svg(?:\s|>))/i.test(start)) throw new Error(typeError);
  if (/^[\[{]/.test(start)) {
    let json;
    try { json = JSON.parse(text); } catch {}
    if (json && typeof json === 'object') throw new Error(typeError);
  }
  return {text, filename: markdownExtension.test(name) ? name : '链接导入.md'};
}
