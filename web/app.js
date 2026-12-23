'use strict';

const appFetch = (...args) => window.__MD2PDF_STATIC_BASE__ ? import('./runtime-request.mjs').then(runtime => runtime.appFetch(...args)) : fetch(...args);

// md2pdf 在线工作台前端。
// 选项策略来自 GET /api/policy（src/web-options.mjs 的 webPolicyDocument），
// 自动预览通过 /api/preview 一次识别并渲染；显式模板使用 /api/render。
// 控件按「生效类型」显示/隐藏：不可用的选项被隐藏并清除，避免把不兼容的旧设置发给服务端。

const editor = document.querySelector('#markdown');
const form = document.querySelector('#options');
const preview = document.querySelector('#preview');
const statusEl = document.querySelector('#status');
const download = document.querySelector('#download');
const countEl = document.querySelector('#count');
const emptyPreview = document.querySelector('#empty-preview');
const topExamplesLink = document.querySelector('#examples-link-top');
const currentTemplateEl = document.querySelector('#current-template');
function postPreview(data) {
  if (window.mdWorkspaceHosts) window.mdWorkspaceHosts.postPreview(data);
  else preview.contentWindow?.postMessage(data, '*');
}
function workspaceQuery(selector) { return window.mdWorkspaceHosts?.query(selector) || document.querySelector(selector); }
function onWorkspaceDOM(type, listener, options) {
  if (window.mdWorkspaceHosts) window.mdWorkspaceHosts.on(type, listener, options);
  else document.addEventListener(type, listener, options);
}
function trackUsage(event, properties) {
  try { window.md2pdfAnalytics?.track(event, properties); } catch { /* 统计不得影响文档操作。 */ }
}
let previewTelemetry;
function finishPreviewTelemetry(success) {
  const sample = previewTelemetry;
  if (!sample || sample.revision !== revision) return;
  previewTelemetry = null;
  const ms = Math.max(0, Date.now() - sample.started);
  trackUsage('preview_finished', {
    success, duration: ms < 1000 ? 'lt1s' : ms < 3000 ? '1to3s' : ms < 10000 ? '3to10s' : ms < 30000 ? '10to30s' : 'gte30s',
    length: sample.length, template: sample.template,
  });
}

const DRAFT_KEY = 'md2pdf:draft';
const STARTUP_DRAFT_KEY = 'md2pdf:startup-draft';
const HANDOFF_KEY = 'md2pdf:handoff';
let localDrafts = null;
let applyingDraft = false;
let startupEdited = false;
let draftComposition = null, finishComposingStartup;
let previewMode = 'paged';
const CONTROL_ORDER = ['type', 'theme', 'landscape', 'toc', 'numbering', 'fontSize', 'margin', 'lineHeight'];

// ---------- 选项模型：范围滑块 + 「标题编号」合并菜单 ----------
// 范围控件（字号 / 边距 / 行距）：number 输入是唯一取值来源，range 仅是同一取值的快捷输入。
// 空字符串 = 跟随文档（省略该项，交给模板默认）——未显式操作时绝不写入隐式覆盖。
const RANGE_CONTROLS = ['fontSize', 'margin', 'lineHeight'];
// 后端未提供元数据时的兜底范围（与 src/web-options.mjs 的默认值保持一致；行距正文默认 1.9）。
const RANGE_FALLBACK = {
  fontSize: { min: 8, max: 24, step: 0.5, defaultValue: 10.5 },
  margin: { min: 10, max: 40, step: 1, defaultValue: 20 },
  lineHeight: { min: 1, max: 2.5, step: 0.05, defaultValue: 1.9 },
};
const HEADING_SCHEMES = ['arabic', 'cjk', 'chapter'];
const HEADING_SCHEME_LABELS = { arabic: '数字编号', cjk: '中文编号', chapter: '章节编号' };
// 范围控件的单位与无障碍标签：触发器默认「跟随文档」，显式值形如「12 pt / 25 mm / 2.1 倍」。
const RANGE_META = {
  fontSize: { unit: 'pt', label: '字号' },
  margin: { unit: 'mm', label: '页边距' },
  lineHeight: { unit: '倍', label: '行距' },
};

function isRangeControl(name) { return RANGE_CONTROLS.includes(name); }

// 解析某范围控件的可用区间与模板默认值；后端元数据缺失时回退到兜底范围。
function resolveRange(name, control) {
  const fallback = RANGE_FALLBACK[name] || { min: 0, max: 1, step: 0.1, defaultValue: 0 };
  const num = value => { if (value === null || value === undefined || value === '') return undefined; const n = Number(value); return Number.isFinite(n) ? n : undefined; };
  return {
    min: num(control && control.min) ?? fallback.min,
    max: num(control && control.max) ?? fallback.max,
    step: num(control && control.step) ?? fallback.step,
    defaultValue: num(control && control.defaultValue) ?? num(control && control.fixedValue) ?? fallback.defaultValue,
  };
}

// 范围取值的归一化：空 = 跟随文档（不发送）；其余必须是有限正数。
function rangeOptionValue(name, raw) {
  if (raw === '' || raw == null) return undefined;
  const n = Number(raw);
  if (!Number.isFinite(n) || n <= 0) return undefined;
  return n;
}

// 控件的允许取值：null = 整组不可用；undefined = 任意合法值；数组 = 允许集合。
function allowedControlValues(control) {
  if (!control || control.available === false) return null;
  return Array.isArray(control.values) ? control.values : undefined;
}

// 「标题编号」菜单项：把 numbering + numberScheme 两个旧控件收敛成一个选择。
// 跟随文档 = 省略两项；不编号 = numbering none；自动编号 = numbering auto（省略方案）；
// force 的三种方案分别对应 arabic / cjk / chapter，并按当前类型能力过滤。
function headingChoices(controls = {}) {
  const entries = [['', '跟随文档']];
  const numbering = allowedControlValues(controls.numbering);
  if (numbering === null) return entries;
  const schemes = allowedControlValues(controls.numberScheme);
  const has = (list, value) => list === undefined || list.includes(value);
  if (has(numbering, 'none')) entries.push(['none', '不加编号']);
  if (has(numbering, 'auto')) entries.push(['auto', '自动编号']);
  if (has(numbering, 'force') && schemes !== null) {
    for (const scheme of HEADING_SCHEMES) if (has(schemes, scheme)) entries.push(['force:' + scheme, HEADING_SCHEME_LABELS[scheme]]);
  }
  return entries;
}

// 菜单值 → {numbering, numberScheme}（省略未选中的维度）。
function decodeHeadingToken(token) {
  const value = String(token || '');
  if (value === 'none' || value === 'auto') return { numbering: value };
  const [numbering, scheme] = value.split(':');
  if (numbering === 'force' && HEADING_SCHEMES.includes(scheme)) return { numbering: 'force', numberScheme: scheme };
  return {};
}

// 草稿 → 菜单值：兼容旧草稿的 numbering + numberScheme 两字段，也接受已存的合并 token。
function headingDraftToken(numbering, numberScheme) {
  const value = String(numbering || '');
  if (value.startsWith('force:')) return value;
  if (value === 'none' || value === 'auto') return value;
  if (value === 'force') return 'force:' + (HEADING_SCHEMES.includes(numberScheme) ? numberScheme : 'arabic');
  return '';
}

// 发送前按当前类型能力过滤，避免把切换类型后残留的不兼容取值发给后端。
function headingOptionsFromToken(token, controls = {}) {
  const decoded = decodeHeadingToken(token);
  const out = {};
  const numbering = allowedControlValues(controls.numbering);
  if (decoded.numbering && (numbering === undefined || (Array.isArray(numbering) && numbering.includes(decoded.numbering)))) out.numbering = decoded.numbering;
  if (decoded.numberScheme) {
    const schemes = allowedControlValues(controls.numberScheme);
    if (schemes === undefined || (Array.isArray(schemes) && schemes.includes(decoded.numberScheme))) out.numberScheme = decoded.numberScheme;
  }
  return out;
}

// 合并菜单可用性：numbering 不可用（GB 锁定）时整组隐藏。
function headingAvailable(controls = {}) {
  return allowedControlValues(controls.numbering) !== null;
}

let timer = null;
let previewClock = window;
let pendingPreview = false;
let previewComposing = false;
let controller;
let revision = 0;
const previewRunSession = globalThis.crypto?.randomUUID?.() || `${Date.now()}-${Math.random().toString(36).slice(2)}`;
const previewRun = () => `${previewRunSession}:${revision}`;
let documentEpoch = 0;
const diagnosticScope = () => previewRunSession + ':doc:' + documentEpoch;
let configErrorEpoch = null;
let fontWarningEpoch = null;
let downloading = false;
let initialized = false;
let previewTimer;
let previewRevision = -1;
let previewFormatMap = [];
let previewFormatSource = '';
let previewFormatIds = new Set();
let previewFormatRestore = null;
let previewFormatCover = null;
let previewFormatCoverTimer = null;
function clearPreviewFormatCover() { clearTimeout(previewFormatCoverTimer); previewFormatCover?.remove(); previewFormatCover = null; }
window.addEventListener('resize', clearPreviewFormatCover);
document.addEventListener('md-window-layout', clearPreviewFormatCover);
let previewWait = null;

function previewVisible() {
  if (window.mdWindowMode?.preparing) return window.mdWindowMode.popup?.document.visibilityState === 'visible';
  const owner = preview?.ownerDocument || document;
  const view = owner.defaultView || window;
  if (owner.visibilityState !== 'visible' || !preview?.isConnected) return false;
  const rect = preview.getBoundingClientRect();
  return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.right > 0 && rect.top < view.innerHeight && rect.left < view.innerWidth;
}

function updatePreviewVisibility(force = false) {
  if (!previewWait || previewWait.revision !== previewRevision || previewRevision !== revision) return;
  const visible = previewVisible();
  if (visible === previewWait.visible && force !== true) return;
  previewWait.budget.setVisible(visible, Date.now());
  previewWait.visible = visible;
  postPreview({ type: 'md2pdf-visibility', revision: previewRevision, visible });
  if (visible) {
    if (previewWait.result) { completePreview(previewWait.result); return; }
    setStatus('处理公式、图表和分页…', false, previewRun());
  } else {
    setPreviewWaiting();
  }
}

function armPreviewWait(current) {
  clearTimeout(previewTimer);
  const budget = new VisibleTimeBudget(60000);
  previewWait = { revision: current, visible: false, budget };
  const tick = () => {
    if (!previewWait || previewWait.revision !== current || current !== revision) return;
    updatePreviewVisibility();
    if (!previewWait || previewWait.revision !== current) return;
    if (previewWait.budget.expired(Date.now())) {
      finishPreviewTelemetry(false);
      setStatus('排版等待超时，请修改内容或重试。', true);
      previewWait = null;
      return;
    }
    previewTimer = setTimeout(tick, 1000);
  };
  const visible = previewVisible();
  budget.setVisible(visible, Date.now());
  previewWait.visible = visible;
  postPreview({ type: 'md2pdf-visibility', revision: current, visible });
  if (!visible) setPreviewWaiting();
  previewTimer = setTimeout(tick, 1000);
}

