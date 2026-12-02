(() => {
  'use strict';
  const sources = { editor: '编辑区', preview: '预览区', cloud: '云文件', templates: '模板库', system: '系统' };
  const levels = { info: '信息', success: '成功', warning: '警告', error: '错误' };
  const storageKey = 'md2pdf.message-center.v1';
  const valid = item => item && Object.hasOwn(sources, item.source || item.category) && Object.hasOwn(levels, item.level) && typeof item.text === 'string' && item.text.trim();
  const recordId = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, '0')).join('');
  function normalize(item) {
    const time = Number(item.time);
    return {
      source: item.source || item.category,
      category: item.category || item.source,
      level: item.level,
      text: item.text,
      key: typeof item.key === 'string' ? item.key : '',
      time: time > 0 && Number.isFinite(new Date(time).getTime()) ? time : Date.now(),
      id: item.id || recordId(),
      count: Math.max(1, Number(item.count) || 1),
      unread: item.unread === true,
      run: typeof item.run === 'string' ? item.run : '',
      resolved: item.resolved === true,
      legacyTime: Number(item.legacyTime) || (item.recorded ? 0 : time),
      recorded: Number(item.recorded) || 0,
      order: Number(item.order) || time
    };
  }
  let lastOrder = 0;
  let items = [], previous = null, source = 'all', level = 'all', readFilter = 'all', db, initialized = false;
  const startup = [], memoryTimes = new Map();
  let expandedId = '', expandedIndex = -1, extraHeight = 0;
  const needsStrategy = item => item.level === 'warning' || item.level === 'error';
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
          <div class="md-messages-tags md-messages-reading" role="group" aria-label="按阅读状态筛选">
            <button type="button" data-read-filter="unread" aria-pressed="false">未读</button>
            <button type="button" data-read-filter="read" aria-pressed="false">已读</button>
          </div>
        </div>
        <div class="md-messages-actions">
          <button type="button" data-action="read">已读全部</button>
          <button type="button" data-action="clear">清空消息</button>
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
  const dateOptions = {year:'numeric', month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false};
  const dates = new Intl.DateTimeFormat('zh-CN', dateOptions);
  const preciseDates = new Intl.DateTimeFormat('zh-CN', {...dateOptions, fractionalSecondDigits:3});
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
  function combine(current, earlier) {
    return {
      ...current, count:current.count + earlier.count, recorded:current.recorded + earlier.recorded,
      time:Math.max(current.time, earlier.time), order:Math.max(current.order, earlier.order), legacyTime:Math.max(current.legacyTime || 0, earlier.legacyTime || 0),
      unread:current.unread || earlier.unread
    };
  }
  const occurrencesKey = storageKey + '.occurrences';
  const save = (puts = [], deletes = [], change = {}) => {
    if (!initialized) return Promise.resolve();
    const snapshot = db ? null : items.map(item => ({...item}));
    const writes = puts.map(item => ({...item}));
    pending = pending.then(() => new Promise(resolve => {
      if (!db) {
        try {
          localStorage.setItem(storageKey, JSON.stringify(snapshot));
          localStorage.setItem(occurrencesKey, JSON.stringify([...memoryTimes]));
        } catch (_) {}
        resolve();
        return;
      }
      const transaction = db.transaction(['records', 'occurrences'], 'readwrite');
      const store = transaction.objectStore('records');
      const occurrences = transaction.objectStore('occurrences');
      for (const id of deletes) {
        store.delete(id);
        const cursor = occurrences.index('record').openCursor(IDBKeyRange.only(id));
        cursor.onsuccess = () => {
          if (!cursor.result) return;
          change.removed?.push(cursor.result.value);
          cursor.result.delete();
          cursor.result.continue();
        };
      }
      for (const event of change.restore || []) occurrences.put(event);
      if (change.event) occurrences.add(change.event);
      for (const item of writes) {
        if (!change.event && !change.fields && !change.merge) {
          store.put(item);
          continue;
        }
        const read = store.get(item.id);
        read.onsuccess = () => {
          const current = read.result && normalize(read.result);
          if (!current) {
            if (change.event) store.put({...item, count:1, recorded:1, legacyTime:0});
            else if (change.merge) store.put(item);
          } else if (change.event) {
            store.put({
              ...current,
              count: current.count + 1,
              recorded: current.recorded + 1,
              time: Math.max(current.time, item.time),
              order: Math.max(current.order, item.order)
            });
          } else if (change.merge) {
            store.put(combine(current, item));
          } else {
            for (const field of change.fields) current[field] = item[field];
            store.put(current);
          }
        };
      }
      transaction.oncomplete = () => { channel?.postMessage('changed'); resolve(); };
      transaction.onerror = transaction.onabort = () => resolve();
    })).catch(() => {});
    return pending;
  };
  async function readOccurrences(id) {
    await pending;
    if (!db) return memoryTimes.get(id) || [];
    return new Promise(resolve => {
      const query = db.transaction('occurrences').objectStore('occurrences').index('record').getAll(id);
      query.onsuccess = () => resolve(query.result.map(event => event.time));
      query.onerror = () => resolve([]);
    });
  }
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
    items = records.filter(valid).map(normalize).sort((a, b) => b.order - a.order);
    lastOrder = Math.max(lastOrder, items[0]?.order || 0);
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
    const anchorIndex = indexAt(viewport.scrollTop, height);
    const anchor = viewport.scrollTop > 0 ? shown[anchorIndex]?.id : '';
    const offset = viewport.scrollTop - rowOffset(anchorIndex, height);
    const runs = new Map();
    shown = [];
    for (const item of items) {
      if ((source !== 'all' && item.source !== source) || (level !== 'all' && item.level !== level) || (readFilter !== 'all' && item.unread !== (readFilter === 'unread'))) continue;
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
      time:(a, b) => a.order - b.order,
      source:(a, b) => sourceOrder.indexOf(a.source) - sourceOrder.indexOf(b.source),
      level:(a, b) => levelOrder.indexOf(a.level) - levelOrder.indexOf(b.level),
      text:(a, b) => textOrder.compare(a.text, b.text)
    }[sortColumn];
    shown.sort((a, b) => (ascending ? 1 : -1) * compare(a, b) || b.order - a.order);
    measureExpansion();
    list.style.height = rowOffset(shown.length, height) + 'px';
    const targetIndex = anchor ? shown.findIndex(item => item.id === anchor) : -1;
    if (targetIndex >= 0) viewport.scrollTop = rowOffset(targetIndex, height) + offset;
    table.setAttribute('aria-rowcount', String(shown.length + 1));
    empty.hidden = shown.length > 0;
    for (const button of header.querySelectorAll('button')) {
      const active = button.dataset.sort === sortColumn;
      button.parentElement.setAttribute('aria-sort', active ? (ascending ? 'ascending' : 'descending') : 'none');
      button.dataset.direction = active ? (ascending ? '↑' : '↓') : '';
    }
    panel.querySelector('[data-action="undo"]').hidden = !previous;
    panel.querySelector('[data-action="clear"]').disabled = !initialized || !items.length;
    panel.querySelector('[data-action="read"]').disabled = !initialized || dot.hidden;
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
    if (item.unread) label.setAttribute('aria-label', levels[item.level] + '，未读');
    const cell = messageCell(document.createElement('div'));
    cell.className = 'md-messages-text';
    const steps = item.steps?.length > 1;
    const repeated = item.count > 1;
    const message = needsStrategy(item) || steps || repeated ? action(item.text, {entry:item.id}) : document.createElement('span');
    message.className = 'md-messages-summary';
    message.textContent = item.text;
    if (message.tagName === 'SPAN') message.dataset.checkClip = item.id;
    else {
      message.title = item.text;
      message.setAttribute('aria-haspopup', 'dialog');
    }
    cell.append(message);
    if (steps || repeated) {
      const badge = action(steps ? item.steps.length + ' 步' : '×' + item.count, {entry:item.id});
      badge.className = 'md-messages-count';
      badge.setAttribute('aria-haspopup', 'dialog');
      badge.setAttribute('aria-label', steps ? '查看 ' + item.steps.length + ' 个步骤' : '查看 ' + item.count + ' 次发生时间');
      cell.append(badge);
    }
    if (item.resolved) {
      const recovered = document.createElement('small');
      recovered.textContent = '已恢复';
      cell.append(recovered);
    }
    row.append(time, origin, label, cell);
    return row;
  }
  function rowOffset(index, height) {
    return index * height + (expandedIndex >= 0 && index > expandedIndex ? extraHeight : 0);
  }
  function indexAt(position, height) {
    if (expandedIndex >= 0 && position >= (expandedIndex + 1) * height) {
      position = Math.max(expandedIndex * height, position - extraHeight);
    }
    return Math.floor(position / height);
  }
  function expandedText(text) {
    const node = document.createElement('p');
    node.className = 'md-messages-expanded';
    node.textContent = text;
    return node;
  }
  function measureExpansion() {
    expandedIndex = expandedId ? shown.findIndex(item => item.id === expandedId) : -1;
    extraHeight = 0;
    if (expandedIndex < 0) return;
    const probe = expandedText(shown[expandedIndex].text);
    probe.classList.add('md-messages-measure');
    probe.style.width = viewport.clientWidth + 'px';
    list.append(probe);
    extraHeight = probe.offsetHeight;
    probe.remove();
  }
  function paint() {
    if (panel.hidden) return;
    const height = rowHeight();
    const scroll = viewport.scrollTop;
    const start = Math.max(0, indexAt(scroll, height) - 5);
    const end = Math.min(shown.length, indexAt(scroll + viewport.clientHeight, height) + 6);
    if (firstRendered === start && lastRendered === end) return;
    firstRendered = start;
    lastRendered = end;
    const windowRows = document.createElement('div');
    windowRows.className = 'md-messages-window';
    windowRows.setAttribute('role', 'presentation');
    windowRows.style.top = rowOffset(start, height) + 'px';
    for (let index = start; index < end; index++) {
      windowRows.append(makeRow(shown[index], index));
      if (index === expandedIndex) windowRows.append(expandedText(shown[index].text));
    }
    list.replaceChildren(windowRows);
    for (const text of windowRows.querySelectorAll('[data-check-clip]')) {
      const id = text.dataset.checkClip;
      if (text.scrollWidth <= text.clientWidth && id !== expandedId) continue;
      const button = action(text.textContent, {expand:id});
      button.className = text.className;
      button.setAttribute('aria-expanded', String(id === expandedId));
      text.replaceWith(button);
    }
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

  function strategy(item) {
    if (item.resolved) return '系统已确认恢复。若再次出现，请查看最新消息。';
    if (item.key === 'preview:fonts') return '点击预览底栏的字体提示查看缺失字体。安装相应字体，或在文档配置中改用可用字体，然后重新预览。';
    if (item.key === 'preview:config') return '打开编辑器，在预览底栏点击配置错误，再按详情中的行号跳到原文。修正后预览会自动更新。';
    if (item.source === 'cloud') return '打开云文件侧栏查看当前状态。连接断开时重新连接 OneDrive，再重试原操作；本地草稿可继续编辑。';
    if (item.source === 'editor') return '在编辑区底栏查看当前提示。先将草稿保存到本地，再重试原操作。';
    if (item.source === 'preview') return '回到预览区查看当前提示。先确认文档能正常排版，再重试预览或 PDF 操作。';
    if (item.source === 'templates') return '返回模板库重试当前操作。加载仍失败时，检查网络连接后重新打开模板库。';
    if (item.key === 'retry') return '恢复网络后，点击全局底栏的离线提示重新准备资源。';
    if (item.key === 'unsupported') return '如需离线使用，请通过 HTTPS 或 localhost 打开应用。';
    return '检查网络连接后，点击全局底栏对应提示或左上角应用图标重试。';
  }
  function showEntry(item, button) {
    if (!window.mdStatus?.showDetails) return;
    window.mdStatus.showDetails(button, {
      text:item.text,
      focusFallback:viewport,
      renderDetails(dialog) {
        if (needsStrategy(item)) {
          const advice = document.createElement('p');
          advice.textContent = '处理策略：' + strategy(item);
          dialog.append(advice);
        }
        if (item.steps?.length > 1) {
          const steps = document.createElement('ol');
          for (const step of [...item.steps].reverse()) {
            const row = document.createElement('li');
            row.textContent = step.text + (step.count > 1 ? ' ×' + step.count : '');
            steps.append(row);
          }
          dialog.append(steps);
        }
        if (item.count > 1 && !item.steps) {
          const summary = document.createElement('p');
          summary.textContent = '累计 ' + item.count + ' 次，最近一次 ' + dates.format(new Date(item.time));
          const times = document.createElement('ol');
          times.className = 'md-messages-times';
          dialog.append(summary, times);
          void readOccurrences(item.id).then(entries => {
            if (!dialog.isConnected) return;
            for (const time of [...entries].sort((a, b) => b - a)) {
              const row = document.createElement('li');
              const clock = document.createElement('time');
              clock.dateTime = new Date(time).toISOString();
              clock.textContent = preciseDates.format(new Date(time));
              row.append(clock);
              times.append(row);
            }
            const missing = Math.max(0, item.count - entries.length);
            if (missing) {
              const legacy = document.createElement('p');
              legacy.textContent = '另有 ' + missing + ' 次没有逐次时间记录。' + (item.legacyTime ? '这部分最近一次为 ' + dates.format(new Date(item.legacyTime)) + '。' : '');
              times.after(legacy);
            }
            times.hidden = !entries.length;
          }).catch(() => {
            times.replaceChildren();
            times.textContent = '暂时无法读取发生时间。';
          });
        }
      }
    });
    if (item.unread) {
      item.unread = false;
      save([item], [], {fields:['unread']});
      render();
    }
  }
  function publish(input, timestamp = Date.now()) {
    if (!valid(input)) return;
    if (!initialized) { startup.push(() => publish(input, timestamp)); return; }
    const item = normalize({...input, time:timestamp, order:lastOrder = Math.max(timestamp, lastOrder + 1), legacyTime:0, recorded:1, unread:needsStrategy(input)});
    const matches = old => old.source === item.source && old.key === item.key && old.level === item.level && old.text === item.text && old.run === item.run;
    const index = item.key ? items.findIndex(old => !old.resolved && matches(old)) : -1;
    if (index >= 0) {
      const [old] = items.splice(index, 1);
      item.id = old.id;
      item.count = old.count + 1;
      item.recorded = old.recorded + 1;
      item.legacyTime = old.legacyTime;
      item.unread = old.unread;
    } else if (item.key) {
      const prior = items.find(old => old.resolved && matches(old));
      item.id = 'message:' + JSON.stringify([item.source, item.key, item.level, item.text, item.run, prior?.order || 0]);
    }
    const occurrence = {id:recordId(), record:item.id, time:timestamp};
    if (!db) {
      if (!memoryTimes.has(item.id)) memoryTimes.set(item.id, []);
      memoryTimes.get(item.id).push(timestamp);
    }
    items.unshift(item);
    save([item], [], {event:occurrence});
    render();
  }
  function resolve(category, key, scope) {
    if (!initialized) { startup.push(() => resolve(category, key, scope)); return; }
    const item = items.find(item => item.source === category && item.key === key && (!scope || item.run === scope) && !item.resolved && ['warning', 'error'].includes(item.level));
    if (item) { item.resolved = true; save([item], [], {fields:['resolved']}); render(); }
  }
  panel.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const { action:command, entry, expand, filter, value, sort, readFilter:reading } = button.dataset;
    if (entry) {
      const item = shown.find(candidate => candidate.id === entry);
      if (item) showEntry(item, button);
      return;
    }
    if (expand) {
      expandedId = expandedId === expand ? '' : expand;
      render();
      for (const toggle of list.querySelectorAll('[data-expand]')) {
        if (toggle.dataset.expand === expand) toggle.focus({preventScroll:true});
      }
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
    if (reading) {
      readFilter = readFilter === reading ? 'all' : reading;
      for (const state of button.parentElement.children) state.setAttribute('aria-pressed', String(state.dataset.readFilter === readFilter));
    }
    if (command === 'read') {
      const changed = items.filter(item => item.unread);
      changed.forEach(item => { item.unread = false; });
      save(changed, [], {fields:['unread']});
    }
    if (command === 'clear') {
      previous = {items, events:[], fallback:new Map(memoryTimes)};
      memoryTimes.clear();
      items = [];
      save([], previous.items.map(item => item.id), {removed:previous.events});
    }
    if (command === 'undo' && previous) {
      const combined = new Map(items.map(item => [item.id, item]));
      for (const item of previous.items) {
        const current = combined.get(item.id);
        combined.set(item.id, current ? combine(current, item) : item);
      }
      items = [...combined.values()].sort((a, b) => b.order - a.order);
      for (const [id, times] of previous.fallback) memoryTimes.set(id, [...times, ...(memoryTimes.get(id) || [])]);
      save(previous.items, [], {restore:previous.events, merge:true});
      previous = null;
    }
    if (filter || sort || reading || command === 'clear') {
      viewport.scrollTop = 0;
      expandedId = '';
    }
    render();
  });
  window.addEventListener('md2pdf-messages-view', () => { render(); viewport.focus({preventScroll:true}); });
  let migrate = true;
  const ready = new Promise(resolve => {
    try {
      const request = indexedDB.open('md2pdf-messages', 3);
      let blocked = false;
      request.onupgradeneeded = () => {
        const database = request.result;
        if (!database.objectStoreNames.contains('history')) database.createObjectStore('history');
        if (!database.objectStoreNames.contains('records')) database.createObjectStore('records', {keyPath:'id'});
        if (!database.objectStoreNames.contains('occurrences')) {
          database.createObjectStore('occurrences', {keyPath:'id'}).createIndex('record', 'record');
        }
      };
      request.onerror = () => resolve(null);
      request.onblocked = () => { blocked = true; resolve(null); };
      request.onsuccess = async () => {
        if (blocked) { request.result.close(); return; }
        db = request.result;
        db.onversionchange = () => request.result.close();
        const records = await readRecords();
        if (records.length) { migrate = false; resolve(records); return; }
        const read = db.transaction('history').objectStore('history').get('items');
        read.onsuccess = () => resolve(read.result);
        read.onerror = () => resolve(null);
      };
    } catch (_) { resolve(null); }
  }).then(stored => {
    if (!Array.isArray(stored)) {
      try { stored = JSON.parse(localStorage.getItem(storageKey) || sessionStorage.getItem(storageKey) || '[]'); } catch (_) { stored = []; }
    }
    if (Array.isArray(stored)) items = [...items, ...stored.filter(valid).map(normalize)].sort((a, b) => b.order - a.order);
    if (!db) {
      try {
        const storedTimes = JSON.parse(localStorage.getItem(occurrencesKey) || '[]');
        for (const [id, times] of storedTimes) memoryTimes.set(id, times);
      } catch (_) {}
    }
    lastOrder = items.reduce((latest, item) => Math.max(latest, item.order), lastOrder);
    initialized = true;
    if (migrate) save(items).then(() => {
      if (db) { const transaction = db.transaction('history', 'readwrite'); transaction.objectStore('history').put([], 'items'); }
    });
    for (const replay of startup.splice(0)) replay();
    render();
  });
  window.mdMessages = { publish, resolve, levelMeta: value => ({ label: levels[value] || levels.info }), ready, open: () => trigger.click() };
  render();
})();
