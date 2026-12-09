import { urlMarkdownAddress } from './url-markdown.mjs';

const readFailure = '从链接打开 Markdown 失败。';
const guidance = '请确认链接可直接访问 Markdown 文件。若仍无法打开，可先下载文件，再选择「从本地打开」。';

export function openUrlMarkdownDialog({ document, anchor, openFile, reportReadFailure }) {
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
  const result = document.createElement('button');
  result.type = 'button';
  result.className = 'md-url-markdown-result';
  result.textContent = readFailure;
  const details = document.createElement('div');
  details.hidden = true;
  const advice = document.createElement('p');
  advice.textContent = guidance;
  const actions = document.createElement('div');
  actions.className = 'template-confirm-actions';
  const back = document.createElement('button');
  back.type = 'button';
  back.className = 'template-confirm-cancel';
  back.textContent = '返回';
  actions.append(back);
  details.append(advice, actions);
  function backToInput() {
    details.hidden = true;
    input.hidden = status.hidden = false;
    result.focus({preventScroll:true});
  }
  result.addEventListener('click', () => {
    input.hidden = status.hidden = true;
    details.hidden = false;
    back.focus({preventScroll:true});
  });
  back.addEventListener('click', backToInput);
  let worker, timer, busy = false, saving = false;
  function stop() {
    worker?.terminate();
    worker = undefined;
    clearTimeout(timer);
  }
  function showError(message, readFailed = false) {
    stop();
    if (!dialog.open) return;
    busy = saving = input.readOnly = false;
    input.removeAttribute('aria-busy');
    input.setAttribute('aria-invalid', 'true');
    status.replaceChildren(readFailed ? result : message);
    status.hidden = false;
    if (readFailed) reportReadFailure?.(readFailure);
    input.focus({preventScroll:true});
  }
  function clearError() {
    status.hidden = true;
    status.textContent = '';
    input.removeAttribute('aria-invalid');
  }
  function showReadFailure() { showError(readFailure, true); }
  function start() {
    if (busy) return;
    clearError();
    let url;
    try { url = urlMarkdownAddress(input.value); }
    catch (error) { showError(error.message); return; }
    try { worker = new Worker(new URL('./url-markdown-worker.mjs', import.meta.url), { type:'module' }); }
    catch { showReadFailure(); return; }
    busy = input.readOnly = true;
    input.setAttribute('aria-busy', 'true');
    timer = setTimeout(showReadFailure, 12000);
    worker.onerror = showReadFailure;
    worker.onmessage = async ({ data }) => {
      stop();
      if (!dialog.open) return;
      if (data.readFailed) { showReadFailure(); return; }
      if (data.error) { showError(data.error); return; }
      saving = true;
      try {
        await openFile(data.file);
        dialog.close();
      } catch {
        showError('无法保存导入的草稿，请重试。当前草稿没有被替换。');
      }
    };
    try { worker.postMessage(url.href); }
    catch { showReadFailure(); }
  }
  input.addEventListener('input', clearError);
  input.addEventListener('keydown', event => {
    if (event.key === 'Enter' && !event.isComposing) { event.preventDefault(); start(); }
  });
  dialog.addEventListener('cancel', event => {
    if (!details.hidden) { event.preventDefault(); backToInput(); }
    else if (saving) event.preventDefault();
  });
  const outside = event => {
    if (event.target !== dialog) return false;
    const {left, right, top, bottom} = dialog.getBoundingClientRect();
    return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom;
  };
  let pointerOutside = false;
  dialog.addEventListener('pointerdown', event => { pointerOutside = outside(event); });
  dialog.addEventListener('click', event => { if (!saving && pointerOutside && outside(event)) dialog.close(); });
  dialog.addEventListener('close', () => { stop(); dialog.remove(); if (anchor?.isConnected) anchor.focus({preventScroll:true}); }, {once:true});
  dialog.append(input, status, details);
  document.body.append(dialog);
  dialog.showModal();
}