function canStartPreview() {
  return initialized && !previewComposing && previewVisible();
}
function resumeVisiblePreview() {
  if (pendingPreview && timer === null && canStartPreview()) {
    previewClock = editor.ownerDocument.defaultView || window;
    timer = previewClock.setTimeout(renderPreview, 0);
  }
}
function pauseActivePreview() {
  if (!controller) return false;
  const abandoned = controller;
  controller = null;
  pendingPreview = true;
  abandoned.abort();
  if (previewTelemetry?.revision === revision) previewTelemetry = null;
  return true;
}
function deferHiddenRender() {
  if (controller && !previewVisible() && pauseActivePreview()) setPreviewWaiting();
}
function onPreviewVisibility(event) {
  deferHiddenRender();
  updatePreviewVisibility(['visibilitychange', 'md-window-layout', 'md-panel-host-change'].includes(event?.type));
  resumeVisiblePreview();
}
let previewResizeObserver;
function observePreviewSize() {
  previewResizeObserver?.disconnect();
  const owner = preview.ownerDocument.defaultView || window;
  if (owner.ResizeObserver) {
    previewResizeObserver = new owner.ResizeObserver(onPreviewVisibility);
    previewResizeObserver.observe(preview);
  }
}
observePreviewSize();
onWorkspaceDOM('visibilitychange', onPreviewVisibility);
onWorkspaceDOM('scroll', onPreviewVisibility, true);
window.addEventListener('resize', onPreviewVisibility);
document.addEventListener('md-window-layout', onPreviewVisibility);
document.addEventListener('md-panel-host-change', () => {
  observePreviewSize();
  const owner = editor.ownerDocument.defaultView || window;
  if (pendingPreview && owner !== previewClock) {
    try { previewClock.clearTimeout(timer); } catch { /* Its window may have navigated. */ }
    timer = null;
    previewClock = owner;
  }
  onPreviewVisibility({type:'md-panel-host-change'});
});
window.mdPreviewController = {
  state() { return { revision, previewRevision, ready: previewRevision === revision && window.__MD2PDF_PREVIEW_READY__ === true, empty: !editor.value.trim() }; },
  rehost(expectedRevision) {
    if (expectedRevision >= 0 && expectedRevision === previewRevision && previewRevision === revision) {
      window.__MD2PDF_PREVIEW_READY__ = false;
      armPreviewWait(previewRevision);
    }
  }
};
preview.addEventListener('load', () => updatePreviewVisibility(true));
window.visualViewport?.addEventListener('resize', onPreviewVisibility);
let policyDoc = null;
let currentPolicy = null;
let previewResetOptions = [];
let renderedTemplateType = '';
// 上次成功渲染：是否已有一份可用预览，以及当前配置是否无效（无效时禁止导出 PDF）。
let hasPreview = false;
let configInvalid = false;

// ---------- 浏览器会话存储（草稿与选项） ----------
function readStore(key) { try { return sessionStorage.getItem(key); } catch { return null; } }
function writeStore(key, value) { try { value == null ? sessionStorage.removeItem(key) : sessionStorage.setItem(key, value); return true; } catch { return false; } }
function readFormOptions() {
  const opts = {};
  for (const name of CONTROL_ORDER) { const field = form.elements[name]; if (field) opts[name] = field.value; }
  return opts;
}
// Independent edits in two tabs can start from the same copied mirror.
const newDraftReservationStamp = () => Array.from(crypto.getRandomValues(new Uint32Array(2)), n => n.toString(36).padStart(7,'0')).join('');
const draftChanged = (a,b) => !a || a.md !== b.md || JSON.stringify(a.opts || {}) !== JSON.stringify(b.opts || {}) || (a.templateId || '') !== (b.templateId || '') || (a.previewType || '') !== (b.previewType || '');
function saveDraft() {
  if (!editor || applyingDraft) return;
  if (!initialized && !localDrafts) {
    // Do not replace the previous session mirror until its pending edits have
    // been reconciled with IndexedDB. This snapshot belongs to a different draft.
    if (startupEdited && !writeStore(STARTUP_DRAFT_KEY, JSON.stringify({...readDraft(STARTUP_DRAFT_KEY),...captureDraft()}))) {
      reportDraft('当前修改未保存：浏览器存储额度不足或被禁用。请下载备份再刷新或离开。', true);
    }
    return;
  }
  if (localDrafts) { localDrafts.schedule(); return; }
  const previousDraft = readDraft();
  if (finishComposingStartup) return;
  const data = captureDraft();
  // A failed IndexedDB startup must not erase a recoverable versioned mirror.
  if (startupEdited) {
      const saved = writeStore(STARTUP_DRAFT_KEY, JSON.stringify({...readDraft(STARTUP_DRAFT_KEY),...data}));
      reportDraft(saved ? '草稿未保存：浏览器存储不可用或空间不足。请下载 Markdown 后再离开。' : '当前修改未保存：浏览器存储额度不足或被禁用。请下载备份再刷新或离开。', true);
      return;
  }
  if (previousDraft?.id || previousDraft?.fresh) {
    const changed = draftChanged(previousDraft,data);
    const reservation = previousDraft.reservationStamp && changed ? {
      reservationStamp:newDraftReservationStamp(),
      ...(previousDraft.fresh && previousDraft.recoveryId ? {reservationBase:previousDraft.reservationBase || previousDraft.reservationStamp} : {})
    } : {};
    const saved = writeStore(DRAFT_KEY, JSON.stringify({...previousDraft, ...data, ...reservation, dirty:previousDraft.dirty || changed}));
    reportDraft('草稿未保存：浏览器存储不可用或空间不足。请下载 Markdown 后再离开。', true);
    if (!saved) reportDraft('当前修改未保存：浏览器存储额度不足或被禁用。请下载备份再刷新或离开。', true);
    return;
  }
  const saved = writeStore(DRAFT_KEY, JSON.stringify({ ...data, savedAt: Date.now(), ...(startupEdited && {blank: !data.md.trim(), fresh: true}) }));
  if (saved) writeStore(STARTUP_DRAFT_KEY, null);
  reportDraft(saved ? '草稿已保存到此会话' :
    '当前修改未保存：浏览器存储额度不足或被禁用。请下载备份再刷新或离开。', !saved);
}
function readDraft(key = DRAFT_KEY) {
  const raw = readStore(key);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}
function captureDraft() {
  // Every save path (including a pending timer or background flush) must
  // write the same confirmed text, not the editor's live IME preedit.
  const md = draftComposition?.epoch === documentEpoch ? draftComposition.md : editor.value;
  return { md, opts: readFormOptions(), templateId: window.currentTemplateId || '', previewType: renderedTemplateType };
}
function applyDraft(record) {
  // An explicit document switch owns startup if its old IME was still
  // holding the recovery decision. Release the manager before it adopts the
  // new document, and never apply the old recovery candidate over that switch.
  if (finishComposingStartup) {
    const finishRecovery = finishComposingStartup;
    finishComposingStartup = null;
    startupEdited = true;
    finishRecovery();
  }
  const composing = !!draftComposition;
  draftComposition = null;
  previewComposing = false;
  documentEpoch++;
  readyImagePreview = null;
  clearImageStatus();
  applyDraftStatusReset();
  applyingDraft = true;
  try {
    if (composing) {
      if (window.mdEditor?.endComposition) window.mdEditor.endComposition();
      else editor.blur();
    }
    for (const name of CONTROL_ORDER) if (form.elements[name]) form.elements[name].value = '';
    window.currentTemplateId = record.templateId || '';
    renderedTemplateType = record.previewType || '';
    renderedEffective = {};
    previewResetOptions = [];
    if (policyDoc) applyPolicy(policyDoc.policy?.[record.opts?.type] || policyDoc.autoPolicy);
    applyStoredOptions(record.opts);
    editor.value = record.md;
    if (currentTemplateEl) currentTemplateEl.textContent = '';
    clearConfigErrors();
    hasPreview = false;
    preview.removeAttribute('srcdoc');
    if (emptyPreview) emptyPreview.hidden = false;
    updateOptionTriggers();
    updateCount();
    if (initialized) schedulePreview();
  } finally { applyingDraft = false; }
}
window.mdFallbackCompositionActive = () => !localDrafts && !!draftComposition;
// Keep the versioned current document and a newly opened document in
// separate session slots while IndexedDB is unavailable.
window.mdOpenFallbackDocument = (record, duringBoot = false) => {
  if (localDrafts || (!initialized && !duringBoot)) return false;
  if (startupEdited) {
    reportDraft('草稿未保存：浏览器存储不可用或空间不足。请下载 Markdown 后再离开。', true);
    return false;
  }
  const previous = readDraft();
  const current = captureDraft();
  if (!writeStore(DRAFT_KEY, JSON.stringify({...previous,...current,
      dirty: !!previous?.id && (previous.dirty || draftChanged(previous,current))}))) {
    reportDraft('当前修改未保存：浏览器存储额度不足或被禁用。请下载备份再刷新或离开。', true);
    return false;
  }
  const next = {...record, opts: record.opts || {}, blank: !record.md.trim(), fresh:true, isolated:true};
  if (!writeStore(STARTUP_DRAFT_KEY, JSON.stringify(next))) {
    reportDraft('当前修改未保存：浏览器存储额度不足或被禁用。请下载备份再刷新或离开。', true);
    return false;
  }
  startupEdited = true;
  revision++;
  applyDraft(next);
  return true;
};
window.mdCreateBlank = async () => {
  if (localDrafts) await localDrafts.createBlank();
  else if (!window.mdOpenFallbackDocument({ md: '', opts: {} })) throw new Error('草稿未保存，请先下载备份。');
  window.mdEditor?.focus();
};
function applyDraftStatusReset() {
  window.mdStatus?.set('preview', 'export', '');
  reportPreviewFonts();
  for (const group of ['layout-diagnostics', 'export-options']) window.mdStatus?.set('preview', group, '');
  for (const group of ['images', 'reference', 'doi', 'doi-pending']) window.mdStatus?.set('editor', group, '');
}
function reportDraft(message, error) {
  if (window.mdStatus) {
    window.mdStatus.set('editor', 'draft', message, {
      level: error ? 'error' : 'info', baseline: true
    });
    return;
  }
  const node = workspaceQuery('#draft-save-status');
  if (node) { node.textContent = message; node.dataset.error = String(!!error); }
}
function readHandoff() {
  const raw = readStore(HANDOFF_KEY);
  if (!raw) return null;
  try { return JSON.parse(raw); } catch { return null; }
}

function setStatus(message, error = false, run, {detailsText, hideSummary, level = error ? 'error' : 'info'} = {}) {
  if (window.mdStatus) {
    window.mdStatus.set('preview', 'layout', message, {
      level, baseline: true, run, detailsText, hideSummary
    });
    return;
  }
  if (statusEl) { statusEl.textContent = message; statusEl.dataset.error = String(error); }
}
function setPreviewWaiting() {
  setStatus('等待显示预览区…', false, previewRun(), {detailsText:'预览区可见后自动排版。'});
}
function setPreviewFailure(cause) {
  const reason = typeof cause === 'string' ? (window.mdMessages?.formatText?.(cause) ?? cause) : '';
  const detailsText = '预览排版失败，请检查文档后重试。' + (reason ? ' ' + reason : '');
  setStatus('预览排版失败。', true, undefined, {detailsText, hideSummary:true});
}
function setExportStatus(message, level = 'info') {
  if (!window.mdStatus) return setStatus(message, level === 'error');
  window.mdStatus.set('preview', 'export', message, {level});
}
function reportDocument(message, error = false) {
  const level = error ? 'error' : 'success';
  window.mdStatus?.set('editor', 'document', message, {level, category:'templates'});
}
function reportPreviewFonts(fonts = [], confirmed = false) {
  if (fonts.length) fontWarningEpoch = documentEpoch;
  else if (confirmed && fontWarningEpoch === documentEpoch) {
    window.mdMessages?.resolve('preview', 'preview:fonts', diagnosticScope());
    fontWarningEpoch = null;
  }
  window.mdStatus?.set('preview', 'fonts', fonts.length ? '预览使用替代字体。' : '', {
    level:'warning', baseline:true, run:diagnosticScope(),
    hideSummary:true, detailsText:fonts.length ? '未能加载字体 ' + fonts.join('、') + '，查看' : '',
    href:'./gb-fonts.html', linkText:'字体配置说明'
  });
}

// ---------- 预览底栏的配置诊断 ----------
function jumpToLine(line) {
  const api = window.mdEditor;
  if (api && typeof api.goToLine === 'function') { try { api.goToLine(line); } catch { /* 忽略 */ } }
  if (api && typeof api.focus === 'function') { try { api.focus(); } catch { /* 忽略 */ } }
}

function clearConfigErrors(recovered = false) {
  if (recovered && configErrorEpoch === documentEpoch) {
    window.mdMessages?.resolve('preview', 'preview:config', diagnosticScope());
    configErrorEpoch = null;
  }
  configInvalid = false;
  window.mdStatus?.set('preview', 'config', '');
  updateCount();
}

