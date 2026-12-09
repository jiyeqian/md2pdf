/* WebApp 共用安装与缓存；主屏模式按需适配视口和文件分享。 */
import { bindAppUpdates } from './manual-update.mjs';

(() => {
  const root = document.documentElement;
  const display = window.matchMedia('(display-mode: standalone)');
  const standalone = () => display.matches || navigator.standalone === true;
  let frame = 0, fileDialog;
  function measure() {
    frame = 0;
    if (!standalone()) return;
    const view = window.visualViewport;
    root.style.setProperty('--app-view-height', (view?.height || innerHeight) + 'px');
    root.style.setProperty('--app-view-top', (view?.offsetTop || 0) + 'px');
  }
  function schedule() { if (!frame) frame = requestAnimationFrame(measure); }
  function updateMode() {
    root.classList.toggle('app-standalone', standalone());
    if (standalone()) {
      document.querySelector('meta[name="viewport"]').content = 'width=device-width,initial-scale=1,viewport-fit=cover';
      measure();
    }
  }
  function resume() {
    if (!standalone() || document.visibilityState === 'hidden') return;
    measure();
    window.mdEditor?.requestMeasure();
    window.dispatchEvent(new Event('resize'));
  }
  function offerFile(file) {
    const document = window.mdWorkspaceHosts?.activeDocument() || window.document || globalThis.document;
    // 分享需要安全上下文和一次新点击；PDF 异步生成后不能依赖最初点击的激活状态。
    if (!standalone() || !window.isSecureContext || typeof navigator.share !== 'function'
      || typeof navigator.canShare !== 'function') return false;
    try { if (!navigator.canShare({ files: [file] })) return false; }
    catch { return false; }
    if (fileDialog) fileDialog.close();
    const dialog = document.createElement('dialog');
    fileDialog = dialog;
    dialog.className = 'template-confirm';
    dialog.setAttribute('aria-label', '保存或分享文件');
    const name = document.createElement('p');
    name.className = 'app-file-name';
    // Start on the filename, not an action; keep the buttons' keyboard focus outlines.
    name.tabIndex = -1;
    name.autofocus = true;
    name.textContent = file.name;
    const status = document.createElement('p');
    status.setAttribute('role', 'status');
    const actions = document.createElement('div');
    actions.className = 'template-confirm-actions app-file-actions';
    const cancel = document.createElement('button');
    cancel.type = 'button';
    cancel.className = 'template-confirm-cancel';
    cancel.textContent = '取消';
    const save = document.createElement('a');
    const url = URL.createObjectURL(file);
    save.href = url;
    save.download = file.name;
    save.className = 'template-confirm-cancel';
    save.textContent = '下载文件';
    const share = document.createElement('button');
    share.type = 'button';
    share.className = 'primary';
    share.textContent = '分享…';
    cancel.addEventListener('click', () => dialog.close());
    share.addEventListener('click', async () => {
      share.disabled = true;
      status.replaceChildren();
      try {
        await navigator.share({ files: [file], title: file.name });
        if (dialog.open) dialog.close();
      } catch (error) {
        if (error?.name !== 'AbortError' && dialog.open) {
          if (file.type === 'application/pdf') window.mdStatus?.operation?.('pdf-share', {node:status});
          else status.textContent = '分享未完成，可以选择下载文件。';
        }
      } finally { share.disabled = false; }
    });
    dialog.addEventListener('close', () => {
      setTimeout(() => URL.revokeObjectURL(url), 10000);
      if (fileDialog === dialog) fileDialog = null;
      dialog.remove();
    }, { once: true });
    actions.append(cancel, save, share);
    dialog.append(name, status, actions);
    document.body.append(dialog);
    dialog.showModal();
    if (document.activeElement !== name) name.focus({ preventScroll: true });
    return true;
  }
  if (!window.__MD2PDF_STATIC_BASE__) bindAppUpdates({
    script:'/service-worker.js', scope:'/', statusType:'APP_STATUS',
  });
  window.mdAppShell = { standalone, offerFile };
  display.addEventListener?.('change', updateMode);
  window.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('resize', schedule);
  window.visualViewport?.addEventListener('scroll', schedule);
  window.addEventListener('pageshow', resume);
  document.addEventListener('visibilitychange', resume);
  updateMode();
})();
