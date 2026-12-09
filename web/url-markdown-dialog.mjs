import { urlMarkdownAddress } from './url-markdown.mjs';

export function openUrlMarkdownDialog({ document, anchor, openFile }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'template-confirm md-url-markdown';
  dialog.setAttribute('aria-label', '从链接打开');
  const input = document.createElement('input');
  input.type = 'url';
  input.autofocus = true;
  input.placeholder = '粘贴 Markdown 链接，按回车打开';
  input.setAttribute('aria-label', 'Markdown 链接');
  input.enterKeyHint = 'go';
  input.autocomplete = 'off';
  input.spellcheck = false;
  const status = document.createElement('p');
  status.className = 'md-url-markdown-status';
  status.setAttribute('role', 'alert');
  status.hidden = true;
  let worker, timer, busy = false, saving = false;
  function stop() {
    worker?.terminate();
    worker = undefined;
    clearTimeout(timer);
  }
  function showError(message) {
    stop();
    if (!dialog.open) return;
    busy = saving = input.readOnly = false;
    input.removeAttribute('aria-busy');
    input.setAttribute('aria-invalid', 'true');
    status.textContent = message;
    status.hidden = false;
    input.focus({preventScroll:true});
  }
  function clearError() {
    status.hidden = true;
    status.textContent = '';
    input.removeAttribute('aria-invalid');
  }
  function start() {
    if (busy) return;
    clearError();
    let url;
    try { url = urlMarkdownAddress(input.value); }
    catch (error) { showError(error.message); return; }
    try { worker = new Worker(new URL('./url-markdown-worker.mjs', import.meta.url), { type:'module' }); }
    catch { showError('浏览器无法读取链接，请先下载再从本地打开。'); return; }
    busy = input.readOnly = true;
    input.setAttribute('aria-busy', 'true');
    timer = setTimeout(() => showError('读取超时，请重试，或先下载再从本地打开。'), 12000);
    worker.onerror = () => showError('浏览器无法读取链接，请先下载再从本地打开。');
    worker.onmessage = async ({ data }) => {
      stop();
      if (!dialog.open) return;
      if (data.error) { showError(data.error); return; }
      saving = true;
      try {
        await openFile(data.file);
        dialog.close();
      } catch {
        showError('无法保存导入的草稿，请重试。当前草稿没有被替换。');
      }
    };
    worker.postMessage(url.href);
  }
  input.addEventListener('input', clearError);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); start(); }
  });
  dialog.addEventListener('cancel', event => { if (saving) event.preventDefault(); });
  const outside = event => {
    if (event.target !== dialog) return false;
    const {left, right, top, bottom} = dialog.getBoundingClientRect();
    return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
  };
  let pointerOutside = false;
  dialog.addEventListener('pointerdown', event => { pointerOutside = outside(event); });
  dialog.addEventListener('click', event => { if (!saving && pointerOutside && outside(event)) dialog.close(); });
  dialog.addEventListener('close', () => { stop(); dialog.remove(); if (anchor?.isConnected) anchor.focus({preventScroll:true}); }, {once:true});
  dialog.append(input, status);
  document.body.append(dialog);
  dialog.showModal();
}