function showConfigErrors(errors, hadPreview = hasPreview) {
  configErrorEpoch = documentEpoch;
  configInvalid = true;
  const scope = diagnosticScope();
  const currentRevision = revision;
  const issues = errors.filter(item => item && typeof item === 'object');
  const message = '配置无效 · ' + issues.length + ' 项' + (hadPreview ? ' · 显示上次成功预览' : '');
  window.mdStatus?.set('preview', 'config', message, {
    level:'error', rank:5, run:scope, renderDetails(container, close) {
      if (scope !== diagnosticScope() || currentRevision !== revision) return;
      const doc = container.ownerDocument;
      const list = doc.createElement('ul');
      list.className = 'config-errors-list';
      for (const issue of issues) {
        const row = doc.createElement('li');
        if (Number.isSafeInteger(issue.line) && issue.line > 0) {
          const button = doc.createElement('button');
          button.type = 'button';
          button.className = 'config-error-jump';
          button.textContent = '第 ' + issue.line + ' 行';
          button.addEventListener('click', () => {
            if (scope !== diagnosticScope() || currentRevision !== revision) return;
            close({ restoreFocus:false });
            if (doc !== document) window.focus();
            if (document.querySelector('#md-messages-panel:not([hidden])')) document.querySelector('#editor-link-top')?.click();
            jumpToLine(issue.line);
          });
          row.append(button);
        }
        const detail = doc.createElement('span');
        detail.textContent = String(issue.message || '配置无效');
        row.append(detail);
        list.append(row);
      }
      container.append(list);
    }
  });
  updateCount();
}

const layoutDiagnosticGroups = [
  ['layout-bibliography', ['missing-bibliography','gb-missing-bibliography']],
  ['layout-toc', ['gb-missing-toc']],
  ['layout-legacy-bibliography', ['legacy-bibliography']],
  ['layout-gb-structure', ['gb-section-title','gb-appendix-subtitle','gb-section-order']],
  ['layout-gb-markup', ['gb-section-invalid']],
  ['layout-author', ['author-unit-hidden']]
];
const layoutDocumentScope = () => localDrafts?.current() ? 'layout-doc:' + localDrafts.current() : diagnosticScope();
function reportLayoutWarnings(result) {
  const status = window.mdStatus, messages = window.mdMessages;
  if (!status?.operationDetails) return;
  const scope = layoutDocumentScope(), currentRevision = revision;
  const warnings = Array.isArray(result.layoutDiagnostics) ? result.layoutDiagnostics : [];
  const authors = Array.isArray(result.authorDiagnostics) ? result.authorDiagnostics : [];
  const legacy = warnings.filter(issue => issue.code === 'legacy-bibliography');
  const missingReferences = warnings.some(issue => ['missing-bibliography','gb-missing-bibliography'].includes(issue.code));
  const active = [];
  for (const [id,codes] of layoutDiagnosticGroups) {
    let issues = id === 'layout-author' ? authors : warnings.filter(issue => codes.includes(issue.code));
    if (id === 'layout-legacy-bibliography' && missingReferences) issues = [];
    const entry = status.operationDetails(id);
    if (!issues.length) { messages?.resolve?.('preview', entry.key, scope); continue; }
    const guidance = entry.guidance;
    active.push({entry, issues:id === 'layout-bibliography' ? [...issues,...legacy] : issues, guidance});
    messages?.publish({...entry, run:scope, once:true});
  }
  status.set('preview', 'layout-diagnostics', active.length > 1 ? '排版有 ' + active.length + ' 类警告。' : active[0]?.entry.text || '', {
    level:'warning', history:false, hideSummary:true, rank:2.5,
    renderDetails(container, close) {
      if (scope !== layoutDocumentScope() || currentRevision !== revision) return;
      const doc = container.ownerDocument;
      for (const {entry,issues,guidance} of active) {
        const heading = doc.createElement('h2'); heading.textContent = entry.text; container.append(heading);
        const list = doc.createElement('ul'); list.className = 'config-errors-list';
        for (const issue of issues.slice(0,50)) {
          const row = doc.createElement('li');
          if (Number.isSafeInteger(issue.line) && issue.line > 0) {
            const button = doc.createElement('button'); button.type = 'button'; button.className = 'config-error-jump';
            button.textContent = '第 ' + issue.line + ' 行';
            button.addEventListener('click', () => {
              if (scope !== layoutDocumentScope() || currentRevision !== revision) return;
              close({restoreFocus:false});
              if (doc !== document) window.focus();
              jumpToLine(issue.line);
            });
            row.append(button);
          }
          const detail = doc.createElement('span'); detail.textContent = issue.message;
          row.append(detail); list.append(row);
        }
        container.append(list);
        const help = doc.createElement('p'); help.textContent = guidance; container.append(help);
      }
    }
  });
}
const firstInvalidOption = () => [...form.elements].find(field => field.willValidate && !field.validity.valid);
function checkOptionValidity(repeat = false) {
  const valid = form.reportValidity();
  const status = window.mdStatus, entry = status?.operationDetails?.('export-options');
  if (!entry) {
    if (!valid) setStatus('请检查排版选项。', true);
    return valid;
  }
  const scope = layoutDocumentScope();
  if (valid) {
    status.set('preview', 'export-options', '');
    window.mdMessages?.resolve?.('preview', entry.key, scope);
  } else {
    status.set('preview','export-options',entry.text,{
      level:entry.level,key:entry.key,run:scope,repeat,detailsText:entry.guidance,hideSummary:true,
      renderDetails(container,close) {
        const field = scope === layoutDocumentScope() && firstInvalidOption();
        if (!field) return;
        const button = container.ownerDocument.createElement('button');
        button.type = 'button';
        button.className = 'config-error-jump';
        button.textContent = '定位无效选项';
        button.addEventListener('click', () => {
          close({restoreFocus:false});
          const focusInvalid = () => {
            const control = scope === layoutDocumentScope() && firstInvalidOption();
            if (!control) return;
            const popover = control.closest('details');
            if (popover) popover.open = true;
            if (control.ownerDocument !== document) control.ownerDocument.defaultView?.focus();
            control.focus();
            control.reportValidity();
          };
          const editorLink = document.querySelector('#md-messages-panel:not([hidden])') && document.querySelector('#editor-link-top');
          if (!editorLink) { focusInvalid(); return; }
          window.addEventListener('md2pdf-editor-view', focusInvalid, {once:true});
          editorLink.click();
        });
        container.append(button);
      }
    });
  }
  return valid;
}

function updateCount() {
  if (countEl) countEl.textContent = `${(window.mdEditor?.getLength?.() ?? editor.value.length).toLocaleString('zh-CN')} 字符`;
  download.disabled = downloading || !editor.value.trim() || configInvalid;
}

// 下载按钮加载态：只改状态属性与标签文本，保留内联 SVG 图标不被 textContent 抹除。
const downloadLabel = download ? download.querySelector('.btn-label') : null;
function setDownloadState(loading) {
  if (!download) return;
  download.dataset.state = loading ? 'loading' : 'idle';
  download.setAttribute('aria-busy', loading ? 'true' : 'false');
  if (downloadLabel) downloadLabel.textContent = loading ? '导出 PDF…' : '打印或下载 PDF';
}

// ---------- 选项策略 ----------
function controlWrap(name) { return form.querySelector('[data-control="' + name + '"]'); }

function fillSelect(select, entries, emptyLabel) {
  const previous = select.value;
  select.replaceChildren();
  if (emptyLabel !== undefined) { const option = document.createElement('option'); option.value = ''; option.textContent = emptyLabel; select.append(option); }
  for (const [value, label] of entries) { const option = document.createElement('option'); option.value = value; option.textContent = label; select.append(option); }
  const allowed = Array.from(select.options).map(option => option.value);
  select.value = allowed.includes(previous) ? previous : '';
}

function enumEntries(name, control) {
  const labels = (policyDoc && policyDoc.labels) || {};
  const values = control.values || [];
  if (name === 'theme') return values.map(value => [value, (labels.theme && labels.theme[value]) || value]);
  return values.map(value => [value, value]);
}

// 按策略调整控件：不可用 → 隐藏并清空；可用 → 恢复「跟随文档」并过滤合规取值。
function applyPolicy(policy) {
  if (!policy || !policy.controls) return;
  currentPolicy = policy;
  window.mdEffectiveTemplateType = policy.type;
  form.dataset.documentType = policy.type || '';
  if (policy.type === 'gb' || policy.type === 'jjf') {
    for (const popup of form.querySelectorAll('.toolbar-field:not([data-control="type"]) details[open]')) popup.open = false;
  }
  document.dispatchEvent(new CustomEvent('md-document-type', { detail: { type: policy.type } }));
  const controls = policy.controls;
  for (const [name, control] of Object.entries(controls)) {
    if (name === 'type') continue;
    if (name === 'numberScheme') continue; // 已合并进「标题编号」菜单，不再单独渲染
    if (name === 'numbering') { applyHeadingControl(control, controls); continue; }
    if (isRangeControl(name)) { applyRangeControl(name, control); continue; }
    const field = form.elements[name];
    const wrap = controlWrap(name);
    if (!field) continue;
    const available = control.available !== false;
    if (!available) {
      if (wrap) wrap.hidden = true;
      field.value = '';
      continue;
    }
    if (wrap) wrap.hidden = false;
    if (control.kind === 'enum' && field.tagName === 'SELECT') {
      // 空值 = 跟随文档（不发送覆盖），始终保留该选项。
      fillSelect(field, enumEntries(name, control), '跟随文档');
    } else if (control.kind === 'tri' && field.tagName === 'SELECT') {
      if (field.value === 'true') field.value = '1';
      fillSelect(field, [['false', '隐藏目录'], ['1', '一级目录'], ['2', '二级目录'], ['3', '三级目录']], '跟随文档');
    } else if (control.kind === 'number') {
      if (control.min != null) field.min = control.min;
      if (control.max != null) field.max = control.max;
      if (control.step != null) field.step = control.step;
      field.placeholder = '默认';
    }
  }
  updateOptionTriggers();
  saveDraft();
}

// 「标题编号」：按类型能力重建合并后的选项；GB 锁定则整组隐藏并清空。
function applyHeadingControl(control, controls) {
  const field = form.elements.numbering;
  const wrap = controlWrap('numbering');
  if (!field) return;
  if (!headingAvailable(controls)) {
    if (wrap) wrap.hidden = true;
    field.value = '';
    return;
  }
  if (wrap) wrap.hidden = false;
  fillSelect(field, headingChoices(controls), undefined);
}

// 范围控件：同步 min/max/step；未显式设置时仅在滑块上呈现模板默认，绝不写入 number 取值。
function applyRangeControl(name, control) {
  const field = form.elements[name];
  const wrap = controlWrap(name);
  if (!field) return;
  if (control.available === false) {
    if (wrap) wrap.hidden = true;
    const popover = wrap && wrap.querySelector('details.range-pop');
    if (popover) popover.open = false;
    field.value = '';
    const group = controlWrap(name);
    if (group) group.classList.remove('is-default');
    return;
  }
  if (wrap) wrap.hidden = false;
  const range = resolveRange(name, control);
  rangeMeta[name] = range;
  field.min = range.min; field.max = range.max; field.step = range.step; field.placeholder = '默认';
  updateRangeScale(name, range);
  const slider = rangeSlider(name);
  if (slider) { slider.min = range.min; slider.max = range.max; slider.step = range.step; }
  if (field.value === '') showRangeDefault(name, range);
  else reflectRangeValue(name, field.value);
}

