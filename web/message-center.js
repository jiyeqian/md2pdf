(() => {
  'use strict';
  const sources = { editor: '编辑区', preview: '预览区', cloud: '侧边栏', templates: '模板库', system: '系统' };
  const levels = { info: '信息', warning: '警告', error: '错误' };
  const displayLevel = level => level === 'success' ? 'info' : level;
  const storageKey = 'md2pdf.message-center.v1';
  const valid = item => item && Object.hasOwn(sources, item.source || item.category) && Object.hasOwn(levels, displayLevel(item.level)) && typeof item.text === 'string' && item.text.trim();
  function formatText(text) {
    if (typeof text !== 'string') return '';
    const body = text.trim().replace(/^正在\s*/, '');
    if (!body) return '';
    if (/(?:…+|\.{3,})[。.!！?？]*$/.test(body)) return body.replace(/(?:…+|\.{3,})[。.!！?？]*$/, '…');
    return body.replace(/[。.!！?？]+$/, '') + '。';
  }
  const recordId = () => Array.from(crypto.getRandomValues(new Uint32Array(4)), value => value.toString(16).padStart(8, '0')).join('');
  function normalize(item) {
    const time = Number(item.time);
    return {
      source: item.source || item.category,
      category: item.category || item.source,
      level: item.level,
      text: isFontWarning(item) && item.text === '预览使用替代字体，版式可能不同。'
        ? '预览使用替代字体。' : formatText(item.text),
      key: typeof item.key === 'string' ? item.key : '',
      time: time > 0 && Number.isFinite(new Date(time).getTime()) ? time : Date.now(),
      id: item.id || recordId(),
      count: Math.max(1, Number(item.count) || 1),
      unread: item.unread === true,
      run: typeof item.run === 'string' ? item.run : '',
      resolved: item.resolved === true,
      plainDialog: item.plainDialog === true,
      updateIssue: (item.source || item.category) === 'system' ? window.mdFooterStatus?.normalizeIssue?.(item.updateIssue) : undefined,
      legacyTime: Number(item.legacyTime) || (item.recorded ? 0 : time),
      recorded: Number(item.recorded) || 0,
      order: Number(item.order) || time
    };
  }
  let lastOrder = 0;
  let items = [], previous = null, source = 'all', level = 'all', readFilter = 'all', db, initialized = false;
  const startup = [], memoryTimes = new Map();
  // Keep document-specific details and callbacks out of persistent history.
  const liveDialogs = new Map();
  let expandedId = '', expandedIndex = -1, extraHeight = 0;
  const needsStrategy = item => item.level === 'warning' || item.level === 'error';
  const knownTimes = item => item.timedCount ?? (item.recorded + Number(Boolean(item.legacyTime)));
  const isFontWarning = item => (item.source || item.category) === 'preview' && item.level === 'warning' &&
    typeof item.key === 'string' && (item.key === 'preview:fonts' || item.key.startsWith('fonts:warning:'));
  const isImageWarning = item => (item.source || item.category) === 'preview' && item.level === 'warning' && (item.key === 'external-images' || item.key === 'local-images');
  const trigger = document.querySelector('.md-messages-trigger');
  if (!trigger) return;
  const panel = document.createElement('section');
  panel.id = 'md-messages-panel';
  panel.dataset.view = 'messages';
  panel.className = 'md-messages-panel app-page-scroll';
  panel.hidden = true;
  panel.setAttribute('aria-label', '消息中心');
  panel.innerHTML = `
    <main class="md-messages-main app-page-frame">
      <div class="md-messages-surface">
        <div class="md-messages-controls">
          <div class="md-messages-filters">
            <div class="md-messages-strip">
              <div class="md-messages-tags" role="group" aria-label="按来源筛选" data-filter-group="source"></div>
              <div class="md-messages-tags" role="group" aria-label="按类别筛选" data-filter-group="level"></div>
              <div class="md-messages-tags" role="group" aria-label="按阅读状态筛选" data-filter-group="reading"></div>
            </div>
            <button type="button" class="md-messages-more" aria-label="更多筛选" aria-expanded="false" aria-controls="md-messages-overflow" hidden>⋯</button>
            <div id="md-messages-overflow" class="md-messages-overflow" role="group" aria-label="更多筛选" hidden></div>
          </div>
          <div class="md-messages-actions">
            <button type="button" data-action="read">已读全部</button>
            <button type="button" data-action="clear">清空消息</button>
            <button type="button" data-action="undo" hidden>撤销删除</button>
          </div>
        </div>
        <p class="md-messages-storage" role="status" hidden><button type="button" class="md-operation-result">消息历史未保存。</button></p>
        <div class="md-messages-table" role="table" aria-label="消息列表">
          <div class="md-messages-columns" role="row" aria-rowindex="1"></div>
          <div class="md-messages-viewport" tabindex="0" aria-label="滚动查看消息">
            <div class="md-messages-list" role="rowgroup"></div>
            <p class="md-messages-empty" role="status" hidden>暂无消息</p>
          </div>
        </div>
      </div>
    </main>`;
  document.body.insertBefore(panel, document.querySelector('.app-bottom'));
  const list = panel.querySelector('.md-messages-list');
  const storageNotice = panel.querySelector('.md-messages-storage');
  storageNotice.querySelector('button').addEventListener('click', event => {
    window.mdStatus?.showDetails(event.currentTarget,'当前消息仅留在本页，刷新后可能丢失。');
  });
  const table = panel.querySelector('.md-messages-table');
  const viewport = panel.querySelector('.md-messages-viewport');
  const empty = panel.querySelector('.md-messages-empty');
  const dot = trigger.querySelector('.md-messages-dot');
  const header = panel.querySelector('.md-messages-columns');
  const columns = {time:'时间', source:'来源', level:'类别', text:'消息'};
  const sourceOrder = Object.keys(sources), levelOrder = Object.keys(levels);
  const textOrder = new Intl.Collator('zh-CN', {numeric:true});
  const dateOptions = {timeZone:'Asia/Shanghai', year:'numeric', month:'numeric', day:'numeric', hour:'2-digit', minute:'2-digit', second:'2-digit', hour12:false};
  const dates = new Intl.DateTimeFormat('zh-CN', dateOptions);
  const timelineTime = new Intl.DateTimeFormat('zh-CN', {...dateOptions, month:'2-digit', day:'2-digit'});
  let sortColumn = 'time', ascending = false, shown = [], renderFrame = 0;
  let firstRendered = -1, lastRendered = -1;
  function action(label, data) {
    const button = document.createElement('button');
    button.type = 'button';
    button.textContent = label;
    Object.assign(button.dataset, data);
    return button;
  }
  const strip = panel.querySelector('.md-messages-strip');
  const more = panel.querySelector('.md-messages-more');
  const overflow = panel.querySelector('.md-messages-overflow');
  const filterGroups = [
    {name:'source', title:'来源', all:'全部来源', values:sources},
    {name:'level', title:'类别', all:'全部类别', values:levels},
    {name:'reading', title:'阅读状态', all:'全部状态', values:{unread:'未读', read:'已读'}}
  ].map(({name, title, all, values}) => {
    const bar = strip.querySelector(`[data-filter-group="${name}"]`);
    const section = document.createElement('section');
    const caption = document.createElement('p');
    caption.textContent = title;
    const choices = document.createElement('div');
    choices.className = 'md-messages-tags';
    section.append(caption, choices);
    overflow.append(section);
    const buttons = [['all', all], ...Object.entries(values)].map(([value, label]) => {
      const inline = action(label, {filter:name, value});
      const menu = action(label, {filter:name, value});
      bar.append(inline);
      choices.append(menu);
      return {inline, menu};
    });
    return {bar, section, buttons};
  });
  function closeOverflow({focus = false} = {}) {
    overflow.hidden = true;
    more.setAttribute('aria-expanded', 'false');
    if (focus && !more.hidden) more.focus();
  }
  function syncFilterButtons() {
    const current = {source, level, reading:readFilter};
    for (const button of panel.querySelectorAll('button[data-filter]')) {
      button.setAttribute('aria-pressed', String(current[button.dataset.filter] === button.dataset.value));
    }
    more.classList.toggle('has-filter', filterGroups.some(({buttons}) =>
      buttons.some(({inline}) => inline.hidden && inline.dataset.value !== 'all' && inline.getAttribute('aria-pressed') === 'true')));
  }
  const narrowFilters = matchMedia('(max-width:600px)');
  function fitFilters() {
    if (panel.hidden) return;
    more.hidden = true;
    more.style.removeProperty('--md-messages-more-offset');
    let anchor = strip;
    for (const {bar, buttons} of filterGroups) {
      bar.hidden = false;
      bar.classList.remove('has-more');
      for (const {inline} of buttons) inline.hidden = false;
    }
    if (narrowFilters.matches) {
      const first = filterGroups.find(({bar}) => bar.scrollWidth > bar.clientWidth);
      more.hidden = !first;
      if (first) {
        anchor = first.bar;
        first.bar.classList.add('has-more');
        more.style.setProperty('--md-messages-more-top', first.bar.offsetTop + 'px');
        for (const {bar, buttons} of filterGroups) {
          for (const {inline} of [...buttons].reverse()) {
            if (bar.scrollWidth <= bar.clientWidth) break;
            inline.hidden = true;
          }
        }
      }
    } else if (strip.scrollWidth > strip.clientWidth) {
      more.hidden = false;
      for (const {bar, buttons} of [...filterGroups].reverse()) {
        for (const {inline} of [...buttons].reverse()) {
          if (strip.scrollWidth <= strip.clientWidth) break;
          inline.hidden = true;
          if (buttons.every(button => button.inline.hidden)) bar.hidden = true;
        }
      }
    }
    for (const {section, buttons} of filterGroups) {
      section.hidden = buttons.every(({inline}) => !inline.hidden);
      for (const {inline, menu} of buttons) menu.hidden = !inline.hidden;
    }
    if (more.hidden) closeOverflow();
    else {
      const previous = [...anchor.querySelectorAll('button:not([hidden])')].at(-1);
      if (previous) {
        const gap = parseFloat(getComputedStyle(previous.parentElement).columnGap);
        const offset = previous.getBoundingClientRect().right + gap - more.getBoundingClientRect().left;
        more.style.setProperty('--md-messages-more-offset', offset + 'px');
      }
    }
    syncFilterButtons();
  }
  more.addEventListener('click', () => {
    if (!overflow.hidden) { closeOverflow(); return; }
    overflow.hidden = false;
    more.setAttribute('aria-expanded', 'true');
    overflow.querySelector('section:not([hidden]) button:not([hidden])')?.focus();
  });
  document.addEventListener('pointerdown', event => {
    if (!overflow.hidden && !overflow.contains(event.target) && !more.contains(event.target)) closeOverflow();
  });
  panel.addEventListener('keydown', event => {
    if (event.key !== 'Escape' || overflow.hidden) return;
    event.preventDefault();
    closeOverflow({focus:true});
  });
  narrowFilters.addEventListener('change', fitFilters);
  new ResizeObserver(fitFilters).observe(panel.querySelector('.md-messages-filters'));
  syncFilterButtons();
  for (const [key, label] of Object.entries(columns)) {
    const cell = document.createElement('div');
    cell.setAttribute('role', 'columnheader');
    cell.append(action(label, {sort:key}));
    header.append(cell);
  }
  const actionHeader = document.createElement('div');
  actionHeader.setAttribute('role', 'columnheader');
  actionHeader.setAttribute('aria-label', '操作');
  header.append(actionHeader);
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
  const fallbackKey = storageKey + '.fallback';
  function loadFallback() {
    try {
      const state = JSON.parse(localStorage.getItem(fallbackKey));
      if (Array.isArray(state?.records) && Array.isArray(state?.times)) return state;
    } catch (_) {}
    return null;
  }
  function saveFallback(snapshot) {
    try {
      localStorage.setItem(fallbackKey, JSON.stringify({records:snapshot,times:[...memoryTimes]}));
      storageNotice.hidden = true;
    } catch (_) { storageNotice.hidden = false; }
  }
  async function fallBackAfterWrite(snapshot, change, deletes) {
    if (db) {
      const failing = db;
      // Preserve the occurrence timeline where IndexedDB is readable but no longer writable.
      const previousEvents = await new Promise(resolve => {
        try {
          const query = failing.transaction('occurrences').objectStore('occurrences').getAll();
          query.onsuccess = () => resolve(query.result);
          query.onerror = () => resolve([]);
        } catch (_) { resolve([]); }
      });
      db = null;
      failing.close();
      for (const event of previousEvents) {
        if (!memoryTimes.has(event.record)) memoryTimes.set(event.record, []);
        memoryTimes.get(event.record).push(event.time);
      }
    }
    for (const id of deletes) memoryTimes.delete(id);
    for (const event of [...(change.restore || []), ...(change.event ? [change.event] : [])]) {
      if (!memoryTimes.has(event.record)) memoryTimes.set(event.record, []);
      memoryTimes.get(event.record).push(event.time);
    }
    saveFallback(snapshot);
  }
  const save = (puts = [], deletes = [], change = {}) => {
    if (!initialized) return Promise.resolve();
    const startedInDB = !!db;
    const snapshot = startedInDB ? null : items.map(item => ({...item}));
    const fallbackSnapshot = () => snapshot || items.map(item => ({...item}));
    const writes = puts.map(item => ({...item}));
    pending = pending.then(() => new Promise(resolve => {
      if (!db) {
        if (startedInDB) { resolve(fallBackAfterWrite(fallbackSnapshot(), change, deletes)); return; }
        saveFallback(snapshot);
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
              order: Math.max(current.order, item.order),
              plainDialog: current.plainDialog || item.plainDialog,
              updateIssue: item.updateIssue || current.updateIssue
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
      transaction.onabort = () => resolve(fallBackAfterWrite(fallbackSnapshot(), change, deletes));
    })).catch(() => fallBackAfterWrite(fallbackSnapshot(), change, deletes));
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
    trigger.setAttribute('aria-label', dot.hidden ? '消息中心' : '消息中心，有未读消息');
    if (panel.hidden) return;

    const height = rowHeight();
    const anchorIndex = indexAt(viewport.scrollTop, height);
    const anchor = viewport.scrollTop > 0 ? shown[anchorIndex]?.id : '';
    const offset = viewport.scrollTop - rowOffset(anchorIndex, height);
    const runs = new Map();
    const summaries = new Map();
    shown = [];
    for (const item of items) {
      if ((source !== 'all' && item.source !== source) || (level !== 'all' && displayLevel(item.level) !== level)) continue;
      const fontWarning = isFontWarning(item);
      const imageWarning = isImageWarning(item);
      const groupedWarning = fontWarning || imageWarning;
      const autoPreview = item.source === 'preview' && item.level === 'info' && (item.run || item.key === 'preview:layout');
      if (!autoPreview && !groupedWarning) { shown.push(item); continue; }
      if (autoPreview && item.run && runs.has(item.run)) {
        runs.get(item.run).recordIds.push(item.id);
        continue;
      }

      // Aggregate only the view; underlying records keep document-local recovery and their occurrence times.
      const key = imageWarning ? (item.key === 'local-images' ? 'preview-local-image-warning' : 'preview-image-warning') : fontWarning ? 'preview-font-warning:' + item.text
        : 'preview-summary:' + JSON.stringify([item.key, item.text]);
      let summary = summaries.get(key);
      if (!summary) {
        summary = {...item, id:key, count:0, timedCount:0, runTimes:[], history:[], recordIds:[], groupedWarning};
        summaries.set(key, summary);
        shown.push(summary);
      }
      if (groupedWarning) {
        summary.unread ||= item.unread;
        summary.resolved &&= item.resolved;
      }
      summary.recordIds.push(item.id);
      if (autoPreview && item.run) {
        runs.set(item.run, summary);
        summary.count++;
        summary.timedCount++;
        summary.runTimes.push({time:item.time});
      } else {
        summary.count += item.count;
        summary.timedCount += knownTimes(item);
        summary.history.push(item);
      }
    }
    if (readFilter !== 'all') shown = shown.filter(item => item.unread === (readFilter === 'unread'));
    const compare = {
      time:(a, b) => a.order - b.order,
      source:(a, b) => sourceOrder.indexOf(a.source) - sourceOrder.indexOf(b.source),
      level:(a, b) => levelOrder.indexOf(displayLevel(a.level)) - levelOrder.indexOf(displayLevel(b.level)),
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
    time.dataset.shortTime = time.textContent.split(' ').at(-1);
    window.mdOverflowTip?.(time, {
      shortened: () => time.ownerDocument.defaultView.getComputedStyle(time).fontSize === '0px'
    });
    const origin = messageCell(document.createElement('span'));
    origin.textContent = sources[item.source];
    const label = messageCell(document.createElement('span'));
    label.className = 'md-messages-level';
    const category = displayLevel(item.level);
    label.textContent = levels[category];
    if (item.unread) label.setAttribute('aria-label', levels[category] + '，未读');
    const cell = messageCell(document.createElement('div'));
    cell.className = 'md-messages-text';
    const timeCount = knownTimes(item);
    const repeated = timeCount > 1;
    const message = needsStrategy(item) ? action(item.text, {entry:item.id}) : document.createElement('span');
    message.className = 'md-messages-summary';
    message.textContent = item.text;
    if (message.tagName === 'SPAN') message.dataset.checkClip = item.id;
    else {
      window.mdOverflowTip?.(message);
      message.setAttribute('aria-haspopup', 'dialog');
    }
    cell.append(message);
    if (repeated) {
      const badge = action('×' + timeCount, {timeline:item.id});
      badge.className = 'md-messages-count';
      badge.setAttribute('aria-haspopup', 'dialog');
      badge.setAttribute('aria-label', '查看 ' + timeCount + ' 次发生时间');
      badge.title = badge.getAttribute('aria-label');
      cell.append(badge);
    }
    if (item.resolved) {
      const recovered = document.createElement('small');
      recovered.textContent = '已恢复';
      cell.append(recovered);
    }
    const actions = messageCell(document.createElement('div'));
    actions.className = 'md-messages-row-actions';
    const remove = action('', {remove:item.id});
    remove.append(window.mdUi.icon(document, 'trash'));
    remove.className = 'md-messages-remove md-delete-icon-button';
    remove.title = '删除此条消息';
    remove.setAttribute('aria-label', '删除此条消息');
    actions.append(remove);
    row.append(time, origin, label, cell, actions);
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
      window.mdOverflowTip?.(button);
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
    if (item.key === 'preview:layout' && item.text === '预览排版失败。') return '预览排版失败，请检查文档后重试。';
    if (item.resolved) return '系统已确认恢复。若再次出现，请查看最新消息。';
    if (isFontWarning(item)) return '点击预览底栏的字体提示查看缺失字体。安装相应字体，或在文档配置中改用可用字体，然后重新预览。';
    if (item.key === 'preview:config') return '打开编辑器，在预览底栏点击配置错误，再按详情中的行号跳到原文。修正后预览会自动更新。';
    if (item.source === 'cloud') return '打开云文件侧栏查看当前状态。连接断开时重新连接 OneDrive，再重试原操作；本地草稿可继续编辑。';
    if (item.source === 'editor') return '在编辑区底栏查看当前提示。先将草稿保存到本地，再重试原操作。';
    if (item.source === 'preview') return '回到预览区查看当前提示。先确认文档能正常排版，再重试预览或 PDF 操作。';
    if (item.source === 'templates') return '返回模板库重试当前操作。加载仍失败时，检查网络连接后重新打开模板库。';
    if (item.key === 'retry') return '恢复网络后，点击全局底栏的离线提示，重新获取离线资源。';
    if (item.key === 'unsupported') return '如需离线使用，请通过 HTTPS 或 localhost 打开应用。';
    return '检查网络连接后，点击全局底栏对应提示或版本号重试。';
  }
  function showTimeline(list, entries) {
    const rowHeight = 27;
    const viewport = list.parentElement;
    list.style.height = entries.length * rowHeight + 'px';
    viewport.hidden = false;
    let lastStart = -1, lastEnd = -1;
    function paintTimes() {
      const top = viewport.scrollTop;
      const start = Math.max(0, Math.floor(top / rowHeight) - 3);
      const end = Math.min(entries.length, Math.ceil((top + viewport.clientHeight) / rowHeight) + 3);
      if (start === lastStart && end === lastEnd) return;
      lastStart = start;
      lastEnd = end;
      const rows = document.createDocumentFragment();
      for (let index = start; index < end; index++) {
        const row = document.createElement('li');
        row.setAttribute('aria-posinset', String(index + 1));
        row.setAttribute('aria-setsize', String(entries.length));
        if (index === entries.length - 1) row.classList.add('md-messages-time-last');
        row.style.top = index * rowHeight + 'px';
        row.style.height = rowHeight + 'px';
        const sequence = document.createElement('span');
        sequence.className = 'md-messages-time-number';
        sequence.textContent = String(index + 1);
        const clock = document.createElement('time');
        const entry = entries[index];
        const date = new Date(entry.time);
        clock.dateTime = date.toISOString();
        clock.textContent = timelineTime.format(date);
        const zone = document.createElement('span');
        zone.className = 'md-messages-time-zone';
        zone.textContent = 'UTC+8';
        row.append(sequence, clock, zone);
        if (entry.resolved) {
          const recovered = window.mdStatus.icon(document, 'success');
          recovered.setAttribute('role', 'img');
          recovered.removeAttribute('aria-hidden');
          recovered.setAttribute('aria-label', '已恢复');
          zone.append(recovered);
        }
        rows.append(row);
      }
      list.replaceChildren(rows);
    }
    let frame = 0;
    viewport.addEventListener('scroll', () => {
      if (frame) return;
      frame = requestAnimationFrame(() => { frame = 0; paintTimes(); });
    }, {passive:true});
    const resize = new ResizeObserver(paintTimes);
    resize.observe(viewport);
    viewport.closest('dialog').addEventListener('close', () => {
      resize.disconnect();
      cancelAnimationFrame(frame);
    }, {once:true});
    paintTimes();
  }
  function appendTimeline(dialog, item) {
    const viewport = document.createElement('div');
    viewport.className = 'md-messages-timeline';
    viewport.tabIndex = 0;
    viewport.hidden = true;
    viewport.setAttribute('aria-label', '逐次发生时间，北京时间');
    const times = document.createElement('ol');
    times.className = 'md-messages-times';
    viewport.append(times);
    dialog.append(viewport);
    const history = item.history || [item];
    void Promise.all(history.map(async record => {
      const entries = await readOccurrences(record.id);
      const timestamps = record.legacyTime ? [...entries, record.legacyTime] : entries;
      return timestamps.map(time => ({time, resolved:item.groupedWarning && record.resolved}));
    })).then(histories => {
      if (!dialog.isConnected || !dialog.open) return;
      const entries = [...(item.runTimes || []), ...histories.flat()].sort((a, b) => b.time - a.time);
      if (entries.length) showTimeline(times, entries);
      else appendTimelineError(dialog);
    }).catch(() => { if (dialog.isConnected && dialog.open) appendTimelineError(dialog); });
  }
  function appendTimelineError(dialog) {
    const error = document.createElement('p');
    error.textContent = '暂时无法读取发生时间。';
    dialog.prepend(error);
  }
  async function showEntry(item, button, timelineOnly) {
    if (!window.mdStatus?.showDetails) return;
    const record = item.history?.[0] || item;
    let urlGuidance;
    if (!timelineOnly && record.source === 'editor' && record.key.startsWith('url-markdown:')) {
      const {urlMarkdownFailures} = await import('./url-markdown.mjs').catch(() => ({}));
      if (!button.isConnected || panel.hidden) return;
      urlGuidance = urlMarkdownFailures?.[record.key]?.guidance;
    }
    let imageDialog;
    if (!timelineOnly && isImageWarning(record)) {
      const {IMAGE_FAILURE, IMAGE_GUIDE, LOCAL_IMAGE_NOTICE} = await import('../src/external-images.mjs').catch(() => ({}));
      if (!button.isConnected || panel.hidden) return;
      const notice = record.key === 'local-images' ? LOCAL_IMAGE_NOTICE : {text:IMAGE_FAILURE,guidance:IMAGE_GUIDE};
      if (notice?.guidance) imageDialog = {text:notice.text, detailsText:notice.guidance, hideSummary:true};
    }
    const operation = record.key.startsWith('operation:') && window.mdStatus.operationDetails?.(record.key.slice(10));
    const details = timelineOnly ? {
      label:'发生时间', hideSummary:true, className:'md-messages-time-dialog',
      renderDetails:dialog => appendTimeline(dialog, item)
    } : imageDialog || liveDialogs.get(record.id)
      || (record.source === 'system' && (!record.resolved || record.updateIssue) ? window.mdFooterStatus?.updateDetails(record.key,{issue:record.updateIssue}) : null) || {
      text:operation?.guidance || urlGuidance || (record.plainDialog || record.source === 'cloud' ? record.text : strategy(item))
    };
    window.mdStatus.showDetails(button, {...details, focusFallback:viewport});
    if (item.unread) {
      const ids = new Set(item.recordIds || [item.id]);
      const changed = items.filter(record => ids.has(record.id) && record.unread);
      for (const record of changed) record.unread = false;
      save(changed, [], {fields:['unread']});
      render();
    }
  }
  function publish(input, timestamp = Date.now()) {
    if (!valid(input)) return;
    if (!initialized) { startup.push(() => publish(input, timestamp)); return; }
    const item = normalize({...input, plainDialog:!!input.dialog && !hasCustomDialog(input.dialog), time:timestamp, order:lastOrder = Math.max(timestamp, lastOrder + 1), legacyTime:0, recorded:1, unread:needsStrategy(input)});
    const matches = old => old.source === item.source && old.key === item.key && old.level === item.level && old.text === item.text && old.run === item.run;
    const index = item.key ? items.findIndex(old => !old.resolved && matches(old)) : -1;
    if (index >= 0 && input.once) return;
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
    updateDialog(item, input.dialog);
    const occurrence = {id:recordId(), record:item.id, time:timestamp};
    if (!db) {
      if (!memoryTimes.has(item.id)) memoryTimes.set(item.id, []);
      memoryTimes.get(item.id).push(timestamp);
    }
    items.unshift(item);
    save([item], [], {event:occurrence});
    render();
  }
  const hasCustomDialog = details => details?.detailsText || details?.href || details?.renderDetails;
  function updateDialog(item, details) {
    if (hasCustomDialog(details)) liveDialogs.set(item.id, details);
    else liveDialogs.delete(item.id);
  }
  function updateDetails(input) {
    if (!input.dialog) return;
    if (!initialized) { startup.push(() => updateDetails(input)); return; }
    const item = items.find(item =>
      !item.resolved && item.source === input.category && item.key === input.key
      && item.text === input.text && item.level === input.level && item.run === (input.run || ''));
    if (!item) return;
    updateDialog(item, input.dialog);
    const issue = window.mdFooterStatus?.normalizeIssue?.(input.updateIssue);
    if (issue && JSON.stringify(issue) !== JSON.stringify(item.updateIssue)) {
      item.updateIssue = issue;
      save([item], [], {fields:['updateIssue']});
    }
  }
  function resolve(category, key, scope) {
    if (!initialized) { startup.push(() => resolve(category, key, scope)); return; }
    const item = items.find(item => item.source === category && item.key === key && (!scope || item.run === scope) && !item.resolved && ['warning', 'error'].includes(item.level));
    if (item) { item.resolved = true; save([item], [], {fields:['resolved']}); render(); }
  }
  function removeMessages(ids) {
    const removed = new Set(ids);
    previous = {
      items:items.filter(item => removed.has(item.id)),
      dialogs:new Map(ids.filter(id => liveDialogs.has(id)).map(id => [id, liveDialogs.get(id)])),
      events:[],
      fallback:new Map(ids.filter(id => memoryTimes.has(id)).map(id => [id, memoryTimes.get(id)]))
    };
    for (const id of ids) {
      memoryTimes.delete(id);
      liveDialogs.delete(id);
    }
    items = items.filter(item => !removed.has(item.id));
    save([], ids, {removed:previous.events});
  }
  panel.addEventListener('click', event => {
    const button = event.target.closest('button');
    if (!button) return;
    const { action:command, entry, timeline, expand, filter, value, sort, remove } = button.dataset;
    if (remove) {
      const item = shown.find(candidate => candidate.id === remove);
      if (!item) return;
      removeMessages(item.recordIds || [item.id]);
      render();
      viewport.focus({preventScroll:true});
      return;
    }
    if (entry || timeline) {
      const item = shown.find(candidate => candidate.id === (entry || timeline));
      if (item) showEntry(item, button, Boolean(timeline));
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
      if (filter === 'source') source = source === value ? 'all' : value;
      else if (filter === 'level') level = level === value ? 'all' : value;
      else readFilter = readFilter === value ? 'all' : value;
      syncFilterButtons();
    }
    if (sort) {
      ascending = sort === sortColumn ? !ascending : sort !== 'time';
      sortColumn = sort;
    }
    if (command === 'read') {
      const changed = items.filter(item => item.unread);
      changed.forEach(item => { item.unread = false; });
      save(changed, [], {fields:['unread']});
    }
    if (command === 'clear') removeMessages(items.map(item => item.id));
    if (command === 'undo' && previous) {
      const combined = new Map(items.map(item => [item.id, item]));
      for (const item of previous.items) {
        const current = combined.get(item.id);
        combined.set(item.id, current ? combine(current, item) : item);
      }
      items = [...combined.values()].sort((a, b) => b.order - a.order);
      for (const [id, times] of previous.fallback) memoryTimes.set(id, [...times, ...(memoryTimes.get(id) || [])]);
      for (const [id, detail] of previous.dialogs) if (!liveDialogs.has(id)) liveDialogs.set(id, detail);
      save(previous.items, [], {restore:previous.events, merge:true});
      previous = null;
    }
    if (filter || sort || command === 'clear') {
      viewport.scrollTop = 0;
      expandedId = '';
    }
    render();
  });
  window.addEventListener('md2pdf-messages-view', event => {
    closeOverflow();
    fitFilters();
    render();
    if (event.detail?.focus) viewport.focus({preventScroll:true});
  });
  let migrate = true;
  const storedFallback = loadFallback();
  const ready = new Promise(resolve => {
    if (storedFallback) {
      for (const [id, times] of storedFallback.times) if (Array.isArray(times)) memoryTimes.set(id,times);
      migrate = false;
      resolve(storedFallback.records);
      return;
    }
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
    if (!db && !storedFallback) {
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
  window.mdMessages = { formatText, publish, updateDetails, resolve, levelMeta: value => ({ label: levels[displayLevel(value)] || levels.info }), ready, open: () => trigger.click() };
  render();
})();
