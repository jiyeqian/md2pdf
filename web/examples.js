'use strict';

// 模板库与编辑器共用 / 页面，模板视图通过 history.state 导航。
(() => {
  const appFetch = (...args) => window.__MD2PDF_STATIC_BASE__ ? import('./runtime-request.mjs').then(runtime => runtime.appFetch(...args)) : fetch(...args);
  const report = (key, text, level = 'info') => window.mdStatus?.set('system', 'templates:' + key, text, {category:'templates', level});
  const workspacePath = () => window.__MD2PDF_STATIC_BASE__ ? new URL(window.__MD2PDF_STATIC_BASE__).pathname : '/';
  const HANDOFF_KEY = 'md2pdf:handoff';
  const DRAFT_KEY = 'md2pdf:draft';
  const root = document.querySelector('.template-library-page');
  if (!root) return;

  const listEl = root.querySelector('#example-list');
  const listStatus = root.querySelector('#list-status');
  const viewLinks = document.querySelectorAll('.topbar-actions [data-view-link]');
  const shortTemplateNames = { general: '通用文档', paper: '学术论文', gb: '国家标准', jjf: '国家规范', skill: '技能文档' };
  const templateOrder = ['general', 'paper', 'gb', 'jjf', 'skill'];
  let catalog = [];
  let revision = 0;
  let currentTemplateRefresh = 0;
  const rendered = new Map();
  const previewFrames = new Map();
  const previewChoices = new Map();

  function setStatus(message, error = false) {
    listStatus.textContent = window.mdMessages?.formatText?.(message) ?? message;
    listStatus.dataset.error = String(error);
  }

  function readDraft() {
    try { return JSON.parse(sessionStorage.getItem(DRAFT_KEY) || 'null'); }
    catch { return null; }
  }

  async function refreshCurrentTemplate() {
    const refresh = ++currentTemplateRefresh;
    const draft = readDraft();
    let type = draft?.previewType || '';
    if (!type && draft?.md) {
      try {
        const response = await appFetch('/api/resolve', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ md: draft.md, opts: draft.opts?.type ? { type: draft.opts.type } : {} }),
        });
        if (response.ok) ({ type } = await response.json());
      } catch { /* 识别不可用时仍可浏览模板 */ }
    }
    if (refresh !== currentTemplateRefresh) return;
    const match = catalog.find(item => item.type === type && item.id === draft?.templateId)
      || catalog.find(item => item.type === type);
    for (const example of catalog) {
      example.current = example === match;
      const card = listEl.querySelector(`[data-id="${CSS.escape(example.id)}"]`);
      if (!card) continue;
      card.setAttribute('aria-current', String(example.current));
      card.dataset.currentTemplate = String(example.current);
      const badge = card.querySelector('.type-badge');
      badge.classList.toggle('is-current', example.current);
      updateBadgeTip(badge, example);
    }
  }

  function injectRevision(html, rev) {
    const cardCss = '@media screen { html.md2pdf-template-card, html.md2pdf-template-card body { overflow-anchor: none !important; } html.md2pdf-template-card body { padding: 12px 0 !important; } }';
    return String(html)
      .replace('var MD2PDF_PREVIEW_REVISION = 0;', `var MD2PDF_PREVIEW_REVISION = ${rev};`)
      .replace('var MD2PDF_PREVIEW_MANAGED = false;', 'var MD2PDF_PREVIEW_MANAGED = true;')
      .replace('style.textContent = PREVIEW_CSS;', `document.documentElement.classList.add('md2pdf-template-card'); style.textContent = PREVIEW_CSS + ${JSON.stringify(cardCss)};`)
      .replace('Math.min(1, (document.documentElement.clientWidth - 24) / page.offsetWidth)', '((document.documentElement.clientWidth - 24) / page.offsetWidth)')
      .replace("parent.postMessage({type:'md2pdf-ready'", "scrollTo(0, 0); parent.postMessage({type:'md2pdf-ready'")
      .replaceAll("type:'md2pdf-ready'", `type:'md2pdf-ready',revision:${rev}`)
      .replaceAll("type:'md2pdf-error'", `type:'md2pdf-error',revision:${rev}`);
  }

  function navigate(view, push = true) {
    const editorView = document.querySelector('[data-view="editor"]');
    if (view === 'editor' && !editorView) { location.assign('/'); return; }
    if (push) history.pushState({ ...(history.state || {}), md2pdfView: view }, '', workspacePath());
    const libraryView = root.querySelector('.template-library-view');
    if (editorView) editorView.hidden = view !== 'editor';
    const messagesView = document.querySelector('[data-view="messages"]');
    if (messagesView) messagesView.hidden = view !== 'messages';
    root.hidden = view !== 'templates';
    libraryView.hidden = view !== 'templates';
    for (const link of viewLinks) {
      if (link.dataset.viewLink === view) link.setAttribute('aria-current', 'page');
      else link.removeAttribute('aria-current');
    }
    document.title = view === 'templates' ? '模板库 · md2pdf' : view === 'messages' ? '消息 · md2pdf' : 'md2pdf';
    if (view === 'messages') window.dispatchEvent(new Event('md2pdf-messages-view'));
    document.body.classList.toggle('show-template-library', view === 'templates');
    if (view === 'templates') {
      if (!catalog.length) loadCatalog();
      else refreshCurrentTemplate();
    }
    if (view === 'editor') {
      window.dispatchEvent(new Event('resize'));
      window.dispatchEvent(new Event('md2pdf-editor-view'));
    }
  }

  document.addEventListener('click', async event => {
    const link = event.target.closest('[data-view-link]');
    if (!link) return;
    event.preventDefault();
    if (link.dataset.viewLink !== 'messages') {
      try { await window.mdDrafts?.flush(); } catch { return; }
    }
    navigate(link.dataset.viewLink);
  });
  root.addEventListener('click', async event => {
    const button = event.target.closest('[data-create-template]');
    if (!button || button.disabled) return;
    const id = button.dataset.createTemplate;
    const meta = catalog.find(entry => entry.id === id);
    if (!meta || !await window.mdConfirmTemplate()) return;
    report('create', '');
    try { await createFromTemplate(meta); }
    catch (error) {
      report('create', '无法从模板创建文档。', 'error');
    }
  });
  async function createFromTemplate(meta) {
    await window.mdDrafts?.flush();
    const data = await loadExample(meta, false);
    sessionStorage.setItem(HANDOFF_KEY, JSON.stringify({
      id: meta.id, md: data.md, type: data.type || meta.type || '',
      title: meta.title || '', replaceConfirmed: true,
    }));
    navigate('editor');
  }
  window.mdCreateFromTemplate = createFromTemplate;
  window.addEventListener('md2pdf-editor-view', () => {
    let handoff;
    try { handoff = JSON.parse(sessionStorage.getItem(HANDOFF_KEY) || 'null'); }
    catch { handoff = null; }
    if (handoff?.md) window.dispatchEvent(new Event('md2pdf-template-created'));
  });
  window.addEventListener('popstate', event => navigate(['templates', 'messages'].includes(event.state?.md2pdfView) ? event.state.md2pdfView : 'editor', false));
  window.addEventListener('message', event => {
    const state = previewFrames.get(event.source);
    if (!state || event.data?.revision !== state.revision) return;
    if (event.data.type === 'md2pdf-ready') {
      report('preview', '模板实时预览已生成。', 'success');
      state.image.hidden = true;
      state.frame.style.opacity = '1';
    }
    else if (event.data.type === 'md2pdf-error') {
      report('preview', '模板实时预览失败。', 'error');
    }
  });
  if (!window.__MD2PDF_STATIC_BASE__ && location.pathname !== '/') history.replaceState({ ...(history.state || {}), md2pdfView: 'templates' }, '', '/');

  function updateBadgeTip(badge, example) {
    const fullTitle = example.title || example.id;
    if (example.current) badge.title = `当前模板：${fullTitle}`;
    else if (fullTitle !== badge.textContent) badge.title = fullTitle;
    else badge.removeAttribute('title');
  }

  function createCard(example) {
    const item = document.createElement('li');
    item.className = 'example-card';
    item.dataset.id = example.id;
    item.setAttribute('aria-current', String(Boolean(example.current)));
    item.dataset.currentTemplate = String(Boolean(example.current));

    const heading = document.createElement('div');
    heading.className = 'panel-heading example-card-heading';
    const copy = document.createElement('div');
    copy.className = 'example-card-copy';
    const badge = document.createElement('span');
    badge.className = 'type-badge';
    const templateName = shortTemplateNames[example.id] || Array.from(example.title || example.id).slice(0, 4).join('');
    badge.textContent = templateName;
    updateBadgeTip(badge, example);
    if (example.current) badge.classList.add('is-current');
    const title = document.createElement('h3');
    title.textContent = example.title || example.id;
    window.mdOverflowTip?.(title);
    const summary = document.createElement('p');
    summary.textContent = example.description || '';
    window.mdOverflowTip?.(summary);
    copy.append(title, summary);

    const create = document.createElement('button');
    create.type = 'button';
    create.className = 'icon-button template-create-button';
    create.dataset.createTemplate = example.id;
    create.disabled = false;
    create.setAttribute('aria-label', '从该模板创建');
    create.title = '从该模板创建';
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.classList.add('btn-icon');
    icon.setAttribute('viewBox', '0 0 20 20');
    icon.setAttribute('aria-hidden', 'true');
    icon.setAttribute('focusable', 'false');
    icon.setAttribute('fill', 'none');
    icon.setAttribute('stroke', 'currentColor');
    icon.setAttribute('stroke-width', '1.6');
    icon.setAttribute('stroke-linecap', 'round');
    icon.setAttribute('stroke-linejoin', 'round');
    for (const d of [
      'M3 3h14v14H3zM3 7h14M8 7v10',
      'M10.5 12h4M12.5 10v4',
    ]) {
      const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
      path.setAttribute('d', d);
      icon.append(path);
    }
    create.append(icon);
    const toggleLabel = document.createElement('label');
    toggleLabel.className = 'template-preview-toggle';
    const toggle = document.createElement('input');
    toggle.type = 'checkbox';
    toggle.setAttribute('role', 'switch');
    toggle.setAttribute('aria-label', '实时预览');
    toggle.checked = previewChoices.get(example.id) ?? example.id === 'general';
    const hint = document.createElement('span');
    hint.className = 'template-preview-hint';
    hint.textContent = '实时预览 · 开启后可滚动查看全文';
    hint.id = `preview-hint-${example.id}`;
    toggle.setAttribute('aria-describedby', hint.id);
    toggleLabel.addEventListener('click', () => toggleLabel.classList.add('hint-dismissed'));
    toggleLabel.addEventListener('mouseleave', () => toggleLabel.classList.remove('hint-dismissed'));
    toggleLabel.append(toggle, hint);
    heading.append(badge, toggleLabel, create);

    const preview = document.createElement('div');
    preview.className = 'template-card-preview';
    const image = document.createElement('img');
    image.className = 'template-card-snapshot';
    image.src = `/template-previews/${example.id}.png`;
    image.alt = `模板首页：${example.title || example.id}`;
    image.decoding = 'async';
    image.loading = 'lazy';
    preview.append(image);
    item.append(heading, copy, preview);

    const card = { item, preview, image, frame: null, create, toggle, generation: 0, controller: null };
    toggle.addEventListener('change', () => {
      previewChoices.set(example.id, toggle.checked);
      updatePreview(example, card);
    });
    return card;
  }

  function renderCards() {
    listEl.replaceChildren();
    const cards = new Map();
    for (const example of catalog) {
      const card = createCard(example);
      cards.set(example.id, card);
      listEl.append(card.item);
    }
    listEl.setAttribute('aria-busy', 'false');
    for (const example of catalog) {
      const card = cards.get(example.id);
      if (card.toggle.checked) updatePreview(example, card);
    }
  }

  async function loadExample(example, live = true, signal) {
    let data = rendered.get(example.id);
    if (!data) {
      const response = await appFetch('/api/example?id=' + encodeURIComponent(example.id));
      if (!response.ok) throw new Error(`模板加载失败（${response.status}）`);
      data = await response.json();
      rendered.set(example.id, data);
    }
    if (!live || data.rendered) return data;
    const renderResponse = await appFetch('/api/render', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ md: data.md, opts: data.type ? { type: data.type } : {} }),
      signal,
      md2pdfConsumer: `template:${example.id}`,
    });
    if (!renderResponse.ok) {
      const detail = await renderResponse.json().catch(() => ({}));
      throw new Error(detail.error || `预览失败（${renderResponse.status}）`);
    }
    data.rendered = await renderResponse.json();
    rendered.set(example.id, data);
    return data;
  }

  async function updatePreview(example, card) {
    const generation = ++card.generation;
    card.controller?.abort();
    card.controller = null;
    if (card.frame) {
      previewFrames.delete(card.frame.contentWindow);
      card.frame.remove();
      card.frame = null;
    }
    card.image.hidden = false;
    if (!card.toggle.checked) { report('preview', ''); return; }
    report('preview', '生成模板实时预览…');
    const controller = new AbortController();
    card.controller = controller;
    try {
      const data = await loadExample(example, true, controller.signal);
      if (generation !== card.generation || !card.toggle.checked) return;
      const frame = document.createElement('iframe');
      frame.className = 'template-card-frame';
      frame.title = `模板排版预览：${example.title || example.id}`;
      frame.setAttribute('sandbox', 'allow-scripts');
      frame.setAttribute('referrerpolicy', 'no-referrer');
      // visibility:hidden 会阻塞 iframe 的分页；用透明度等待完成信号。
      frame.style.opacity = '0';
      card.frame = frame;
      card.preview.append(frame);
      const frameRevision = ++revision;
      previewFrames.set(frame.contentWindow, { revision: frameRevision, image: card.image, frame });
      frame.addEventListener('load', () => frame.contentWindow?.postMessage({
        type: 'md2pdf-visibility', revision: frameRevision, visible: true,
      }, '*'), { once: true });
      frame.srcdoc = injectRevision(data.rendered.html, frameRevision);
    } catch (error) {
      if (generation !== card.generation) return;
      report('preview', '模板实时预览失败。', 'error');
    }
  }

  async function loadCatalog() {
    report('catalog', '');
    try {
      const response = await appFetch('/api/examples');
      if (!response.ok) throw new Error(`模板目录加载失败（${response.status}）`);
      const data = await response.json();
      catalog = Array.isArray(data) ? data : data.examples || [];
      catalog.sort((a, b) => {
        const aIndex = templateOrder.indexOf(a.id);
        const bIndex = templateOrder.indexOf(b.id);
        return (aIndex < 0 ? templateOrder.length : aIndex) - (bIndex < 0 ? templateOrder.length : bIndex);
      });
      window.md2pdfTemplateTitles = Object.fromEntries(catalog.map(item => [item.id, item.title || item.id]));
      await refreshCurrentTemplate();
      setStatus(`${catalog.length} 个模板`);
      renderCards();
    } catch (error) {
      setStatus('');
      report('catalog', '模板列表加载失败。', 'error');
      listEl.setAttribute('aria-busy', 'false');
    }
  }

  window.addEventListener('DOMContentLoaded', () => {
    const requestedTemplateView = window.__MD2PDF_INITIAL_VIEW__ === 'templates'
      || new URLSearchParams(location.search).get('view') === 'templates';
    const initial = requestedTemplateView ? 'templates' : ['templates', 'messages'].includes(history.state?.md2pdfView) ? history.state.md2pdfView : 'editor';
    // 首次进入保留推广参数，统计模块只提取白名单类别；之后导航沿用干净路径。
    history.replaceState({ ...(history.state || {}), md2pdfView: initial }, '', workspacePath() + location.search);
    navigate(initial, false);
  });
})();