const rangeMeta = {};
let renderedEffective = {};
function rangeSlider(name) { const group = controlWrap(name); return group ? group.querySelector('[data-range-slider="' + name + '"]') : null; }
function rangeScale(name) { const group = controlWrap(name); return group ? group.querySelector('[data-range-scale="' + name + '"]') : null; }
// 直尺端点：把策略区间显示在刻度条左右两侧（字号 8/24、边距 10/40、行距 1/2.5）。
function updateRangeScale(name, range) {
  const scale = rangeScale(name);
  if (!scale) return;
  const min = scale.querySelector('.ruler-label--min');
  const max = scale.querySelector('.ruler-label--max');
  if (min) min.textContent = String(range.min);
  if (max) max.textContent = String(range.max);
}
function rangeSummary(name) { const group = controlWrap(name); return group ? group.querySelector('summary.range-trigger') : null; }
function updateOrientationTrigger() {
  const field = form.elements.landscape;
  const trigger = form.querySelector('[data-orientation-toggle]');
  if (!field || !trigger) return;
  const landscape = field.value === '' ? Boolean(renderedEffective.landscape) : field.value === 'true';
  trigger.setAttribute('aria-pressed', String(landscape));
  trigger.title = landscape ? '切换为纵向排版' : '切换为横向排版';
  trigger.setAttribute('aria-label', trigger.title);
  trigger.classList.toggle('is-explicit', field.value !== '');
  trigger.disabled = currentPolicy?.controls.landscape?.available === false;
  const page = trigger.querySelector('[data-orientation-page]');
  if (page) for (const [key, value] of Object.entries(landscape ? { x: 3, y: 6, width: 18, height: 12 } : { x: 6, y: 3, width: 12, height: 18 })) page.setAttribute(key, value);
}
function updateOptionTriggers() {
  updateOrientationTrigger();
  for (const name of ['type', 'theme', 'toc', 'numbering']) {
    const wrap = controlWrap(name);
    const trigger = wrap && wrap.querySelector('[data-option-trigger]');
    const field = form.elements[name];
    if (!trigger || !field) continue;
    const option = Array.from(field.options).find(item => item.value === field.value);
    const label = { type: '模板', theme: '主题', toc: '目录', numbering: '编号' }[name];
    let text = option ? option.textContent : field.value || '跟随文档';
    if (field.value === '') {
      let effective = renderedEffective[name];
      if (name === 'type') effective = currentPolicy && currentPolicy.type;
      if (name === 'toc' && typeof effective === 'boolean') effective = effective ? `${renderedEffective.tocDepth || 1}级目录` : '关闭';
      if (effective !== undefined) text += `（当前 ${effective}）`;
    }
    trigger.title = `${label}：${text}`;
    trigger.setAttribute('aria-label', trigger.title);
    trigger.classList.toggle('is-explicit', field.value !== '');
    if (wrap.hidden) { const details = wrap.querySelector('details'); if (details) details.open = false; }
    renderOptionMenu(name);
  }
}
function renderOptionMenu(name, focusSelected = false) {
  const wrap = controlWrap(name);
  const menu = wrap && wrap.querySelector('[data-option-menu]');
  const field = form.elements[name];
  if (!menu || !field) return;
  const focused = menu.ownerDocument.activeElement;
  const activeValue = focused && focused.getAttribute('data-option-value');
  const hadFocus = menu.contains && menu.contains(focused);
  let firstButton, selectedButton, focusButton;
  menu.replaceChildren();
  for (const option of Array.from(field.options)) {
    if (option.disabled || option.hidden) continue;
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'option-choice';
    button.textContent = option.textContent;
    button.setAttribute('role', 'menuitemradio');
    button.setAttribute('aria-checked', String(option.value === field.value));
    button.setAttribute('data-option-value', option.value);
    button.tabIndex = option.value === field.value ? 0 : -1;
    button.addEventListener('click', () => {
      field.value = option.value;
      field.dispatchEvent(new Event('input', { bubbles: true }));
      field.dispatchEvent(new Event('change', { bubbles: true }));
      const details = wrap.querySelector('details');
      if (details) details.open = false;
      const trigger = wrap.querySelector('[data-option-trigger]');
      if (trigger) trigger.focus();
    });
    button.addEventListener('keydown', event => {
      const buttons = Array.from(menu.querySelectorAll('.option-choice'));
      let index = buttons.indexOf(button);
      if (event.key === 'ArrowDown') index = (index + 1) % buttons.length;
      else if (event.key === 'ArrowUp') index = (index + buttons.length - 1) % buttons.length;
      else if (event.key === 'Home') index = 0;
      else if (event.key === 'End') index = buttons.length - 1;
      else return;
      event.preventDefault();
      for (const item of buttons) item.tabIndex = -1;
      buttons[index].tabIndex = 0;
      buttons[index].focus();
    });
    menu.appendChild(button);
    firstButton ||= button;
    if (option.value === field.value) selectedButton = button;
    if ((focusSelected && option.value === field.value) || (hadFocus && option.value === activeValue)) focusButton = button;
  }
  if (!selectedButton && firstButton) {
    firstButton.tabIndex = 0;
    if (focusSelected) focusButton ||= firstButton;
  }
  if (focusButton) focusButton.focus();
}
function currentRange(name) { return rangeMeta[name] || resolveRange(name, null); }
// 紧凑触发器文案：空值 = 跟随文档；显式值带单位（12 pt / 25 mm / 2.1 倍）。
function updateRangeTrigger(name) {
  const summary = rangeSummary(name);
  if (!summary) return;
  const meta = RANGE_META[name] || { unit: '', label: name };
  const field = form.elements[name];
  const raw = field ? field.value : '';
  const text = raw === '' ? '跟随文档' : `${raw} ${meta.unit}`.trim();
  let effective = renderedEffective[name];
  if (name === 'margin') {
    const sides = ['marginTop', 'marginBottom', 'marginLeft', 'marginRight'].map(key => renderedEffective[key]);
    if (sides.every(value => value !== undefined)) effective = sides.every(value => value === sides[0]) ? sides[0] : sides.join(' / ');
  }
  summary.title = `${meta.label}：${text}${raw === '' && effective !== undefined ? `（当前 ${effective} ${meta.unit}）` : ''}`;
  summary.classList.toggle('is-explicit', raw !== '');
  const bubble = controlWrap(name).querySelector('[data-range-value="' + name + '"]');
  const slider = rangeSlider(name);
  if (bubble && slider) {
    bubble.textContent = `${slider.value} ${meta.unit}`;
    const ratio = Math.max(0, Math.min(1, (Number(slider.value) - Number(slider.min)) / (Number(slider.max) - Number(slider.min))));
    const width = slider.clientWidth || 0;
    bubble.style.left = `${(slider.offsetLeft || 0) + 4 + ratio * Math.max(0, width - 8)}px`;
  }
  summary.setAttribute('aria-label', `${meta.label}：${text}`);
}
function showRangeDefault(name, range) {
  const slider = rangeSlider(name);
  const effective = name === 'margin' ? renderedEffective.marginTop : renderedEffective[name];
  if (slider) slider.value = String(Number.isFinite(Number(effective)) ? effective : range.defaultValue);
  const group = controlWrap(name);
  if (group) group.classList.add('is-default');
  updateRangeTrigger(name);
}
function reflectRangeValue(name, value) {
  const slider = rangeSlider(name);
  if (slider && value !== '') slider.value = String(value);
  const group = controlWrap(name);
  if (group) group.classList.remove('is-default');
  updateRangeTrigger(name);
}

function applyStoredOptions(stored) {
  if (!stored) return;
  const adjusted = { ...stored };
  if (adjusted.type === 'readme') adjusted.type = 'general';
  if (adjusted.toc === 'true') adjusted.toc = '1';
  // 旧草稿存的是分开的 numbering / numberScheme，这里合并回菜单 token 后再恢复。
  if ('numbering' in adjusted || 'numberScheme' in adjusted) {
    adjusted.numbering = headingDraftToken(adjusted.numbering, adjusted.numberScheme);
    delete adjusted.numberScheme;
  }
  for (const [name, value] of Object.entries(adjusted)) {
    const field = form.elements[name];
    if (!field || typeof value !== 'string') continue;
    if (field.tagName === 'SELECT') {
      const allowed = Array.from(field.options).map(option => option.value);
      if (!allowed.includes(value)) continue;
    }
    field.value = value;
    // 显式草稿值：同步滑块并退出「默认」态（空值保持默认显示）。
    if (isRangeControl(name) && value !== '') reflectRangeValue(name, value);
  }
}

// 只收集「当前策略下可用」的取值；空值表示跟随文档，不发送。
function collectedOptions() {
  const options = {};
  const controls = (currentPolicy && currentPolicy.controls) || {};
  const available = name => {
    if (name === 'numbering') return headingAvailable(controls);
    const control = controls[name];
    return !control || control.available !== false;
  };
  for (const name of CONTROL_ORDER) {
    if (name === 'type' || !available(name)) continue;
    const field = form.elements[name];
    if (!field) continue;
    const value = field.value;
    if (value === '') continue;
    if (name === 'margin') { const n = rangeOptionValue(name, value); if (n !== undefined) { options.marginTop = options.marginBottom = options.marginLeft = options.marginRight = n; } }
    else if (name === 'fontSize' || name === 'lineHeight') { const n = rangeOptionValue(name, value); if (n !== undefined) options[name] = n; }
    else if (name === 'landscape') options.landscape = value === 'true';
    else if (name === 'toc') { options.toc = value !== 'false'; if (options.toc) options.tocDepth = Number(value); }
    else if (name === 'numbering') Object.assign(options, headingOptionsFromToken(value, controls));
    else options[name] = value;
  }
  const explicit = form.elements.type.value;
  if (explicit) options.type = explicit;
  return options;
}

// ---------- 网络 ----------
const latestImageNotices = new Map();
let readyImagePreview;
function clearImageStatus(scope) {
  for (const key of ['external-images','local-images']) {
    window.mdStatus?.set('preview', key, '');
    if (scope) window.mdMessages?.resolve('preview', key, scope);
  }
  latestImageNotices.clear();
}
const imageScope = () => diagnosticScope();
async function documentImages(md, scope, signal) {
  const cloud = await window.mdOneDrive?.imageAssets?.(md, signal) || {};
  signal?.throwIfAborted();
  const {resolveExternalImages, IMAGE_FAILURE, IMAGE_GUIDE, IMAGE_KEY, LOCAL_IMAGE_NOTICE} = await import('./external-images.mjs');
  const external = await resolveExternalImages(md, scope, cloud, signal);
  return {...external, localNotice:LOCAL_IMAGE_NOTICE, notice:{text:IMAGE_FAILURE,guidance:IMAGE_GUIDE,key:IMAGE_KEY}, imageAssets:{...cloud,...external.assets},
    imageFailures:Object.fromEntries(Object.entries(external.failures).filter(([href])=>href.length<=2048).slice(0,500))};
}
function publishLocalImageStatus(notice, paths, scope) {
  const failures = Object.fromEntries((paths || []).map(path => [path, true]));
  publishImageStatus({notice, failures, count:paths?.length || 0}, scope);
}
function publishImageStatus(result, scope) {
  if (scope !== imageScope()) return;
  const {text,guidance,key}=result.notice;
  if (!result.count) {
    window.mdMessages?.resolve('preview', key, scope);
    window.mdStatus?.set('preview', key, '');
    latestImageNotices.delete(key);
    return;
  }
  const last = latestImageNotices.get(key);
  const previous = last?.scope === scope ? last.failures : null;
  const newFailure = !previous || Object.entries(result.failures).some(([href,code]) => !Object.hasOwn(previous,href) || previous[href] !== code);
  if (result.report?.() || newFailure) {
    window.mdMessages?.publish({category:'preview',level:'warning',text,key,run:scope,dialog:{text,detailsText:guidance,hideSummary:true}});
  }
  latestImageNotices.set(key,{scope,failures:result.failures});
  window.mdStatus?.set('preview', key, text, {
    level:'warning', rank:key === 'local-images' ? 2.75 : 2.8, run:scope, history:false, detailsText:guidance, hideSummary:true,
    beforeDetails() {
      if (readyImagePreview?.scope === scope && imageScope() === scope && readyImagePreview.revision === revision) {
        postPreview({type:'md2pdf-external-image-locate',revision:previewRevision,key});
      }
    }
  });
}
async function request(url, body, signal) {
  if (['/api/render', '/api/preview', '/api/pdf'].includes(url) && !body.imageAssets && window.mdOneDrive?.imageAssets) {
    const imageAssets = await window.mdOneDrive.imageAssets(body.md, signal);
    if (Object.keys(imageAssets).length) body = { ...body, imageAssets };
  }
  const localPreview = window.__MD2PDF_STATIC_BASE__ && ['/api/render','/api/preview'].includes(url);
  const response = await appFetch(url, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, signal,
    ...(localPreview ? {md2pdfBody:body,md2pdfConsumer:'editor'} : {body:JSON.stringify(body)}),
  });
  if (!response.ok) {
    const detail = await response.json().catch(() => ({}));
    const failure = new Error(detail.error || `请求失败（${response.status}）`);
    failure.status = response.status;
    failure.code = detail.code;
    failure.fonts = detail.fonts;
    // 配置错误：保留逐条行号信息，供底栏详情展示与跳转。
    if (Array.isArray(detail.configErrors)) failure.configErrors = detail.configErrors;
    throw failure;
  }
  return response;
}

