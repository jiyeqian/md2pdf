import { urlMarkdownAddress, urlMarkdownFailures } from './url-markdown.mjs';

export function openUrlMarkdownDialog({ document, anchor, openFile, reportFailure }) {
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
  const details = document.createElement('div');
  details.hidden = true;
  const advice = document.createElement('p');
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
  function showError(key) {
    stop();
    if (!dialog.open) return;
    busy = saving = input.readOnly = false;
    input.removeAttribute('aria-busy');
    input.setAttribute('aria-invalid', 'true');
    const {text, guidance} = urlMarkdownFailures[key];
    result.textContent = text;
    advice.textContent = guidance;
    status.replaceChildren(result);
    status.hidden = false;
    reportFailure?.(key, text);
    input.focus({preventScroll:true});
  }
  function clearError() {
    status.hidden = true;
    status.textContent = '';
    input.removeAttribute('aria-invalid');
  }
  function showReadFailure() { showError('url-markdown:read'); }
  function start() {
    if (busy) return;
    clearError();
    let url;
    try { url = urlMarkdownAddress(input.value); }
    catch { showReadFailure(); return; }
    try { worker = new Worker(new URL('./url-markdown-worker.mjs', import.meta.url), { type:'module' }); }
    catch { showReadFailure(); return; }
    busy = input.readOnly = true;
    input.setAttribute('aria-busy', 'true');
    timer = setTimeout(showReadFailure, 12000);
    worker.onerror = showReadFailure;
    worker.onmessage = async ({ data }) => {
      stop();
      if (!dialog.open) return;
      if (!data?.file) {
        showError(data?.failure === 'url-markdown:size' ? data.failure : 'url-markdown:read');
        return;
      }
      saving = true;
      try {
        await openFile(data.file);
        dialog.close();
      } catch {
        showError('url-markdown:save');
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
