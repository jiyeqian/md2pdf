(() => {
  'use strict';
  const sources = { editor: '编辑与草稿', preview: '预览与导出', cloud: '云文件', templates: '模板库', system: '应用与更新' };
  const levels = { success: '成功', info: '信息', warning: '警告', error: '错误' };
  const storageKey = 'md2pdf.message-center.v1';
  const valid = item => item && Object.hasOwn(sources, item.source || item.category) && Object.hasOwn(levels, item.level) && typeof item.text === 'string' && item.text.trim();
  const recordId = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, '0')).join('');
  const normalize = item => ({ source: item.source || item.category, category: item.category || item.source, level: item.level, text: item.text, key: typeof item.key === 'string' ? item.key : '', time: Number(item.time) > 0 && Number.isFinite(new Date(Number(item.time)).getTime()) ? Number(item.time) : Date.now(), id: item.id || recordId(), count: Math.max(1, Number(item.count) || 1), unread: item.unread === true });
  let items = [], previous = null, source = 'all', level = 'all', unreadOnly = false, limit = 30, db, initialized = false, lastTime = 0;
  const trigger = document.querySelector('.md-messages-trigger');
  if (!trigger) return;
  const panel = document.createElement('section');
  panel.id = 'md-messages-panel';
  panel.dataset.view = 'messages';
  panel.className = 'md-messages-panel';
  panel.hidden = true;
  panel.innerHTML = '<main class="md-messages-main"><h2 tabindex="-1">消息中心</h2><div class="md-messages-controls"><label>来源 <select data-filter="source"><option value="all">全部来源</option></select></label><label>级别 <select data-filter="level"><option value="all">全部级别</option></select></label><button type="button" data-action="unread" aria-pressed="false">未读</button><button type="button" data-action="read">全部已读</button><button type="button" data-action="clear">清空历史</button><button type="button" data-action="undo" hidden>撤销清空</button></div><div class="md-messages-columns" aria-hidden="true"><span>时间</span><span>来源</span><span>级别</span><span>消息</span></div><ul class="md-messages-list"></ul><button type="button" data-action="more" hidden>加载更多</button></main>';
  document.body.appendChild(panel);
  for (const [filter, values] of [['source', sources], ['level', levels]]) {
    const select = panel.querySelector(`[data-filter="${filter}"]`);
    for (const [value, label] of Object.entries(values)) select.add(new Option(label, value));
    select.addEventListener('change', () => { if (filter === 'source') source = select.value; else level = select.value; limit = 30; render(); });
  }
  const list = panel.querySelector('ul'), dot = trigger.querySelector('.md-messages-dot');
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
  function render() {
    dot.hidden = !items.some(item => item.unread);
    trigger.setAttribute('aria-label', dot.hidden ? '消息中心' : '消息中心，有未读消息');
    if (panel.hidden) return;
    list.replaceChildren();
    const shown = items.filter(item => (source === 'all' || item.source === source) && (level === 'all' || item.level === level) && (!unreadOnly || item.unread));
    if (!shown.length) { const empty = document.createElement('li'); empty.className = 'md-messages-empty'; empty.textContent = '暂无消息'; list.appendChild(empty); }
    for (const item of shown.slice(0, limit)) {
      const row = document.createElement('li'); row.className = 'md-messages-item';
      const time = document.createElement('time');
      const date = new Date(item.time);
      time.dateTime = date.toISOString();
      time.textContent = date.toLocaleString('zh-CN', { hour12:false });
      const origin = document.createElement('span');
      origin.textContent = sources[item.source];
      const label = document.createElement('span');
      const icon = window.mdStatus?.icon(document, item.level);
      if (icon) label.append(icon);
      label.append(levels[item.level] + (item.unread ? ' · 未读' : ''));
      const text = document.createElement('div');
      text.className = 'md-messages-text';
      text.textContent = item.text;
      if (item.count > 1) {
        const count = document.createElement('small');
        count.textContent = '发生 ' + item.count + ' 次';
        text.append(count);
      }
      row.append(time, origin, label, text);
      list.appendChild(row);
    }
    panel.querySelector('[data-action="more"]').hidden = shown.length <= limit;
    panel.querySelector('[data-action="undo"]').hidden = !previous;
    panel.querySelector('[data-action="clear"]').disabled = !items.length;
    panel.querySelector('[data-action="read"]').disabled = dot.hidden;
  }
  function publish(input) {
    if (!valid(input)) return;
    const item = normalize({...input, time: lastTime = Math.max(Date.now(), lastTime + 1), unread: input.level === 'warning' || input.level === 'error'});
    const index = item.key ? items.findIndex(old => old.source === item.source && old.key === item.key && old.level === item.level && old.text === item.text) : -1;
    if (index >= 0) { const [old] = items.splice(index, 1); item.id = old.id; item.count = old.count + 1; item.unread = old.unread || item.unread; }
    items.unshift(item); save([item]); render();
  }
  panel.addEventListener('click', event => {
    const button = event.target.closest('button'), action = button?.dataset.action;
    if (action === 'unread') { unreadOnly = !unreadOnly; button.setAttribute('aria-pressed', String(unreadOnly)); limit = 30; }
    if (action === 'read') { items.forEach(item => { item.unread = false; }); save(items); }
    if (action === 'clear') { previous = items; items = []; save([], previous.map(item => item.id)); }
    if (action === 'undo' && previous) { items = [...items, ...previous]; save(previous); previous = null; }
    if (action === 'more') limit += 30;
    render();
  });
  window.addEventListener('md2pdf-messages-view', () => { render(); panel.querySelector('h2').focus(); });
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
  window.mdMessages = { publish, levelMeta: value => ({ label: levels[value] || levels.info }), ready, open: () => trigger.click() };
  render();
})();