function injectRevision(html, rev) {
  return String(html)
    .replace('var MD2PDF_PREVIEW_REVISION = 0;', `var MD2PDF_PREVIEW_REVISION = ${rev};`)
    .replace('var MD2PDF_PREVIEW_MANAGED = false;', 'var MD2PDF_PREVIEW_MANAGED = true;')
    .replace('var MD2PDF_PREVIEW_FLOW = false;', `var MD2PDF_PREVIEW_FLOW = ${previewMode === 'flow'};`)
    .replaceAll("type:'md2pdf-ready'", `type:'md2pdf-ready',revision:${rev}`)
    .replaceAll("type:'md2pdf-error'", `type:'md2pdf-error',revision:${rev}`)
    .replaceAll("type:'md2pdf-source'", `type:'md2pdf-source',revision:${rev}`)
    .replaceAll("type:'md2pdf-exit-fullscreen'", `type:'md2pdf-exit-fullscreen',revision:${rev}`)
    .replaceAll("type:'md2pdf-open-repo'", `type:'md2pdf-open-repo',revision:${rev}`)
    .replaceAll("type:'md2pdf-preview-pointerdown'", `type:'md2pdf-preview-pointerdown',revision:${rev}`);
}

// ---------- 预览（区分输入防抖和显式操作，保留 revision 竞态保护） ----------
function schedulePreview(delay = 0) {
  pendingPreview = true;
  window.__MD2PDF_PREVIEW_READY__ = false;
  window.__MD2PDF_PREVIEW_ERROR__ = false;
  revision++;
  if (previewFormatRestore && previewFormatRestore.revision !== revision) { previewFormatRestore = null; clearPreviewFormatCover(); }
  previewRevision = -1;
  previewWait = null;
  try { previewClock.clearTimeout(timer); } catch { /* The previous editor host closed. */ }
  clearTimeout(previewTimer);
  controller?.abort();
  controller = null;
  updateCount();
  window.mdStatus?.set('preview','layout-diagnostics','');
  setStatus('等待更新预览…', false, previewRun());
  // The controller stays in the main page, while typing may be in its popup.
  previewClock = window.mdWorkspaceHosts?.activeDocument()?.defaultView || window;
  timer = null;
  if (canStartPreview()) timer = previewClock.setTimeout(renderPreview, delay);
}

async function renderPreview() {
  timer = null;
  if (!canStartPreview()) return;
  pendingPreview = false;
  if (!window.__MD2PDF_STATIC_BASE__ && !navigator.onLine) {
    setStatus('当前离线，预览与 PDF 导出需要联网。');
    return;
  }
  const current = revision;
  if (!checkOptionValidity()) return;
  if (!editor.value.trim()) {
    preview.removeAttribute('srcdoc');
    readyImagePreview = null;
    clearImageStatus(imageScope());
    renderedTemplateType = '';
    hasPreview = false;
    clearConfigErrors();
    if (emptyPreview) emptyPreview.hidden = false;
    reportPreviewFonts();
    setStatus('输入 Markdown 即可开始排版。');
    saveDraft();
    return;
  }
  const activeController = new AbortController();
  controller = activeController;
  const canPublish = () => {
    if (current !== revision || activeController.signal.aborted || previewComposing) return false;
    if (previewVisible()) return true;
    deferHiddenRender();
    return false;
  };
  const size = editor.value.length;
  previewTelemetry = { revision: current, started: Date.now(),
    length: size < 1000 ? 'lt1k' : size < 10000 ? '1kto10k' : size < 50000 ? '10kto50k' : 'gte50k',
    template: form.elements.type.value || 'general' };
  setStatus('生成预览…', false, previewRun());
  try {
    const explicit = form.elements.type.value;
    if (explicit && policyDoc && policyDoc.policy && policyDoc.policy[explicit]) {
      applyPolicy(policyDoc.policy[explicit]);
    }
    if (!canPublish()) return;
    // 自动识别时不回填 type：让服务端按 frontmatter / 自动探测决定类型，避免灌入假的显式值。
    const opts = collectedOptions();
    const md = editor.value, scope = imageScope();
    const imageWait = setTimeout(() => {
      if (canPublish()) setStatus('正在等待图片加载…', false, previewRun());
    }, 400);
    const images = await documentImages(md, scope, activeController.signal).finally(() => clearTimeout(imageWait));
    if (!canPublish()) return;
    setStatus('生成预览…', false, previewRun());
    const response = await request(explicit ? '/api/render' : '/api/preview', {
      md, opts, imageAssets:images.imageAssets, imageFailures:images.imageFailures
    }, activeController.signal);
    if (!canPublish()) return;
    const result = await response.json();
    if (!canPublish()) return;
    renderedEffective = result.effective || {};
    previewResetOptions = result.resetOptions || [];
    document.dispatchEvent(new CustomEvent('md-document-diagnostics', { detail: { source:editor.value, authorDiagnostics:result.authorDiagnostics || [] } }));
    if (!canPublish()) return;
    reportLayoutWarnings(result);
    readyImagePreview = {scope,revision:current};
    publishImageStatus(images, scope);
    publishLocalImageStatus(images.localNotice, result.localImageFailures, scope);
    renderedTemplateType = result.type || result.effective?.type || '';
    if (previewTelemetry?.revision === current) previewTelemetry.template = renderedTemplateType || 'general';
    if (result.policy) applyPolicy(result.policy);
    if (currentTemplateEl) {
      const labels = policyDoc?.labels?.type || {};
      const effectiveTemplate = renderedTemplateType;
      const currentId = window.currentTemplateId;
      const title = currentId && (window.md2pdfTemplateTitles || {})[currentId];
      currentTemplateEl.textContent = title ? ` · ${title}` : effectiveTemplate ? ` · ${labels[effectiveTemplate] || effectiveTemplate}` : '';
    }
    if (emptyPreview) emptyPreview.hidden = true;
    // 成功渲染：清除上次的配置错误提示并恢复导出按钮（修正后自动恢复）。
    hasPreview = true;
    clearConfigErrors(true);
    try {
      // This app-generated JSON script escapes each "<"; use the exact
      // serializer marker instead of parsing all of the HTML again here.
      const marker = '<script type="application/json" data-md2pdf-content-map>';
      const start = result.html.indexOf(marker);
      const end = start < 0 ? -1 : result.html.indexOf('</script>',start+marker.length);
      const map = end < 0 ? [] : JSON.parse(result.html.slice(start+marker.length,end));
      previewFormatMap = Array.isArray(map) ? map : [];
      previewFormatIds = new Set(Array.isArray(result.formatSourceIds) ? result.formatSourceIds.filter(Number.isSafeInteger) : []);
      previewFormatSource = editor.value;
    } catch { previewFormatMap = []; previewFormatIds = new Set(); previewFormatSource = ''; }
    if (!canPublish()) return;
    previewRevision = current;
    window.__MD2PDF_PREVIEW_READY__ = false;
    preview.srcdoc = injectRevision(result.html, current);
    saveDraft();
    setStatus('处理公式、图表和分页…', false, previewRun());
    armPreviewWait(current);
  } catch (error) {
    // 乱序响应：已被更新的请求取代（Abort 或 revision 落后）时直接忽略，不让陈旧失败覆盖新成功。
    if (error.name === 'AbortError' || !canPublish()) return;
    if (previewFormatRestore?.revision === current) { previewFormatRestore = null; clearPreviewFormatCover(); }
    finishPreviewTelemetry(false);
    if (Array.isArray(error.configErrors) && error.configErrors.length) {
      // 配置无效：保留上次成功预览（不重置 iframe），列出错误行号，禁止导出 PDF。
      showConfigErrors(error.configErrors, hasPreview);
      window.mdStatus?.set('preview', 'layout', '');
    } else {
      if (error.code === 'CLOUD_IMAGE_FAILED') setStatus('预览缺少图片，请查看云文件。', true);
      else setPreviewFailure();
    }
  } finally {
    if (controller === activeController) controller = null;
  }
}

function contentPosition(data) {
  return data && Number.isSafeInteger(data.from) && data.from >= 0 && data.from <= editor.value.length
    && (data.to === undefined || (Number.isSafeInteger(data.to) && data.to >= data.from && data.to <= editor.value.length));
}
document.addEventListener('md-preview-locate', event => {
  const data = event.detail;
  if (previewRevision !== revision || !window.__MD2PDF_PREVIEW_READY__ || !contentPosition(data)) return;
  if (!['cursor', 'scroll', 'outline'].includes(data.reason)) return;
  postPreview({ type: 'md2pdf-content-locate', revision: previewRevision,
    from: data.from, to: data.to ?? data.from, ratio: data.ratio, reason: data.reason, instant: data.instant === true });
});

window.addEventListener('message', async event => {
  if (event.source !== preview.contentWindow || !event.data || event.data.revision !== previewRevision) return;
  // 跨 sandbox iframe 预览的 pointerdown 不会冒泡到父文档：预览内按下指针时由其上报，关闭已打开的调整浮层。
  if (event.data.type === 'md2pdf-preview-pointerdown') { closeRangePopovers(); document.dispatchEvent(new CustomEvent('md-preview-selection-intent')); return; }
  if (event.data.type === 'md2pdf-preview-pointer-enter') { document.dispatchEvent(new CustomEvent('md-preview-pointer-enter')); return; }
  if (event.data.type === 'md2pdf-exit-fullscreen') {
    document.dispatchEvent(new CustomEvent('md-preview-exit-fullscreen'));
    return;
  }
  // 受控外链：预览里点可信落款链接时，父窗口只打开固定官方仓库地址。
  // 消息不含任何 URL 参数；仅在确有用户激活（真实点击）时打开，避免无交互弹出。
  if (event.data.type === 'md2pdf-open-repo') {
    if (navigator.userActivation && !navigator.userActivation.isActive) return;
    const opened = window.open('https://github.com/jiyeqian/md2pdf', '_blank', 'noopener,noreferrer');
    // 若浏览器拦截弹窗（返回 null），给出可手动打开的提示（仅在此时改一次状态）。
    if (!opened && statusEl) {
      window.mdStatus?.set('preview', 'help', '若新标签页未打开，请点击打开 GitHub 仓库。', {
        level: 'success', href: 'https://github.com/jiyeqian/md2pdf'
      });
    }
    return;
  }
  if (previewRevision !== revision) return;
  if (event.data.type === 'md2pdf-position-restored' && event.data.id === 'format-position' && previewFormatRestore?.revision === revision) {
    postPreview({ type: 'md2pdf-format-select', revision, ...previewFormatRestore.selection });
    previewFormatRestore = null;
    requestAnimationFrame(clearPreviewFormatCover);
    return;
  }
  if (event.data.type === 'md2pdf-format-menu') {
    if (!window.__MD2PDF_PREVIEW_READY__ || preview.ownerDocument !== document) return;
    const { mapped, x, y, bottom } = event.data;
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(bottom)) return;
    const item = mapped && previewFormatMap.filter(entry => entry.id === mapped.id);
    const valid = item?.length === 1 && previewFormatIds.has(mapped.id) && Number.isSafeInteger(mapped.from) && Number.isSafeInteger(mapped.to)
      && mapped.from >= item[0].from && mapped.to <= item[0].to && mapped.to > mapped.from;
    const current = revision;
    const selection = valid ? { from: mapped.from, to: mapped.to, item: item[0] } : null;
    let available = {};
    if (selection) {
      try {
        const { formatPreviewSelection } = await import('./preview-format.mjs');
        available = Object.fromEntries(['bold', 'italic', 'strike'].map(format => [format, !!formatPreviewSelection(previewFormatSource, selection, format)]));
      } catch { /* An unavailable formatter must never enable editing. */ }
    }
    if (current !== revision || previewRevision !== revision || preview.ownerDocument !== document) return;
    const rect = preview.getBoundingClientRect();
    document.dispatchEvent(new CustomEvent('md-preview-format-menu', { detail: {
      revision, mapped: selection, available, position: event.data.position,
      x: rect.left + (preview.clientLeft + x) * (rect.width / (preview.offsetWidth || rect.width)),
      y: rect.top + (preview.clientTop + y) * (rect.height / (preview.offsetHeight || rect.height)),
      bottom: rect.top + (preview.clientTop + bottom) * (rect.height / (preview.offsetHeight || rect.height))
    } }));
    return;
  }
  if (['md2pdf-ready', 'md2pdf-error'].includes(event.data.type)) {
    if (!previewWait || previewWait.revision !== revision) return;
    if (!previewVisible()) {
      previewWait.result = event.data;
      updatePreviewVisibility();
      return;
    }
    completePreview(event.data);
  } else if (event.data.type === 'md2pdf-content-source' && contentPosition(event.data) && ['scroll', 'activate', 'selection', 'outline'].includes(event.data.reason)) {
    document.dispatchEvent(new CustomEvent('md-preview-content-source', { detail: { from: event.data.from, to: event.data.to, ratio: event.data.ratio, reason: event.data.reason } }));
  } else if (event.data.type === 'md2pdf-source' && Number.isSafeInteger(event.data.line) && event.data.line > 0 && event.data.line <= editor.value.split('\n').length) {
    document.dispatchEvent(new CustomEvent('md-preview-source', { detail: { line: event.data.line } }));
  }
});

