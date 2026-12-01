(() => {
  'use strict';
  const categories = { editor: '编辑与草稿', preview: '预览与导出', cloud: '云文件', templates: '模板库', system: '应用与更新' };
  const levels = { success: '成功', info: '提示', warning: '警告', error: '错误' };
  const storageKey = 'md2pdf.message-center.v1';
  const clean = (value, max) => typeof value === 'string' ? value.replace(/[\s\u0000-\u001f\u007f]+/g, ' ').trim().slice(0, max) : '';
  const messageTime = value => Number.isFinite(new Date(Number(value)).getTime()) && Number(value) > 0 ? Number(value) : Date.now();
  const valid = item => item && Object.hasOwn(categories, item.category) && Object.hasOwn(levels, item.level) && clean(item.text, 200);
  let items = [];
  try {
    const stored = JSON.parse(sessionStorage.getItem(storageKey) || '[]');
    if (Array.isArray(stored)) items = stored.filter(valid).slice(0, 50).map(item => ({ category: item.category, level: item.level, text: clean(item.text, 200), key: clean(item.key, 100), time: messageTime(item.time), count: Math.max(1, Number(item.count) || 1), unread: item.unread === true }));
  } catch (_) { /* Storage may be unavailable. */ }
  let previous = null;
  let category = 'all';
  let unreadOnly = false;
  const save = () => { try { sessionStorage.setItem(storageKey, JSON.stringify(items)); } catch (_) { /* Keep the in-memory history. */ } };
  const trigger = document.querySelector('.md-messages-trigger');
  if (!trigger) return;
  const panel = document.createElement('section');
  panel.id = 'md-messages-panel';
  panel.className = 'md-messages-panel';
  panel.setAttribute('role', 'dialog');
  panel.setAttribute('aria-label', '消息中心');
  panel.hidden = true;
  panel.innerHTML = '<div class="md-messages-head"><strong>消息中心</strong><button type="button" data-action="close" aria-label="关闭消息中心">×</button></div><div class="md-messages-controls"><label><span class="sr-only">消息分类</span><select aria-label="消息分类"><option value="all">全部分类</option></select></label><button type="button" data-action="unread" aria-pressed="false">未读</button><button type="button" data-action="read">全部已读</button></div><ul class="md-messages-list"></ul><div class="md-messages-foot"><button type="button" data-action="clear">清空历史</button><button type="button" data-action="undo" hidden>撤销清空</button></div>';
  document.body.appendChild(panel);
  const select = panel.querySelector('select');
  Object.entries(categories).forEach(([value, label]) => { const option = document.createElement('option'); option.value = value; option.textContent = label; select.appendChild(option); });
  const list = panel.querySelector('ul');
  const dot = trigger.querySelector('.md-messages-dot');
  function render() {
    dot.hidden = !items.some(item => item.unread);
    trigger.setAttribute('aria-label', dot.hidden ? '消息中心' : '消息中心，有未读消息');
    if (panel.hidden) return;
    list.replaceChildren();
    const shown = items.filter(item => (category === 'all' || item.category === category) && (!unreadOnly || item.unread));
    if (!shown.length) { const empty = document.createElement('li'); empty.className = 'md-messages-empty'; empty.textContent = '暂无消息'; list.appendChild(empty); }
    shown.forEach(item => {
      const row = document.createElement('li');
      row.className = 'md-messages-item';
      const meta = document.createElement('div'); meta.className = 'md-messages-meta';
      const label = document.createElement('span'); label.textContent = `${categories[item.category]} · ${levels[item.level]}${item.unread ? ' · 未读' : ''}`;
      const time = document.createElement('time'); time.dateTime = new Date(item.time).toISOString(); time.textContent = new Date(item.time).toLocaleString();
      meta.append(label, time);
      const text = document.createElement('div'); text.className = 'md-messages-text'; text.textContent = item.text;
      row.append(meta, text);
      if (item.count > 1) { const count = document.createElement('small'); count.textContent = `发生 ${item.count} 次`; row.appendChild(count); }
      list.appendChild(row);
    });
    panel.querySelector('[data-action="undo"]').hidden = !previous;
    panel.querySelector('[data-action="clear"]').disabled = items.length === 0;
    panel.querySelector('[data-action="read"]').disabled = dot.hidden;
  }
  function open() { panel.hidden = false; trigger.setAttribute('aria-expanded', 'true'); render(); panel.querySelector('select').focus(); }
  function close() { panel.hidden = true; trigger.setAttribute('aria-expanded', 'false'); trigger.focus(); }
  function publish(input) {
    if (!valid(input)) return;
    const text = clean(input.text, 200), key = clean(input.key, 100);
    const index = key ? items.findIndex(item => item.category === input.category && item.key === key) : -1;
    const match = items[index];
    const identical = match && match.level === input.level && match.text === text;
    if (identical) items.splice(index, 1);
    items.unshift({ category: input.category, level: input.level, text, key, time: Date.now(), count: identical ? match.count + 1 : 1, unread: identical ? match.unread : input.level === 'warning' || input.level === 'error' });
    items = items.slice(0, 50); save(); render();
  }
  trigger.addEventListener('click', () => panel.hidden ? open() : close());
  select.addEventListener('change', () => { category = select.value; render(); });
  panel.addEventListener('click', event => {
    const action = event.target.closest('button')?.dataset.action;
    if (action === 'close') close();
    if (action === 'unread') { unreadOnly = !unreadOnly; event.target.setAttribute('aria-pressed', String(unreadOnly)); render(); }
    if (action === 'read') { items.forEach(item => { item.unread = false; }); save(); render(); }
    if (action === 'clear') { previous = items; items = []; save(); render(); }
    if (action === 'undo' && previous) { items = [...items, ...previous].slice(0, 50); previous = null; save(); render(); }
  });
  document.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || panel.hidden) return;
    event.preventDefault();
    event.stopImmediatePropagation();
    close();
  }, true);
  document.addEventListener('pointerdown', event => { if (!panel.hidden && !panel.contains(event.target) && !trigger.contains(event.target)) { panel.hidden = true; trigger.setAttribute('aria-expanded', 'false'); } });
  window.mdMessages = { publish, open };
  render();
})();
