import { urlMarkdownAddress } from './url-markdown.mjs';

export function openUrlMarkdownDialog({ document, anchor, openFile }) {
  const dialog = document.createElement('dialog');
  dialog.className = 'template-confirm md-url-markdown';
  dialog.setAttribute('aria-labelledby', 'md-url-markdown-title');
  const heading = document.createElement('p');
  heading.id = 'md-url-markdown-title';
  heading.textContent = '从链接打开';
  const label = document.createElement('label');
  label.className = 'md-url-markdown-label';
  label.textContent = '公开的 Markdown 直链';
  const input = document.createElement('input');
  input.type = 'url';
  input.autofocus = true;
  input.placeholder = 'https://…/document.md';
  input.autocomplete = 'off';
  input.spellcheck = false;
  label.append(input);
  const status = document.createElement('p');
  status.className = 'md-url-markdown-status';
  status.setAttribute('role', 'status');
  const actions = document.createElement('div');
  actions.className = 'template-confirm-actions';
  const button = (text, className) => {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = className;
    button.textContent = text;
    return button;
  };
  const cancel = button('取消', 'template-confirm-cancel');
  const submit = button('打开', 'primary');
  actions.append(cancel, submit);
  let worker, timer, busy = false;
  function stop() {
    worker?.terminate();
    worker = undefined;
    clearTimeout(timer);
  }
  function showError(message) {
    stop();
    if (!dialog.open) return;
    busy = false;
    cancel.disabled = input.disabled = submit.disabled = false;
    status.textContent = message;
    input.focus();
  }
  function start() {
    if (busy) return;
    let url;
    try { url = urlMarkdownAddress(input.value); }
    catch (error) { showError(error.message); return; }
    try { worker = new Worker(new URL('./url-markdown-worker.mjs', import.meta.url), { type:'module' }); }
    catch { showError('浏览器无法读取链接，请先下载再从本地打开。'); return; }
    busy = true;
    status.textContent = '正在读取…';
    input.disabled = submit.disabled = true;
    cancel.focus();
    timer = setTimeout(() => showError('读取超时，请重试，或先下载再从本地打开。'), 12000);
    worker.onerror = () => showError('浏览器无法读取链接，请先下载再从本地打开。');
    worker.onmessage = async ({ data }) => {
      stop();
      if (!dialog.open) return;
      if (data.error) { showError(data.error); return; }
      cancel.disabled = true;
      try {
        await openFile(data.file);
        dialog.close();
      } catch {
        showError('无法保存导入的草稿，请重试。当前草稿没有被替换。');
      }
    };
    worker.postMessage(url.href);
  }
  cancel.addEventListener('click', () => dialog.close());
  submit.addEventListener('click', start);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); start(); }
  });
  dialog.addEventListener('cancel', event => { if (cancel.disabled) event.preventDefault(); });
  dialog.addEventListener('close', () => { stop(); dialog.remove(); if (anchor?.isConnected) anchor.focus({preventScroll:true}); }, {once:true});
  dialog.append(heading, label, status, actions);
  document.body.append(dialog);
  dialog.showModal();
}