function completePreview(data) {
  if (data.type === 'md2pdf-ready') {
    reportPreviewFonts(Array.isArray(data.fonts) ? data.fonts.filter(font => typeof font === 'string') : [], Array.isArray(data.fonts));
    sendPreviewMode();
    window.__MD2PDF_PREVIEW_READY__ = true;
    window.dispatchEvent(new Event('md-preview-ready'));
    if (previewFormatRestore?.revision === revision) {
      postPreview({ type: 'md2pdf-restore-position', id: 'format-position', revision, position: previewFormatRestore.position });
      previewFormatCoverTimer = setTimeout(clearPreviewFormatCover, 3000);
    }
    finishPreviewTelemetry(true);
    clearTimeout(previewTimer);
    previewWait = null;
    const resetDetails = previewResetOptions.length
      ? '已按模板重置不适用选项：' + [...new Set(previewResetOptions.map(key => policyDoc?.labels?.option?.[key] || key))].join('、') + '。'
      : undefined;
    const diagramFailures = Array.isArray(data.diagramFailures)
      ? data.diagramFailures.filter(message => typeof message === 'string') : [];
    if (diagramFailures.length) {
      const warning = diagramFailures.every(message => message.startsWith('Mermaid ')) ? 'Mermaid 图未加载。'
        : diagramFailures.every(message => message.startsWith('DOT ')) ? 'DOT 图未加载。' : '图表未加载。';
      setStatus(warning, false, previewRun(), {
        level:'warning', detailsText:[...diagramFailures, resetDetails].filter(Boolean).join(' '),
      });
    } else setStatus('预览排版完成。', false, previewRun(), {detailsText:resetDetails});
  } else {
    window.__MD2PDF_PREVIEW_ERROR__ = true;
    window.dispatchEvent(new Event('md-preview-error'));
    finishPreviewTelemetry(false);
    clearTimeout(previewTimer);
    previewWait = null;
    setPreviewFailure(data.error);
  }
}

// ---------- 启动 ----------
async function loadPolicy() {
  const response = await appFetch('/api/policy');
  if (!response.ok) throw new Error(`选项策略加载失败（${response.status}）`);
  policyDoc = await response.json();
}

async function loadDefaultExample() {
  const startedAt = revision;
  try {
    const response = await appFetch('/api/example');
    if (!response.ok) throw new Error();
    const result = await response.json();
    if (startedAt !== revision || draftComposition) return;
    if (typeof result.md === 'string') {
      applyingDraft = true;
      try { editor.value = result.md; } finally { applyingDraft = false; }
    }
    if (result.type && policyDoc && policyDoc.policy && policyDoc.policy[result.type]) applyPolicy(policyDoc.policy[result.type]);
    setStatus('已载入默认示例。');
  } catch {
    if (startedAt === revision) setStatus('示例加载失败，请直接输入 Markdown。', true);
  }
}

async function boot() {
  const startedAt = revision;
  let draft = readDraft();
  const startupDraft = readDraft(STARTUP_DRAFT_KEY);
  if (startupDraft && typeof startupDraft.md === 'string') {
    // On a second load, show the unbound draft before the first await, so the
    // next keystroke edits that visible document instead of replacing its mirror.
    applyDraft(startupDraft);
    startupEdited = true;
  }
  let blank = draft?.blank === true;
  let draftManager;
  const policyReady = loadPolicy().catch(error => { setStatus(error.message, true); });
  if (window.indexedDB) {
    try {
      if (startupDraft?.isolated && !writeStore(DRAFT_KEY, readStore(DRAFT_KEY))) throw new Error('session storage unavailable');
      const { initializeLocalDrafts } = await import('./local-drafts.mjs');
      draftManager = await initializeLocalDrafts({ capture: captureDraft, apply: applyDraft, legacy: draft,
        isComposing: () => !!draftComposition, isolateStartup: !!startupDraft?.isolated, newReservationStamp: newDraftReservationStamp,
        mirror: (value, {reserveOnly = false} = {}) => {
          const saved = writeStore(DRAFT_KEY, JSON.stringify(value));
          if (saved && !reserveOnly) writeStore(STARTUP_DRAFT_KEY, null);
          else if (!saved && !reserveOnly && startupDraft?.isolated) {
            const retained = readDraft(STARTUP_DRAFT_KEY);
            if (retained?.isolated) writeStore(STARTUP_DRAFT_KEY, JSON.stringify({...retained,...value,isolated:true}));
          }
          return saved;
        }, report: reportDraft });
      draft = draftManager.restored;
      blank = draftManager.blank;
    } catch { reportDraft('本地草稿存储不可用，当前仅保留会话草稿。请及时下载 Markdown。', true); }
  } else reportDraft('此浏览器不支持本地草稿保存，请及时下载 Markdown。', true);
  await policyReady;
  const handoff = readHandoff();
  if (policyDoc && policyDoc.autoPolicy) applyPolicy(policyDoc.autoPolicy);

  // Keep input that arrived before recovery separate from the restored record.
  // A refresh during startup can also recover this unbound session snapshot.
  const canRestore = () => !startupEdited && revision === startedAt;
  const finishRecovery = () => {
    const applied = canRestore() && draft && typeof draft.md === 'string' && (draft.md.trim() || draftManager || draft.id);
    if (applied) applyDraft(draft);
    draftManager?.finishStartup({ applied: !!applied, fresh: startupEdited, freshFilename: startupDraft?.filename || '', isolateFresh: !!startupDraft?.isolated });
    return !!applied;
  };
  // An IME may start before recovery completes. Do not overwrite the session
  // mirror or decide between restoring A and starting B until it ends.
  if (draftComposition && canRestore()) finishComposingStartup = finishRecovery;
  else finishRecovery();
  localDrafts = draftManager || null;

  // 显式「使用此示例」经由 sessionStorage 交接；已有草稿需确认才替换。
  if (!draftComposition && !startupEdited && revision === startedAt && handoff && typeof handoff.md === 'string') {
    if ((handoff.replaceConfirmed || await window.mdConfirmTemplate()) && !draftComposition && revision === startedAt) {
      let switched = true;
      if (localDrafts) {
        await localDrafts.replace({ md: handoff.md, opts: handoff.type ? { type: handoff.type } : {}, templateId: handoff.id || '', previewType: '' });
      } else switched = window.mdOpenFallbackDocument({md:handoff.md, opts:handoff.type ? {type:handoff.type} : {}, templateId:handoff.id || ''}, true);
      writeStore(HANDOFF_KEY, null);
      if (switched) {
        window.currentTemplateId = handoff.id || '';
        if (handoff.type) {
          if (policyDoc && policyDoc.policy && policyDoc.policy[handoff.type]) applyPolicy(policyDoc.policy[handoff.type]);
          form.elements.type.value = handoff.type;
        }
        setStatus('已载入示例，排版中…');
      }
    } else {
      writeStore(HANDOFF_KEY, null);
      setStatus('已保留当前草稿。');
    }
  } else if (!draftComposition && !startupEdited && !editor.value.trim() && !blank && !draft) {
    await loadDefaultExample();
  }
  if (currentTemplateEl && window.currentTemplateId) currentTemplateEl.dataset.templateId = window.currentTemplateId;

  initialized = true;
  if (localDrafts) window.mdDrafts = localDrafts;
  window.__MD2PDF_APP_READY__ = true;
  window.dispatchEvent(new Event('md-app-ready'));
  saveDraft();
  editor.placeholder = '在此输入 Markdown…';
  updateCount();
  if (!draftComposition && editor.value.trim()) schedulePreview();
  else setStatus('输入 Markdown 即可开始排版。');
}

