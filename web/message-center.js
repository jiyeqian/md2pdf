(() => {
  'use strict';
  const sources = { editor: '编辑区', preview: '预览区', cloud: '云文件', templates: '模板库', system: '系统' };
  const levels = { info: '信息', success: '成功', warning: '警告', error: '错误' };
  const storageKey = 'md2pdf.message-center.v1';
  const valid = item => item && Object.hasOwn(sources, item.source || item.category) && Object.hasOwn(levels, item.level) && typeof item.text === 'string' && item.text.trim();
  const recordId = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, '0')).join('');
  const normalize = item => ({ source: item.source || item.category, category: item.category || item.source, level: item.level, text: item.text, key: typeof item.key === 'string' ? item.key : '', time: Number(item.time) > 0 && Number.isFinite(new Date(Number(item.time)).getTime()) ? Number(item.time) : Date.now(), id: item.id || recordId(), count: Math.max(1, Number(item.count) || 1), unread: item.unread === true, run: typeof item.run === 'string' ? item.run : '', resolved: item.resolved === true });
  let items = [], previous = null, source = 'all', level = 'all', unreadOnly = false, db, initialized = false, lastTime = 0;
  const trigger = document.querySelector('.md-messages-trigger');
  if (!trigger) return;
  const panel = document.createElement('section');
  panel.id = 'md-messages-panel';
  panel.dataset.view = 'messages';
  panel.className = 'md-messages-panel';
  panel.hidden = true;
  panel.setAttribute('aria-label', '消息');
  panel.innerHTML = `
    <main class="md-messages-main">
      <div class="md-messages-controls">
        <div class="md-messages-filters">
          <div class="md-messages-tags" role="group" aria-label="按来源筛选" data-filter="source"></div>
          <div class="md-messages-tags" role="group" aria-label="按级别筛选" data-filter="level"></div>
          <button type="button" data-action="unread" aria-pressed="false">仅未读</button>
        </div>
        <div class="md-messages-actions">
          <button type="button" data-action="read">全部已读</button>
          <button type="button" data-action="clear">清空历史</button>
          <button type="button" data-action="undo" hidden>撤销清空</button>
        </div>
      </div>
      <div class="md-messages-table" role="table" aria-label="消息列表">
        <div class="md-messages-columns" role="row" aria-rowindex="1"></div>
        <div class="md-messages-viewport" tabindex="0" aria-label="滚动查看消息">
          <div class="md-messages-list" role="rowgroup"></div>
          <p class="md-messages-empty" role="status" hidden>暂无消息</p>
        </div>
      </div>
    </main>`;
  document.body.insertBefore(panel, document.querySelector('.app-bottom'));
  const list = panel.querySelector('.md-messages-list');
  const table = panel.querySelector('.md-messages-table');
  const viewport = panel.querySelector('.md-messages-viewport');
  const empty = panel.querySelector('.md-messages-empty');
  const dot = trigger.querySelector('.md-messages-dot');
  const header = panel.querySelector('.md-messages-columns');
  const columns = {time:'时间', source:'来源', level:'级别', text:'消息'};
  const sourceOrder = Object.keys(sources), levelOrder = Object.keys(levels);
  const textOrder = new Intl.Collator('zh-CN', {numeric:true});
  const dates = new Intl.DateTimeFormat('zh-CN', {year:'numeric', month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false});
  let sortColumn = 'time', ascending = false, shown = [], renderFrame = 0;
  let firstRendered = -1, lastRendered = -1;
  function action(label, data) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    Object.assign(button.dataset, data);
    return button;
  }
  for (const [filter, values] of [['source', sources], ['level', levels]]) {
    const group = panel.querySelector(`[data-filter="${filter}"]`);
    for (const [value, label] of [['all', filter === 'source' ? '全部来源' : '全部级别'], ...Object.entries(values)]) {
      const button = action(label, {filter, value});
      button.setAttribute('aria-pressed', String(value === 'all'));
      group.append(button);
    }
  }
  for (const [key, label] of Object.entries(columns)) {
    const cell = document.createElement('div');
    cell.setAttribute('role', 'columnheader');
    cell.append(action(label, {sort:key}));
    header.append(cell);
  }
  let pending = Promise.resolve();
  const channel = typeof BroadcastChannel === 'function' ? new BroadcastChannel('md2pdf-message-history') : null;
  const save = (puts = [], deletes = []) => {
    if (!initialized) return Promise.resolve();
    const snapshot = db ? null : items.map(item => ({...item}));
    const writes = puts.map(item => ({...item}));
    pending = pending.then(() => new Promise(resolve => {
      if (!db) { try { localStorage.setItem(storageKey, JSON.stringify(snapshot)); } catch (_) {} resolve(); return; }
      const transaction = db.transaction('records', 'readwrite'), store = transaction.objectStore('records');
      for (const id of deletes) store.delete(id);
      for (const item of writes) store.put(item);
      transaction.oncomplete = () => { channel?.postMessage('changed'); resolve(); };
      transaction.onerror = transaction.onabort = () => resolve();
    })).catch(() => {});
    return pending;
  };
  function readRecords() {
    return new Promise(resolve => {
      if (!db) return resolve([]);
      const request = db.transaction('records').objectStore('records').getAll();
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => resolve([]);
    });
  }
  if (channel) channel.onmessage = async () => {
    if (!initialized || !db) return;
    const write = pending;
    await write;
    const records = await readRecords();
    if (write !== pending) return;
    items = records.filter(valid).map(normalize).sort((a, b) => b.time - a.time);
    render();
  };
  function rowHeight() {
    return parseFloat(getComputedStyle(list).getPropertyValue('--md-message-row-height'));
  }
  function render() {
    dot.hidden = !items.some(item => item.unread);
    trigger.setAttribute('aria-label', dot.hidden ? '消息' : '消息，有未读消息');
    if (panel.hidden) return;

    const height = rowHeight();
    const anchorIndex = Math.floor(viewport.scrollTop / height);
    const anchor = viewport.scrollTop > 0 ? shown[anchorIndex]?.id : '';
    const offset = viewport.scrollTop % height;
    const runs = new Map();
    shown = [];
    for (const item of items) {
      if ((source !== 'all' && item.source !== source) || (level !== 'all' && item.level !== level) || (unreadOnly && !item.unread)) continue;
      if (!item.run || item.level !== 'info') {
        shown.push(item);
        continue;
      }
      if (!runs.has(item.run)) {
        const row = {...item, id:'run:' + item.run, steps:[]};
        shown.push(row);
        runs.set(item.run, row);
      }
      runs.get(item.run).steps.push(item);
    }
    const compare = {
      time:(a, b) => a.time - b.time,
      source:(a, b) => sourceOrder.indexOf(a.source) - sourceOrder.indexOf(b.source),
      level:(a, b) => levelOrder.indexOf(a.level) - levelOrder.indexOf(b.level),
      text:(a, b) => textOrder.compare(a.text, b.text)
    }[sortColumn];
    shown.sort((a, b) => (ascending ? 1 : -1) * compare(a, b) || b.time - a.time);
    list.style.height = shown.length * height + 'px';
    const targetIndex = anchor ? shown.findIndex(item => item.id === anchor) : -1;
    if (targetIndex >= 0) viewport.scrollTop = targetIndex * height + offset;
    table.setAttribute('aria-rowcount', String(shown.length + 1));
    empty.hidden = shown.length > 0;
    for (const button of header.querySelectorAll('button')) {
      const active = button.dataset.sort === sortColumn;
      button.parentElement.setAttribute('aria-sort', active ? (ascending ? 'ascending' : 'descending') : 'none');
      button.dataset.direction = active ? (ascending ? '↑' : '↓') : '';
    }
    panel.querySelector('[data-action="undo"]').hidden = !previous;
    panel.querySelector('[data-action="clear"]').disabled = !items.length;
    panel.querySelector('[data-action="read"]').disabled = dot.hidden;
    firstRendered = -1;
    paint();
  }
  function messageCell(node) {
    node.setAttribute('role', 'cell');
    return node;
  }
  function makeRow(item, index) {
    const row = document.createElement('div');
    row.className = 'md-messages-item';
    row.setAttribute('role', 'row');
    row.setAttribute('aria-rowindex', String(index + 2));
    row.dataset.unread = String(item.unread);
    const time = messageCell(document.createElement('time'));
    const date = new Date(item.time);
    time.dateTime = date.toISOString();
    time.textContent = dates.format(date);
    time.title = time.textContent;
    time.dataset.shortTime = time.textContent.split(' ').at(-1);
    const origin = messageCell(document.createElement('span'));
    origin.textContent = sources[item.source];
    const label = messageCell(document.createElement('span'));
    label.className = 'md-messages-level';
    const icon = window.mdStatus?.icon(document, item.level);
    if (icon) label.append(icon);
    label.append(levels[item.level]);
    if (item.unread) {
      const unread = document.createElement('span');
      unread.className = 'md-messages-unread';
      unread.textContent = '未读';
      label.append(unread);
    }
    const cell = messageCell(document.createElement('div'));
    cell.className = 'md-messages-text';
    const message = action(item.text, {entry:item.id});
    message.title = item.text;
    if (item.steps?.length > 1) message.setAttribute('aria-label', item.text + '，查看 ' + item.steps.length + ' 个步骤');
    cell.append(message);
    const annotation = item.resolved ? '已恢复' : item.steps?.length > 1 ? item.steps.length + ' 步' : item.count > 1 ? '×' + item.count : '';
    if (annotation) {
      const label = document.createElement('small');
      label.textContent = annotation;
      cell.append(label);
    }
    row.append(time, origin, label, cell);
    return row;
  }
  function paint() {
    if (panel.hidden) return;
    const height = rowHeight();
    const scroll = viewport.scrollTop;
    const start = Math.max(0, Math.floor(scroll / height) - 5);
    const end = Math.min(shown.length, Math.ceil((scroll + viewport.clientHeight) / height) + 5);
    if (firstRendered === start && lastRendered === end) return;
    firstRendered = start;
    lastRendered = end;
    const fragment = document.createDocumentFragment();
    const windowRows = document.createElement('div');
    windowRows.className = 'md-messages-window';
    windowRows.setAttribute('role', 'presentation');
    windowRows.style.top = start * height + 'px';
    for (let index = start; index < end; index++) windowRows.append(makeRow(shown[index], index));
    fragment.append(windowRows);
    list.replaceChildren(fragment);
  }
  function schedulePaint() {
    if (renderFrame) return;
    renderFrame = requestAnimationFrame(() => {
      renderFrame = 0;
      paint();
    });
  }
  viewport.addEventListener('scroll', schedulePaint, {passive:true});
  new ResizeObserver(() => { if (!panel.hidden) render(); }).observe(viewport);

  function showEntry(item, button) {
    if (window.mdStatus?.showDetails) {
      window.mdStatus.showDetails(button, {
        text:item.text,
        renderDetails(dialog) {
          if (item.steps?.length > 1) {
            const steps = document.createElement('ol');
            for (const step of [...item.steps].reverse()) {
              const row = document.createElement('li');
              row.textContent = step.text + (step.count > 1 ? ' ×' + step.count : '');
              steps.append(row);
            }
            dialog.append(steps);
          }
          if (item.unread) {
            const read = action('标为已读', {});
            read.className = 'template-confirm-cancel';
            read.addEventListener('click', () => { item.unread = false; save([item]); read.disabled = true; render(); });
            dialog.append(read);
          }
        }
      });
    }
  }
  function publish(input) {
    if (!valid(input)) return;
    const item = normalize({...input, time: lastTime = Math.max(Date.now(), lastTime + 1), unread: input.level === 'warning' || input.level === 'error'});
    const index = item.key ? items.findIndex(old => old.source === item.source && old.key === item.key && old.level === item.level && old.text === item.text && old.run === item.run && !old.resolved) : -1;
    if (index >= 0) { const [old] = items.splice(index, 1); item.id = old.id; item.count = old.count + 1; item.unread = old.unread || item.unread; }
    items.unshift(item); save([item]); render();
  }
  function resolve(category, key, scope) {
    const item = items.find(item => item.source === category && item.key === key && (!scope || item.run === scope) && !item.resolved && ['warning', 'error'].includes(item.level));
    if (item) { item.resolved = true; save([item]); render(); }
  }
  panel.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const { action:command, entry, filter, value, sort } = button.dataset;
    if (entry) {
      const item = shown.find(candidate => candidate.id === entry);
      if (item) showEntry(item, button);
      return;
    }
    if (filter) {
      if (filter === 'source') source = value;
      else level = value;
      for (const tag of button.parentElement.children) tag.setAttribute('aria-pressed', String(tag === button));
    }
    if (sort) {
      ascending = sort === sortColumn ? !ascending : sort !== 'time';
      sortColumn = sort;
    }
    if (command === 'unread') {
      unreadOnly = !unreadOnly;
      button.setAttribute('aria-pressed', String(unreadOnly));
    }
    if (command === 'read') {
      const changed = items.filter(item => item.unread);
      changed.forEach(item => { item.unread = false; });
      save(changed);
    }
    if (command === 'clear') { previous = items; items = []; save([], previous.map(item => item.id)); }
    if (command === 'undo' && previous) { items = [...items, ...previous].sort((a, b) => b.time - a.time); save(previous); previous = null; }
    if (filter || sort || command === 'unread' || command === 'clear') viewport.scrollTop = 0;
    render();
  });
  window.addEventListener('md2pdf-messages-view', () => { render(); viewport.focus({preventScroll:true}); });
  const ready = new Promise(resolve => {
    try {
      const request = indexedDB.open('md2pdf-messages', 2);
      request.onupgradeneeded = () => { if (!request.result.objectStoreNames.contains('history')) request.result.createObjectStore('history'); if (!request.result.objectStoreNames.contains('records')) request.result.createObjectStore('records', {keyPath:'id'}); };
      request.onerror = request.onblocked = () => resolve(null);
      request.onsuccess = async () => { db = request.result; const records = await readRecords(); if (records.length) return resolve(records); const read = db.transaction('history').objectStore('history').get('items'); read.onsuccess = () => resolve(read.result); read.onerror = () => resolve(null); };
    } catch (_) { resolve(null); }
  }).then(stored => {
    if (!Array.isArray(stored)) {
      try { stored = JSON.parse(localStorage.getItem(storageKey) || sessionStorage.getItem(storageKey) || '[]'); } catch (_) { stored = []; }
    }
    if (Array.isArray(stored)) items = [...items, ...stored.filter(valid).map(normalize)].sort((a, b) => b.time - a.time);
    lastTime = items.reduce((latest, item) => Math.max(latest, item.time), lastTime);
    initialized = true;
    save(items).then(() => {
      if (db) { const transaction = db.transaction('history', 'readwrite'); transaction.objectStore('history').put([], 'items'); }
    });
    render();
  });
  window.mdMessages = { publish, resolve, levelMeta: value => ({ label: levels[value] || levels.info }), ready, open: () => trigger.click() };
  render();
})();