// ---------- 事件 ----------
const typingPreviewDelay = () => editor.value.length > 50000 ? 420 : 220;
const isEditorInput = event => event.target === editor || event.target.closest?.('.cm-content');
function finishDraftComposition(composition, data) {
  if (draftComposition !== composition || composition.epoch !== documentEpoch) return;
  if (data === '' && editor.value !== composition.md) {
    // EditContext may remove the selected text on cancellation. Restore the
    // original span rather than saving the deletion as an ordinary edit.
    const { md, from, to } = composition;
    const first = md.slice(0, from), last = md.slice(to);
    const current = editor.value;
    if (current.length >= first.length + last.length && current.startsWith(first) && current.endsWith(last)) {
      if (window.mdEditor?.applyEdit) window.mdEditor.applyEdit(from, current.length - last.length, md.slice(from, to), from, to, 'input.type.compose');
      else editor.setRangeText(md.slice(from, to), from, current.length - last.length, 'select');
    } else if (window.mdEditor?.applyEdit) {
      window.mdEditor.applyEdit(0, current.length, md, from, to, 'input.type.compose');
    } else editor.setRangeText(md, 0, current.length, 'select');
  }
  const changed = composition.md !== editor.value;
  draftComposition = null;
  previewComposing = false;
  if ((!initialized || finishComposingStartup) && changed) startupEdited = true;
  const finishRecovery = finishComposingStartup;
  finishComposingStartup = null;
  const recoveredDraft = finishRecovery?.();
  saveDraft();
  localDrafts?.resumeReconcile();
  if (!recoveredDraft && (initialized || changed)) schedulePreview(typingPreviewDelay());
}
onWorkspaceDOM('compositionstart', event => {
  if (!isEditorInput(event) || applyingDraft) return;
  if (draftComposition?.ended) finishDraftComposition(draftComposition, draftComposition.data);
  if (!draftComposition) {
    const { from, to } = window.mdEditor?.getSelection() || { from: editor.selectionStart, to: editor.selectionEnd };
    draftComposition = { epoch: documentEpoch, md: editor.value, from, to };
  }
  previewComposing = true;
  pauseActivePreview();
  try { previewClock.clearTimeout(timer); } catch { /* Its window may have navigated. */ }
  timer = null;
});
onWorkspaceDOM('compositionend', event => {
  if (!isEditorInput(event) || !draftComposition || draftComposition.ended) return;
  const composition = draftComposition;
  composition.ended = true;
  composition.data = event.data;
  // Let the editor observe the final native input/DOM mutation first. Keep
  // the confirmed save snapshot in place even if a flush is already queued.
  window.setTimeout(() => finishDraftComposition(composition, composition.data), 0);
});
editor.addEventListener('input', event => {
  if (applyingDraft) return;
  if (draftComposition || event.isComposing) return;
  if (!initialized && !localDrafts) startupEdited = true;
  saveDraft();
  const fast = event.detail?.previewIntent === 'fast' || ['insertFromPaste', 'insertFromDrop'].includes(event.inputType);
  schedulePreview(fast ? 40 : typingPreviewDelay());
});
// 滑块 ↔ 数值输入双向同步：任一控件变化都写回另一个；空值回到「默认」态（省略选项）。
function syncRangeFromEvent(target) {
  if (!target || !target.getAttribute) return;
  const sliderName = target.getAttribute('data-range-slider');
  if (sliderName) { const number = form.elements[sliderName]; if (number) number.value = target.value; reflectRangeValue(sliderName, target.value); return; }
  const numberName = target.getAttribute('data-range-number');
  if (numberName) { if (target.value === '') showRangeDefault(numberName, currentRange(numberName)); else reflectRangeValue(numberName, target.value); }
}
function sendPreviewMode() {
  postPreview({ type: 'md2pdf-preview-mode', mode: previewMode, revision: previewRevision });
}
form.querySelector('[data-preview-mode-toggle]')?.addEventListener('click', () => {
  previewMode = previewMode === 'paged' ? 'flow' : 'paged';
  const trigger = form.querySelector('[data-preview-mode-toggle]');
  trigger.setAttribute('aria-pressed', String(previewMode === 'flow'));
  trigger.title = previewMode === 'flow' ? '切换为分页浏览' : '切换为流式浏览';
  trigger.setAttribute('aria-label', trigger.title);
  trigger.querySelector('[data-preview-mode-icon]').setAttribute('d', previewMode === 'flow'
    ? 'M5 2h14v20H5zM8 6h8M8 10h8M8 14h8M8 18h8'
    : 'M5 2h14v8H5zM5 14h14v8H5zM8 5h8M8 17h8');
  sendPreviewMode();
});
preview.addEventListener('load', sendPreviewMode);
form.querySelector('[data-orientation-toggle]')?.addEventListener('click', () => {
  if (currentPolicy?.controls.landscape?.available === false) return;
  const field = form.elements.landscape;
  const landscape = field.value === '' ? Boolean(renderedEffective.landscape) : field.value === 'true';
  field.value = String(!landscape);
  field.dispatchEvent(new Event('input', { bubbles: true }));
});
form.addEventListener('input', event => { syncRangeFromEvent(event.target); updateOptionTriggers(); saveDraft(); schedulePreview(event.target.matches?.('[data-range-slider]') ? 120 : 0); });
form.addEventListener('change', event => {
  if (event.target.matches?.('[data-range-slider]') && pendingPreview) schedulePreview();
});
// 「恢复默认」：清空取值 = 省略覆盖，交给模板默认（含不对称的默认页边距）。
form.addEventListener('click', event => {
  const button = event.target && event.target.closest ? event.target.closest('[data-range-default]') : null;
  if (!button) return;
  const name = button.getAttribute('data-range-default');
  const field = form.elements[name];
  if (!field) return;
  field.value = '';
  showRangeDefault(name, currentRange(name));
  saveDraft();
  schedulePreview();
});
// 调整浮层：互斥打开、点击外部关闭、Esc 关闭并把焦点交还触发器。
// 自动刷新预览只更新触发器文案与滑块取值，不重建浮层，因此在调整过程中不会被关闭或抢焦点。
function closeRangePopovers(except) {
  for (const details of form.querySelectorAll('details.range-pop[open]')) if (details !== except) details.open = false;
}
function positionRangePopover(details) {
  const panel = details.querySelector('.range-popover');
  if (!panel) return;
  window.mdPositionToolbarSubmenu(details, panel, true);
}
for (const name of RANGE_CONTROLS) {
  const slider = rangeSlider(name);
  const wrap = controlWrap(name);
  if (!slider || !wrap) continue;
  let dragging = false;
  slider.addEventListener('pointerdown', () => { dragging = true; wrap.classList.add('range-adjusting'); updateRangeTrigger(name); });
  const end = () => { dragging = false; wrap.classList.remove('range-adjusting'); };
  onWorkspaceDOM('pointerup', end);
  onWorkspaceDOM('pointercancel', end);
  slider.addEventListener('keydown', event => {
    if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End', 'PageUp', 'PageDown'].includes(event.key)) wrap.classList.add('range-adjusting');
  });
  slider.addEventListener('blur', end);
  slider.addEventListener('input', () => { if (dragging) wrap.classList.add('range-adjusting'); });
}
for (const details of form.querySelectorAll('details.range-pop')) {
  const trigger = details.querySelector('summary');
  if (trigger) window.mdWatchToolbarMenuPointer?.(trigger, () => details.querySelector('.range-popover'), () => details.open, () => { details.open = false; });
  details.addEventListener('toggle', () => {
    if (details.open) { closeRangePopovers(details); const trigger = details.querySelector('[data-option-trigger]'); if (trigger) renderOptionMenu(trigger.getAttribute('data-option-trigger'), true); positionRangePopover(details); const slider = details.querySelector('[data-range-slider]'); if (slider) updateRangeTrigger(slider.getAttribute('data-range-slider')); }
    else { const wrap = details.closest('[data-control]'); if (wrap) wrap.classList.remove('range-adjusting'); }
  });
}
onWorkspaceDOM('resize', () => {
  const open = form.querySelector('details.range-pop[open]');
  if (open) positionRangePopover(open);
});
onWorkspaceDOM('click', event => {
  const open = form.querySelector('details.range-pop[open]');
  if (!open || open.contains(event.target)) return;
  open.open = false;
});
// 兜底：跨 sandbox iframe 预览未就绪或未上报 pointerdown 时，点击预览会让父文档失焦且 activeElement 落到 iframe。
// 仅在焦点确实进入预览时关闭浮层——正在编辑浮层（焦点在其内部元素）或切换到其它窗口/应用时不会误关。
window.addEventListener('blur', () => {
  if (document.activeElement !== preview) return;
  closeRangePopovers();
});
onWorkspaceDOM('keydown', event => {
  if (event.key !== 'Escape') return;
  const open = form.querySelector('details.range-pop[open]');
  if (!open) return;
  open.open = false;
  const summary = open.querySelector('summary.range-trigger');
  if (summary) summary.focus();
});
form.addEventListener('submit', event => event.preventDefault());
form.elements.type.addEventListener('change', () => {
  const value = form.elements.type.value;
  if (value) trackUsage('template_selected', { template: value, theme: form.elements.theme.value || 'elegant' });
  if (!value && policyDoc && policyDoc.autoPolicy) applyPolicy(policyDoc.autoPolicy);
  else if (value && policyDoc && policyDoc.policy && policyDoc.policy[value]) applyPolicy(policyDoc.policy[value]);
});
topExamplesLink?.addEventListener('click', saveDraft);
// 「从模板创建」由 editor-workspace.js 动态注入到 Markdown 工具条，加载期 querySelector
// 可能取不到：改用事件委托 + pagehide 兜底，确保离开页面前草稿与选项一定落盘。
onWorkspaceDOM('click', event => {
  const target = event.target;
  const link = target && target.closest ? target.closest('#browse-examples, #examples-link-top') : null;
  if (link) saveDraft();
}, true);
window.addEventListener('md2pdf-template-created', async () => {
  if (!initialized) return;
  const handoff = readHandoff();
  if (!handoff || typeof handoff.md !== 'string') return;
  try {
    if (localDrafts) {
      await localDrafts.replace({ md: handoff.md, opts: handoff.type ? { type: handoff.type } : {}, templateId: handoff.id || '', previewType: '' });
    } else if (!window.mdOpenFallbackDocument({md:handoff.md, opts:handoff.type ? {type:handoff.type} : {}, templateId:handoff.id || ''})) { writeStore(HANDOFF_KEY, null); return; }
  } catch { reportDocument('草稿保存失败，已保留当前文档。', true); return; }
  writeStore(HANDOFF_KEY, null);
  window.currentTemplateId = handoff.id || '';
  trackUsage('template_selected', { template: handoff.type || handoff.id, theme: form.elements.theme.value || 'elegant' });
  if (handoff.type) {
    if (policyDoc?.policy?.[handoff.type]) applyPolicy(policyDoc.policy[handoff.type]);
    form.elements.type.value = handoff.type;
  }
  saveDraft();
  if (currentTemplateEl && handoff.title) currentTemplateEl.textContent = ` · ${handoff.title}`;
  updateCount();
  schedulePreview();
  reportDocument('已从模板创建。');
});
window.addEventListener('pagehide', saveDraft);
window.addEventListener('pagehide', () => { localDrafts?.flush().catch(() => {}); });

// 与 Markdown 下载共用命名：把浏览器端算出的基名随请求发送，PDF 与 Markdown 同文档同版本
// 得到完全一致的基名（无版本时共享同一浏览器时间戳）。失败时留空，由服务端自行推导。
async function downloadNameFor(md, ext) {
  try {
    const files = await import('./editor-files.mjs');
    return files.documentDownloadName(md, new Date(), ext, form.elements.type.value);
  } catch { return ''; }
}

async function waitForExportImages(md, scope) {
  const signal = new AbortController();
  let dialog;
  const timer = setTimeout(() => {
    const owner = window.mdWorkspaceHosts?.activeDocument() || document;
    dialog = owner.createElement('dialog');
    dialog.className = 'template-confirm';
    dialog.setAttribute('aria-label', '等待图片加载');
    const text = owner.createElement('p');
    text.textContent = '正在等待图片加载…';
    const actions = owner.createElement('div');
    actions.className = 'template-confirm-actions';
    const cancel = owner.createElement('button');
    cancel.type = 'button'; cancel.textContent = '取消';
    const stop = () => signal.abort(Object.assign(new Error('已取消导出。'), {code:'EXPORT_CANCELLED'}));
    cancel.addEventListener('click', stop);
    dialog.addEventListener('cancel', event => {event.preventDefault();stop();});
    actions.append(cancel);dialog.append(text,actions);owner.body.append(dialog);dialog.showModal();
  }, 250);
  try {
    return await new Promise((resolve,reject)=>{
      signal.signal.addEventListener('abort',()=>reject(signal.signal.reason),{once:true});
      documentImages(md,scope,signal.signal).then(resolve,reject);
    });
  } finally {clearTimeout(timer);if(dialog){dialog.close();dialog.remove();}}
}

async function exportDocument(mode) {
  if (downloading || download.disabled || !editor.value.trim()) return;
  if (mode === 'download' && window.__MD2PDF_STATIC_BASE__) {
    window.mdStatus?.set('preview', 'export', '静态版不支持直接下载 PDF，请使用服务器版。', {
      level:'warning', href:'https://md2pdf.app.workbuddy.host/?sharecode=YD24U7EHBM', linkText:'打开服务器版'
    });
    return;
  }
  if (!window.__MD2PDF_STATIC_BASE__ && !navigator.onLine) {
    setExportStatus('PDF 导出需要联网。', 'error'); return;
  }
  // 双重检查：按钮在配置无效时已被禁用，这里再挡一次，避免旧事件/程序化触发绕过。
  if (configInvalid) {
    window.mdStatus?.openDetails('preview');
    return;
  }
  if (!checkOptionValidity(true)) return;
  const exportMethod = mode === 'print' ? 'browser-print' : 'server-pdf';
  downloading = true;
  updateCount();
  setDownloadState(true);
  setExportStatus('生成 PDF…');
  const exportRevision = revision;
  const exportMd = editor.value;
  const exportOptions = collectedOptions();
  const exportScope = imageScope();
  let exportName = '', usedFallback = false;
  try {
    if (!exportOptions.type) {
      // 自动识别时按探测结果过滤不兼容取值，但不回填 type —— 类型由服务端按 frontmatter 决定。
      const resolved = await (await request('/api/resolve', { md: exportMd, opts: {} })).json();
      for (const key of Object.keys(exportOptions)) {
        const control = resolved.policy.controls[key.startsWith('margin') ? 'margin' : key];
        if (control && (control.available === false || (!key.startsWith('margin') && Array.isArray(control.values) && !control.values.includes(exportOptions[key])))) delete exportOptions[key];
      }
    }
    const images = await waitForExportImages(exportMd, exportScope);
    if (revision !== exportRevision || exportScope !== imageScope()) {
      setExportStatus('文档已更改，请重新导出。','warning');return;
    }
    publishImageStatus(images, exportScope);
    const preflight = await (await request('/api/resolve', {md:exportMd, opts:exportOptions, imageAssets:images.imageAssets, checkExport:true})).json();
    if (revision !== exportRevision || exportScope !== imageScope()) { setExportStatus('文档已更改，请重新导出。','warning');return; }
    reportLayoutWarnings(preflight);
    publishLocalImageStatus(images.localNotice, preflight.localImageFailures, exportScope);
    const missingImageCount = images.count + (preflight.localImageFailures?.length || 0);
    const missing = new Set((preflight.layoutDiagnostics || []).map(issue => issue.code));
    const omitted = [
      ...(missing.has('gb-missing-toc') ? ['目次'] : []),
      ...(missing.has('missing-bibliography') || missing.has('gb-missing-bibliography') ? ['文献列表'] : [])
    ];
    if ((omitted.length || missingImageCount) && !await window.mdConfirmMissingSections(omitted, missingImageCount)) {
      setExportStatus(mode === 'print' ? '已取消打印。' : '已取消 PDF 下载。', 'success');
      return;
    }
    if (revision !== exportRevision || exportScope !== imageScope()) { setExportStatus('文档已更改，请重新导出。','warning');return; }
    trackUsage('export_started', { method: exportMethod });
    exportName = await downloadNameFor(exportMd, 'pdf');
    const pdfBody = { md: exportMd, opts: exportOptions, imageAssets:images.imageAssets };
    if (exportName) pdfBody.filename = exportName;
    if (mode === 'print') {
      await window.mdExportWithFontConsent(async allowFontFallback => {
        usedFallback = allowFontFallback;
        const body = { ...pdfBody, filename:exportName, allowFontFallback };
        if (window.__MD2PDF_STATIC_BASE__) {
          return (await import('./runtime-request.mjs')).exportPdf(body);
        }
        const { printDocument } = await import('./print-document.mjs');
        return printDocument(body, async input => (await request('/api/render', { ...input, printDocument:true })).json(), html => html);
      });
      if (usedFallback) window.mdStatus?.operation('print-font-fallback', {slot:'preview', group:'export', note:revision !== exportRevision ? '期间的编辑未包含。' : ''});
      else setExportStatus(revision === exportRevision ? '已打开文档打印。' : '已打开文档打印（期间编辑未包含）。', 'success');
      return;
    }
    const response = await window.mdExportWithFontConsent(allowFontFallback => {
      usedFallback = allowFontFallback;
      return request('/api/pdf', { ...pdfBody, allowFontFallback });
    });
    const blob = await response.blob();
    const anchor = document.createElement('a');
    const disposition = response.headers.get('Content-Disposition') || '';
    const marker = "filename*=UTF-8''";
    const at = disposition.indexOf(marker);
    const encoded = at >= 0 ? disposition.slice(at + marker.length) : '';
    const decoded = encoded ? decodeURIComponent(encoded) : '';
    anchor.download = decoded || exportName || 'document.pdf';
    if (window.mdAppShell?.offerFile(new File([blob], anchor.download, { type: 'application/pdf' }))) {
      if (usedFallback) window.mdStatus?.operation('pdf-font-fallback', {slot:'preview', group:'export', note:revision !== exportRevision ? '期间的编辑未包含。' : ''});
      else setExportStatus(revision === exportRevision ? 'PDF 已生成，请选择下载或分享。' : 'PDF 已生成（期间编辑未包含），请选择下载或分享。', 'success');
      return;
    }
    const url = URL.createObjectURL(blob);
    anchor.href = url;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
    if (usedFallback) window.mdStatus?.operation('pdf-font-fallback', {slot:'preview', group:'export', note:revision !== exportRevision ? '期间的编辑未包含。' : ''});
    else if (revision !== exportRevision) setExportStatus('PDF 已生成并开始下载（导出的是开始导出时的版本，期间编辑未包含）。', 'success');
    else setExportStatus('PDF 已生成，下载已开始。', 'success');
  } catch (error) {
    if (error.code === 'EXPORT_CANCELLED') { setExportStatus(mode === 'print' ? '已取消打印。' : '已取消 PDF 下载。', 'success'); return; }
    // 下载请求同样可能因文档配置错误被拒：提示行号并禁用后续导出，Markdown 下载不受影响。
    trackUsage('export_failed', { method: exportMethod, code: error.status === 504 ? 'timeout' : error.status === 503 ? 'unavailable' : 'failed' });
    if (Array.isArray(error.configErrors) && error.configErrors.length) {
      showConfigErrors(error.configErrors, hasPreview);
      setExportStatus('');
    } else {
      const cloud = error.code === 'CLOUD_IMAGE_FAILED';
      setExportStatus(cloud ? '无法导出 PDF，请查看云文件。' : error.message, 'error');
    }
  } finally {
    downloading = false;
    setDownloadState(false);
    updateCount();
  }
}
window.mdPrintDocument = () => exportDocument('print');
window.mdDownloadPdf = () => exportDocument('download');
download.addEventListener('click', activation => {
  if (download._closePdfMenu) { download._closePdfMenu(true); return; }
  const doc = download.ownerDocument, menu = doc.createElement('div');
  let timer;
  const cancelClose = () => clearTimeout(timer);
  function scheduleClose(event) { if (event.pointerType !== 'mouse') return; cancelClose(); timer = setTimeout(() => close(), 300); }
  function previewLeave() { cancelClose(); timer = setTimeout(() => close(), 300); }
  document.addEventListener('md-preview-pointer-enter', previewLeave);
  function close(focus = false) { cancelClose(); document.removeEventListener('md-preview-pointer-enter', previewLeave); download._closePdfMenu = null; download.setAttribute('aria-expanded', 'false'); menu.remove(); doc.removeEventListener('pointerdown', outside, true); doc.removeEventListener('keydown', escape, true); download.removeEventListener('pointerleave', scheduleClose); download.removeEventListener('pointerenter', cancelClose); if (focus) download.focus(); }
  function outside(event) { if (!menu.contains(event.target) && event.target !== download) close(); }
  function escape(event) { if (event.key === 'Escape' && (menu.contains(event.target) || event.target === download)) { event.preventDefault(); event.stopPropagation(); close(true); } }
  menu.className = 'md-drafts-menu md-action-menu'; menu.setAttribute('role', 'dialog'); menu.setAttribute('aria-label', '打印或下载 PDF');
  const mac = /Mac|iPhone|iPad|iPod/.test(navigator.platform || '');
  for (const [label, shortcut, action] of [['打印 PDF', mac ? '⌘P' : 'Ctrl+P', window.mdPrintDocument], ['下载 PDF', mac ? '⌥⌘P' : 'Ctrl+Alt+P', window.mdDownloadPdf]]) {
    const button = window.mdUi.actionChoice(doc, label, shortcut);
    button.addEventListener('click', () => { close(true); action(); }); menu.append(button);
  }
  menu.addEventListener('keydown', event => { if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(true); } });
  menu.addEventListener('pointerenter', cancelClose); menu.addEventListener('pointerleave', scheduleClose);
  download.addEventListener('pointerenter', cancelClose); download.addEventListener('pointerleave', scheduleClose);
  doc.body.append(menu); download._closePdfMenu = close;
  download.setAttribute('aria-expanded', 'true');
  const rect = download.getBoundingClientRect(), view = doc.defaultView.visualViewport, left = view?.offsetLeft || 0, top = view?.offsetTop || 0;
  const width = view?.width || doc.defaultView.innerWidth, height = view?.height || doc.defaultView.innerHeight;
  menu.style.maxWidth = Math.max(0, width - 16) + 'px'; menu.style.maxHeight = Math.max(0, height - 16) + 'px';
  menu.style.left = Math.max(left + 8, Math.min(rect.right - menu.offsetWidth, left + width - menu.offsetWidth - 8)) + 'px';
  menu.style.top = Math.max(top + 8, Math.min(rect.bottom + 4, top + height - menu.offsetHeight - 8)) + 'px';
  doc.addEventListener('pointerdown', outside, true); doc.addEventListener('keydown', escape, true);
  if (activation.detail === 0) { menu.tabIndex = -1; menu.focus({ preventScroll: true }); }
});

// 纯函数出口：供前端测试在 vm 内真实执行后读取选项模型（只读、无副作用）。
window.md2pdfOptions = { headingChoices, headingDraftToken, decodeHeadingToken, headingOptionsFromToken, headingAvailable, resolveRange, rangeOptionValue, RANGE_FALLBACK };

// 配置错误提示出口：供前端测试在 vm 内直接驱动详情 / 导出禁用逻辑。
window.md2pdfConfigErrors = {
  showConfigErrors, clearConfigErrors, jumpToLine,
  isInvalid: () => configInvalid, hasPreview: () => hasPreview,
  setPreviewState: (value) => { hasPreview = !!value; },
};

boot();

window.addEventListener('online', () => { if (initialized) schedulePreview(); });

// Freeze the already paginated preview while its replacement is rendered.
async function coverPreview(expectedRevision) {
  clearPreviewFormatCover();
  const id = 'format-cover-' + expectedRevision + '-' + Date.now();
  const snapshot = await new Promise(resolve => {
    const timer = setTimeout(() => { window.removeEventListener('message', receive); resolve(null); }, 2500);
    function receive(event) {
      if (event.source !== preview.contentWindow || event.data?.id !== id || event.data.revision !== expectedRevision
        || !['md2pdf-transfer-snapshot', 'md2pdf-transfer-error'].includes(event.data.type)) return;
      clearTimeout(timer); window.removeEventListener('message', receive);
      resolve(event.data.type === 'md2pdf-transfer-snapshot' && typeof event.data.html === 'string' ? event.data.html : null);
    }
    window.addEventListener('message', receive);
    postPreview({ type: 'md2pdf-transfer-capture', id, revision: expectedRevision });
  });
  if (!snapshot || revision !== expectedRevision || preview.ownerDocument !== document) return false;
  const rect = preview.getBoundingClientRect(), shield = document.createElement('div'), cover = document.createElement('iframe');
  cover.setAttribute('sandbox', preview.getAttribute('sandbox') || 'allow-scripts');
  cover.setAttribute('aria-hidden', 'true'); shield.setAttribute('data-md2pdf-format-cover', ''); cover.tabIndex = -1;
  shield.style.cssText = `position:fixed;z-index:100;opacity:0;left:${rect.left}px;top:${rect.top}px;width:${rect.width}px;height:${rect.height}px`;
  cover.style.cssText = 'display:block;pointer-events:none;border:0;width:100%;height:100%';
  previewFormatCover = shield; shield.appendChild(cover); document.body.appendChild(shield);
  const ready = new Promise(resolve => {
    const timer = setTimeout(() => { window.removeEventListener('message', receive); resolve(false); }, 4000);
    function receive(event) {
      if (event.source !== cover.contentWindow || event.data?.type !== 'md2pdf-ready' || event.data.revision !== expectedRevision) return;
      clearTimeout(timer); window.removeEventListener('message', receive); resolve(true);
    }
    window.addEventListener('message', receive);
  });
  cover.addEventListener('load', () => cover.contentWindow?.postMessage({ type: 'md2pdf-visibility', revision: expectedRevision, visible: true }, '*'), { once: true });
  cover.srcdoc = snapshot;
  if (!await ready || previewFormatCover !== shield || revision !== expectedRevision || preview.ownerDocument !== document) { clearPreviewFormatCover(); return false; }
  shield.style.opacity = '1';
  await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  return previewFormatCover === shield && revision === expectedRevision;
}
// A menu can outlive its originating preview; check the snapshot again on use.
document.addEventListener('md-preview-format-apply', async event => {
  const data = event.detail;
  if (!data || data.revision !== revision || previewRevision !== revision || !window.__MD2PDF_PREVIEW_READY__
    || preview.ownerDocument !== document || editor.value !== previewFormatSource || !data.mapped) return;
  const matches = previewFormatMap.filter(item => item.id === data.mapped.item?.id);
  if (matches.length !== 1 || matches[0] !== data.mapped.item) return;
  const current = revision;
  const { formatPreviewSelection } = await import('./preview-format.mjs');
  if (current !== revision || previewRevision !== revision || editor.value !== previewFormatSource) return;
  const change = formatPreviewSelection(previewFormatSource, data.mapped, data.format);
  if (change && window.mdEditor) {
    const covered = await coverPreview(current);
    if (current !== revision || previewRevision !== current || editor.value !== previewFormatSource || preview.ownerDocument !== document) { clearPreviewFormatCover(); return; }
    // The snapshot prevents a flash during rendering, but does not validate the edit.
    if (!covered) clearPreviewFormatCover();
    const position = data.position;
    if (position && Number.isFinite(position.ratio)) {
      let from = position.from;
      if (Number.isSafeInteger(from)) from = from <= change.from ? from : from >= change.to ? from + change.insert.length - (change.to - change.from) : change.from;
      previewFormatRestore = { revision: revision + 1, position: { from, anchorRatio: position.anchorRatio, offset: 0, ratio: position.ratio }, selection: { from: change.selectionFrom, to: change.selectionTo } };
    }
    if (!previewFormatRestore) { clearPreviewFormatCover(); return; }
    previewFormatCoverTimer = setTimeout(clearPreviewFormatCover, 15000);
    window.mdEditor.replaceRange(change.from, change.to, change.insert);
  }
});
