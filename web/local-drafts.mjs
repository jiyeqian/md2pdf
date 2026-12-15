import { formatOneDriveSize } from './onedrive-ui.mjs';
import { openUrlMarkdownDialog } from './url-markdown-dialog.mjs';
import { openDraftStore, DraftConflict } from './draft-store.mjs';

// Comparing large Markdown strings does not serialize or copy them into a
// JSON array. Mirror serialization remains synchronous to guard unsaved edits.
const signature = record => ({md:record.md,meta:JSON.stringify([record.opts,record.templateId,record.previewType,record.filename])});
const same = (a,b) => a?.md === b?.md && a?.meta === b?.meta;
const newId = () => {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  // 局域网 HTTP 没有 randomUUID，getRandomValues 仍可生成独立文档标识。
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 15) | 64;
  bytes[8] = (bytes[8] & 63) | 128;
  const hex = Array.from(bytes, value => value.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
};
const menuFontSize = () => {
  const editor = window.mdWorkspaceHosts?.query('.cm-content, #markdown') || document.querySelector('.cm-content, #markdown');
  return Math.min(12, editor ? parseFloat(editor.ownerDocument.defaultView.getComputedStyle(editor).fontSize) || 13 : 13);
};

function confirmDelete(message) {
  const document = window.mdWorkspaceHosts?.activeDocument() || globalThis.document;
  return new Promise(resolve => {
    const dialog = document.createElement('dialog');
    dialog.className = 'template-confirm md-draft-confirm';
    dialog.style.fontSize = menuFontSize() + 'px';
    dialog.setAttribute('aria-label', message);
    const text = document.createElement('p');
    text.textContent = message;
    const actions = document.createElement('div');
    actions.className = 'template-confirm-actions';
    for (const [label, accepted] of [['取消', false], ['删除', true]]) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = label;
      button.className = accepted ? 'primary' : 'template-confirm-cancel';
      button.addEventListener('click', () => finish(accepted));
      actions.append(button);
    }
    const finish = accepted => { dialog.close(); dialog.remove(); resolve(accepted); };
    dialog.addEventListener('cancel', event => { event.preventDefault(); finish(false); });
    dialog.append(text, actions);
    document.body.append(dialog);
    dialog.showModal();
    actions.firstElementChild.focus();
  });
}

export async function initializeLocalDrafts({ capture, apply, mirror, legacy, report, newReservationStamp, isComposing = () => false, isolateStartup = false }) {
  const store = await openDraftStore();
  let active = null, filename = '', savedSignature = null, timer, tail = Promise.resolve(), menu, trigger, input;
  let pending = false, localSaveBaseVersion = null, startupResolved = false, freshAtStartup = false;
  let searchOpen = false, selectionMode = false, searchText = '', draftTitles = [];
  let detached = !!legacy?.detached, recoveryId = legacy?.recoveryId || null;
  let reservationStamp = legacy?.reservationStamp || '';
  let reservationSignature = reservationStamp ? signature(legacy) : null;
  let firstSaveStamp = '', reservationSource = legacy?.recoverySource;
  let activeReceiptWitness = null;
  const liveStamps = new Map();
  const liveReservation = () => !!(recoveryId && reservationOwner === recoveryId && firstSaveStamp);
  function rememberLiveSnapshot(stamp, sig) {
    liveStamps.set(stamp, sig);
    // Keep the first and recent mirrors (which another tab may have cloned)
    // without retaining an unbounded history of full editor snapshots.
    if (liveStamps.size > 8) liveStamps.delete([...liveStamps.keys()].find(key => key !== firstSaveStamp));
  }
  let reservationPersisted = !!(legacy?.fresh && legacy?.recoveryId);
  let reservationOwner = reservationStamp ? (legacy.id || legacy.recoveryId) : null;
  const selection = new Map();
  let channel;
  try { channel = new BroadcastChannel('md2pdf-drafts'); } catch { /* 旧浏览器在重新激活页面时复核。 */ }
  const notify = () => channel?.postMessage({ changed: true });
  const enqueue = action => { const result = tail.then(action); tail = result.catch(() => {}); return result; };
  const snapshot = () => ({ ...capture(), filename });
  function state(message, error = false) { report(message, error); }
  let lastMirror;
  function syncMirror(data = snapshot(), sig = signature(data)) {
    const recovering = !!(recoveryId && reservationOwner === recoveryId && active?.id !== recoveryId);
    const id = recovering ? undefined : active?.id, version = recovering ? undefined : active?.version, dirty = pending, blank = !active && !data.md.trim();
    if (lastMirror && same(lastMirror.sig,sig) && lastMirror.id === id &&
        lastMirror.version === version && lastMirror.dirty === dirty && lastMirror.blank === blank && lastMirror.detached === detached && lastMirror.recoveryId === recoveryId) return true;
    if (reservationOwner && (!reservationStamp || !same(reservationSignature,sig))) {
      reservationStamp = newReservationStamp();
      reservationSignature = sig;
    }
    // Only edits made during our first transaction can replay directly on v1.
    const recoverySource = recovering ? reservationSource || active?.id : undefined;
    const reservationBase = !id && firstSaveStamp && firstSaveStamp !== reservationStamp ? firstSaveStamp : undefined;
    if (recovering && reservationStamp) rememberLiveSnapshot(reservationStamp, sig);
    if (mirror({...data,id,version,dirty,blank,detached,recoveryId,reservationBase,recoverySource,...(reservationStamp ? {reservationStamp} : {}),fresh:(freshAtStartup || recovering) && !id}) === false) return false;
    if (!id && freshAtStartup && recoveryId) reservationPersisted = true;
    lastMirror = {sig,id,version,dirty,blank,detached,recoveryId};
    return true;
  }
  function clearReservation() {
    reservationStamp = '';
    reservationSignature = null;
    reservationOwner = null;
    reservationSource = undefined;
    firstSaveStamp = '';
    liveStamps.clear();
  }
  function adopt(record, localSave = false) {
    activeReceiptWitness = null;
    if (!localSave || !record || record.id !== active?.id) localSaveBaseVersion = record?.version ?? null;
    active = record || null;
    if (record?.id !== reservationOwner) clearReservation();
    if (record) freshAtStartup = false;
    filename = record?.filename || '';
    savedSignature = record ? signature(record) : null;
    const data = snapshot(), sig = signature(data);
    pending = !!record && !same(sig,savedSignature);
    syncMirror(data,sig);
    state(pending ? '保存草稿到此浏览器…' : record ? '草稿已保存到此浏览器。' : '');
    document.dispatchEvent(new CustomEvent('md-draft-active-change'));
  }
  async function saveReservedConflictCopy(data) {
    const id = newId();
    const stamp = newReservationStamp();
    const reserved = {...data, id:undefined, version:undefined, recoveryId:id,
      reservationStamp:stamp, reservationBase:undefined, fresh:true, detached:true, dirty:true};
    if (mirror(reserved, {reserveOnly:true}) === false) throw new Error('session storage unavailable');
    const saved = await store.save({...data,id,version:0}, {activate:false,reserveFresh:true,reservationStamp:stamp});
    reservationOwner = id;
    reservationStamp = stamp;
    reservationSignature = signature(data);
    return saved;
  }
  async function resolveReservation(candidate) {
    let result, blank = false;
    // A fresh isolated draft reserves its identity before commit. A newer DB
    // version wins over the stale pre-commit snapshot after an interrupted
    // mirror write; never deduplicate by document content.
    async function reconcileExisting(state) {
      if (!state.record) {
        if (state.initial && candidate.reservationStamp && !state.committed.has(candidate.reservationStamp))
          return {record:await saveReservedConflictCopy(candidate),blank:false};
        return {record:undefined,blank:!!state.initial};
      }
      if (!candidate.reservationStamp || state.committed.has(candidate.reservationStamp) ||
          same(signature(state.record),signature(candidate))) return {record:state.record,blank:false};
      if (state.record.version === 1 && candidate.reservationBase && candidate.reservationBase === state.initial) {
        try {
          const record = await store.save({...candidate,id:state.record.id,version:state.record.version},
            {activate:false,reservationStamp:candidate.reservationStamp});
          return {record,blank:false};
        } catch (error) {
          if (!(error instanceof DraftConflict)) throw error;
          const latest = await store.reservationState(candidate.recoveryId,candidate.reservationStamp);
          if (latest.committed.has(candidate.reservationStamp)) return {record:latest.record,blank:!latest.record};
        }
      }
      return {record:await saveReservedConflictCopy(candidate),blank:false};
    }
    const initial = await store.reservationState(candidate.recoveryId,candidate.reservationStamp);
    if (initial.record && !initial.initial) return {record:initial.record,blank:false};
    if (initial.record || initial.initial) return await reconcileExisting(initial);
    if (candidate.md?.trim() || candidate.recoverySource || candidate.blank === true) {
      try {
        result = await store.save({...candidate,id:candidate.recoveryId,version:0},
          {activate:false,reserveFresh:true,reservationStamp:candidate.reservationStamp || ''});
      } catch (error) {
        if (!(error instanceof DraftConflict)) throw error;
        const latest = await store.reservationState(candidate.recoveryId,candidate.reservationStamp);
        if (!latest.initial && !latest.record) throw error;
        return await reconcileExisting(latest);
      }
    }
    return {record:result,blank};
  }
  async function submitLiveReservation(data, id, stamp) {
    if (!firstSaveStamp) firstSaveStamp = stamp;
    rememberLiveSnapshot(stamp, signature(data));
    try {
      return await store.save({...data,id,version:0},{activate:false,reserveFresh:true,reservationStamp:stamp});
    } catch (error) {
      if (!(error instanceof DraftConflict)) throw error;
      // Include mirrors that may have been inherited by the other tab while
      // this tab was waiting. Use proven snapshots, not a later retry's input,
      // to decide whether the local user has made further confirmed edits.
      const snapshots = [...liveStamps];
      const found = await store.reservationState(id,...snapshots.map(([key]) => key));
      if (!found.initial) throw error;
      const proof = snapshots.reverse().find(([key]) => found.committed.has(key));
      const latest = snapshot(), latestSig = signature(latest);
      if (proof && found.record && same(latestSig,signature(found.record))) return found.record;
      if (isComposing()) throw error;
      if (proof && same(latestSig,proof[1])) {
        if (found.record) apply(found.record);
        return found.record;
      }
      // The shared baseline is still the first committed revision. Bind it
      // without replacing the editor; the ordinary versioned save writes the
      // later confirmed edit, including an explicit clear.
      if (proof && found.record?.version === 1 && found.initial === proof[0]) return found.record;
      // The peer advanced/deleted the row, or no receipt proves our snapshot
      // was ever saved. A genuine independent edit needs its own reservation.
      return beginLiveReservation(latest,id);
    }
  }
  function beginLiveReservation(data, source) {
    const id = newId(), stamp = newReservationStamp();
    const reserved = {...data,id:undefined,version:undefined,recoveryId:id,
      reservationStamp:stamp,reservationBase:undefined,recoverySource:source,fresh:true,detached:true,dirty:true};
    if (mirror(reserved,{reserveOnly:true}) === false) throw new Error('session storage unavailable');
    clearReservation();
    recoveryId = id;
    reservationOwner = id;
    reservationStamp = stamp;
    reservationSignature = signature(data);
    reservationSource = source;
    reservationPersisted = true;
    return submitLiveReservation(data,id,stamp);
  }
  function finishLiveSave(record) {
    recoveryId = null;
    reservationPersisted = false;
    reservationSource = undefined;
    firstSaveStamp = '';
    liveStamps.clear();
    if (!record) {
      // A confirmed deletion only clears the local view, not the global
      // active draft or a different tab's selection.
      freshAtStartup = false;
      apply({md:'',opts:{},templateId:'',previewType:''});
    }
    adopt(record,true);
  }
  async function recoverDeleted(data) {
    if (startupResolved) {
      data = snapshot();
      if (!liveReservation()) return beginLiveReservation(data,active?.id || legacy?.id);
      if (!syncMirror(data,signature(data))) throw new Error('session storage unavailable');
      return submitLiveReservation(data,recoveryId,reservationStamp);
    }
    // Recovery uses the same durable reservation protocol as a new isolated
    // draft. The mirror must identify the copy, not the deleted source.
    let id = recoveryId;
    if (id === (active?.id || legacy?.id)) id = null;
    if (id) {
      const candidate = {...data,recoveryId:id,reservationStamp,
        reservationBase:firstSaveStamp || undefined,recoverySource:active?.id || legacy?.id,fresh:true,detached:true};
      const {record} = await resolveReservation(candidate);
      if (!record) throw new Error('reserved draft deleted');
      return record;
    }
    if (!id) id = newId();
    const stamp = newReservationStamp();
    const reserved = {...data,id:undefined,version:undefined,recoveryId:id,
      reservationStamp:stamp,reservationBase:undefined,recoverySource:active?.id || legacy?.id,fresh:true,detached:true,dirty:true};
    if (mirror(reserved,{reserveOnly:true}) === false) throw new Error('session storage unavailable');
    recoveryId = id;
    reservationOwner = id;
    reservationStamp = stamp;
    reservationSignature = signature(data);
    firstSaveStamp = stamp;
    const saved = await store.save({...data,id,version:0},{activate:false,reserveFresh:true,reservationStamp:stamp});
    return saved;
  }
  async function saveNow(reportError = true) {
    if (!startupResolved) return;
    clearTimeout(timer);
    const data = snapshot(), sig = signature(data);
    if (!liveReservation() && !activeReceiptWitness) {
      if (!active && !data.md.trim()) { pending = false; syncMirror(data,sig); state(''); return; }
      if (active && same(sig,savedSignature)) { pending = false; syncMirror(data,sig); state('草稿已保存到此浏览器。'); return; }
    }
    try {
      if (!active && freshAtStartup && detached) {
        if (!recoveryId) recoveryId = newId();
        reservationOwner = recoveryId;
        // Persist identity together with the latest confirmed body before any
        // database commit. If this fails, retain the startup snapshot and retry.
        if (!syncMirror(data,sig)) {
          // No database write has started; retain the newest unbound snapshot
          // if it fits even though the larger reservation does not.
          if (!reservationPersisted) {
            recoveryId = null;
            clearReservation();
            syncMirror(data,sig);
          }
          throw new Error('session storage unavailable');
        }
      }
      const reserveFresh = !active && freshAtStartup && detached;
      let saved;
      if (reserveFresh) saved = await submitLiveReservation(data,recoveryId,reservationStamp);
      else if (liveReservation()) {
        saved = await recoverDeleted(data);
        detached = true;
      } else {
        const submittedStamp = reservationStamp;
        try {
          saved = await store.save({ ...data, id: active?.id || recoveryId || newId(), version: active?.version || 0 }, {activate: !detached, reservationStamp:submittedStamp});
        } catch (error) {
          if (!(error instanceof DraftConflict) || !active) throw error;
          const witness = activeReceiptWitness?.id === active.id && activeReceiptWitness.version === active.version
            ? activeReceiptWitness : null;
          const latest = submittedStamp || witness
            ? await store.reservationState(active.id,submittedStamp,witness?.stamp) : null;
          const proof = submittedStamp && latest?.committed.has(submittedStamp)
            ? {id:active.id,version:active.version,stamp:submittedStamp,sig}
            : witness && latest?.committed.has(witness.stamp) ? witness : null;
          if (proof) {
            if (isComposing()) { activeReceiptWitness = proof; throw error; }
            const current = snapshot();
            const changed = !same(signature(current),proof.sig);
            if (!latest.record) {
              if (changed) { saved = await beginLiveReservation(current,active.id); detached = true; }
              else saved = null;
            } else if (same(signature(latest.record),signature(current)) || same(signature(latest.record),proof.sig)) {
              saved = latest.record;
            } else if (changed) {
              saved = await beginLiveReservation(current,active.id); detached = true;
            } else {
              apply(latest.record);
              saved = latest.record;
            }
          } else {
            if (latest?.record || (!latest && await store.get(active.id))) throw error;
            saved = await recoverDeleted(data);
            detached = true;
          }
        }
      }
      finishLiveSave(saved);
      notify();
      if (pending) await saveNow(reportError);
    } catch (error) {
      pending = true;
      syncMirror();
      if (reportError) state(error instanceof DraftConflict ? error.message : '草稿未保存：浏览器存储不可用或空间不足。请下载 Markdown 后再离开。', true);
      throw error;
    }
  }
  function schedule() {
    if (!startupResolved) return;
    const data = snapshot(), sig = signature(data);
    pending = active ? !same(sig,savedSignature) : !!data.md.trim();
    syncMirror(data,sig);
    if (!pending && !liveReservation()) return;
    state('保存草稿到此浏览器…');
    clearTimeout(timer);
    timer = setTimeout(() => enqueue(() => saveNow()).catch(() => {}), 350);
  }
  function reset() {
    clearTimeout(timer);
    active = null;
    detached = false;
    recoveryId = null;
    reservationPersisted = false;
    clearReservation();
    filename = '';
    apply({ md: '', opts: {}, templateId: '', previewType: '' });
    adopt(null);
  }
  async function replace(record, guard, {reportSaveError = true} = {}) {
    return enqueue(async () => {
      await saveNow(reportSaveError);
      const previousActive = guard ? await store.active() : undefined;
      if (guard && !guard()) throw new DOMException('操作已取消', 'AbortError');
      const emptyOptions = Object.fromEntries(Object.keys(capture().opts).map(key => [key, '']));
      const saved = await store.save({ ...record, opts: { ...emptyOptions, ...record.opts },
        filename: record.filename || '', id: newId(), version: 0 }, guard ? { activate: false } : undefined);
      if (guard) {
        if (!guard()) throw new DOMException('操作已取消', 'AbortError');
        if (!await store.activateIf(previousActive, saved.id)) throw new DOMException('操作已取消', 'AbortError');
        if (!guard()) { await store.activateIf(saved.id, previousActive); throw new DOMException('操作已取消', 'AbortError'); }
      }
      detached = false;
      recoveryId = null;
      apply(saved);
      adopt(saved);
      notify();
      if (pending) schedule();
    });
  }
  async function restore(id) {
    return enqueue(async () => {
      await saveNow();
      const record = await store.get(id);
      if (!record) throw new Error('此草稿已被删除，请重新打开列表。');
      detached = false;
      recoveryId = null;
      active = record;
      filename = record.filename || '';
      apply(record);
      adopt(record);
      await store.activate(id);
      closeMenu(true);
    });
  }
  async function remove(records, multiple = false, hiddenCount = 0) {
    const current = records.find(record => record.id === active?.id);
    const notes = [current && '包含当前草稿', hiddenCount && `含 ${hiddenCount} 份未显示`].filter(Boolean);
    const message = multiple
      ? `确认删除所选 ${records.length} 份本地草稿${notes.length ? '（' + notes.join('，') + '）' : ''}？`
      : current ? `当前正在编辑“${current.title}”，确认删除？` : `确认删除草稿“${records[0].title}”？`;
    if (!await confirmDelete(message)) return;
    await enqueue(async () => {
      const editing = active && records.some(record => record.id === active.id);
      if (editing && (current?.id !== active.id || current.version < localSaveBaseVersion)) throw new DraftConflict();
      // 当前草稿可能在确认期间自动保存。其余草稿使用选中时的版本。
      const targets = records.map(record => editing && record.id === active.id ? active : record);
      await store.remove(targets);
      for (const record of records) selection.delete(record.id);
      if (editing) reset();
      else if (pending) await saveNow();
      notify();
      await renderMenu();
      if (!menu.hidden && !menu.contains(menu.ownerDocument.activeElement)) {
        (menu.querySelector('.md-drafts-search:not([hidden])') || menu.querySelector('[data-draft-open]') || menu.querySelector('button'))?.focus();
      }
    });
  }
  let menuLeaveTimer, menuViewportEvents, menuLayoutObserver;
  function cancelMenuLeave() { clearTimeout(menuLeaveTimer); }
  function scheduleMenuLeave(event) {
    if ((event?.pointerType && event.pointerType !== 'mouse') || menu?.ownerDocument.querySelector('dialog[open]')) return;
    cancelMenuLeave();
    menuLeaveTimer = setTimeout(() => { if (!menu?.ownerDocument.querySelector('dialog[open]')) closeMenu(); }, 300);
  }
  function closeMenu(focus = false) {
    cancelMenuLeave();
    menuViewportEvents?.abort();
    menuLayoutObserver?.disconnect();
    trigger?.removeEventListener('pointerleave', scheduleMenuLeave);
    trigger?.removeEventListener('pointerenter', cancelMenuLeave);
    if (menu) menu.hidden = true;
    trigger?.setAttribute('aria-expanded', 'false');
    if (focus) trigger?.focus();
  }
  const button = (text, action) => {
    const node = document.createElement('button');
    node.type = 'button';
    node.textContent = text;
    node.addEventListener('click', () => Promise.resolve().then(action).catch(error => state(error.message, true)));
    return node;
  };
  function menuBoundaries(anchor) {
    const panel = anchor.closest('.editor-panel, .preview-panel');
    const owner = anchor.ownerDocument;
    return {
      panel,
      topbar: owner.querySelector('#app-topbar'),
      footers: [panel?.querySelector('.editor-footer, .preview-footer'), owner.querySelector('.app-bottom')].filter(Boolean),
    };
  }
  function positionMenu(event) {
    if (event?.type === 'scroll' && event.target?.nodeType && menu?.contains(event.target)) return;
    if (!menu || menu.hidden) return;
    const owner = trigger.ownerDocument, win = owner.defaultView;
    if (menu.ownerDocument !== owner) owner.body.append(menu);
    const bounds = trigger.getBoundingClientRect();
    const view = win.visualViewport;
    const left = view?.offsetLeft || 0, top = view?.offsetTop || 0;
    const width = view?.width || win.innerWidth, height = view?.height || win.innerHeight;
    menu.style.fontSize = menuFontSize() + 'px';
    const context = owner.createElement('canvas').getContext('2d');
    if (context) context.font = win.getComputedStyle(menu).font;
    const desired = draftTitles.reduce((max, title) => Math.max(max, context ? context.measureText(title).width + 90 : 240), 240);
    const {panel, topbar, footers} = menuBoundaries(trigger);
    const panelBounds = panel?.getBoundingClientRect();
    const workLeft = Math.max(left + 8, (panelBounds?.left ?? -Infinity) + 4);
    const workRight = Math.min(left + width - 8, (panelBounds?.right ?? Infinity) - 4);
    const menuWidth = Math.max(0, Math.min(desired, 400, workRight - workLeft));
    menu.style.width = menuWidth + 'px';
    const focusPopup = trigger.closest('.md-focus-popup')?.getBoundingClientRect();
    const desiredLeft = focusPopup && focusPopup.right + menuWidth + 4 > workRight
      ? focusPopup.left - menuWidth - 4 : (focusPopup ? focusPopup.right + 4 : bounds.left);
    menu.style.left = Math.max(workLeft, Math.min(desiredLeft, workRight - menuWidth)) + 'px';

    const workTop = Math.max(top + 8, (topbar?.getBoundingClientRect().bottom ?? 0) + 4, (panelBounds?.top ?? -Infinity) + 4);
    const bottom = Math.min(top + height - 8, ...footers
      .filter(footer => footer.getClientRects().length)
      .map(footer => footer.getBoundingClientRect().top - 8));
    let menuTop = Math.max(workTop, (focusPopup ? bounds.top : bounds.bottom) + 4);
    const results = menu.querySelector('.md-draft-results');
    const scrollTop = results?.scrollTop;
    menu.style.maxHeight = Math.max(0, bottom - menuTop) + 'px';
    // Use the work area when there is too little room to browse below the trigger.
    const rowHeight = results?.firstElementChild?.offsetHeight || 0;
    menu.style.setProperty('--md-drafts-min-results', rowHeight + 'px');
    if (results && (menu.scrollHeight > menu.clientHeight + 1 ||
        (results.children.length <= 2 && results.scrollHeight > results.clientHeight))) {
      menuTop = workTop;
      menu.style.maxHeight = Math.max(0, bottom - menuTop) + 'px';
    }
    menu.style.top = menuTop + 'px';
    if (results) {
      menu.style.setProperty('--md-draft-scrollbar', `${results.offsetWidth - results.clientWidth}px`);
      results.scrollTop = scrollTop;
    }
  }
  function draftRow(record, addSelection) {
    const row = document.createElement('div');
    row.className = 'md-draft-row';
    row.append(addSelection(record));
    const open = button('', () => restore(record.id));
    open.dataset.draftOpen = record.id;
    open.setAttribute('aria-label', record.title);
    if (record.id === active?.id) open.setAttribute('aria-current', 'true');
    const title = document.createElement('span');
    title.className = 'md-draft-title';
    title.textContent = record.title;
    window.mdOverflowTip?.(open, {target: title, text: () => record.title});
    const time = document.createElement('small');
    time.textContent = formatOneDriveSize(record.bytes) + ' · ' +
      new Date(record.savedAt).toLocaleString('zh-CN', {month:'2-digit', day:'2-digit', hour:'2-digit', minute:'2-digit'});
    open.append(title, time);
    const del = button('', () => remove([record]));
    del.append(window.mdUi.icon(del.ownerDocument, 'trash'));
    del.className = 'md-draft-delete md-delete-icon-button';
    del.setAttribute('aria-label', `删除草稿“${record.title}”`);
    del.title = `删除草稿“${record.title}”`;
    del.dataset.draftDelete = record.id;
    row.append(open, del);
    return row;
  }
  function emptyList(text) {
    const message = document.createElement('p');
    message.textContent = text;
    return message;
  }
  async function renderMenu() {
    const records = await store.listMetadata();
    if (menu.hidden) return;
    const focused = menu.ownerDocument.activeElement;
    const searchPosition = focused?.matches('.md-drafts-search') ? [focused.selectionStart, focused.selectionEnd] : null;
    const scrollTop = menu.querySelector('.md-draft-results')?.scrollTop || 0;
    draftTitles = records.map(record => record.title);
    const available = new Set(records.map(record => record.id));
    for (const id of selection.keys()) if (!available.has(id)) selection.delete(id);

    const toolbar = document.createElement('div');
    toolbar.className = 'md-drafts-heading md-drafts-toolbar';
    const heading = document.createElement('span');
    heading.className = 'md-drafts-count';
    const searchToggle = button('', () => {
      searchOpen = !searchOpen;
      search.hidden = !searchOpen;
      searchToggle.setAttribute('aria-expanded', String(searchOpen));
      if (searchOpen) search.focus({preventScroll:true});
      else {
        search.value = searchText = '';
        renderResults();
        results.scrollTop = 0;
        searchToggle.focus({preventScroll:true});
      }
    });
    searchToggle.className = 'md-drafts-search-toggle';
    searchToggle.setAttribute('aria-label', '搜索草稿');
    searchToggle.setAttribute('aria-controls', 'md-drafts-search');
    searchToggle.setAttribute('aria-expanded', String(searchOpen));
    searchToggle.title = '搜索草稿';
    searchToggle.append(window.mdUi.icon(searchToggle.ownerDocument, 'search'));
    const select = button('', () => {
      selectionMode = !selectionMode;
      if (!selectionMode) selection.clear();
      syncSelection();
    });
    select.className = 'md-draft-touch-select';
    let matches = [];
    const selectAll = selectionControl(() => {
      if (!matches.length) return;
      const allSelected = matches.every(record => selection.has(record.id));
      for (const record of matches) {
        if (allSelected) selection.delete(record.id);
        else if (!selection.has(record.id)) selectRecord(record);
      }
      syncSelection();
    });
    selectAll.classList.add('md-draft-select-all');
    selectAll.setAttribute('aria-label', '选择列表中的全部草稿');
    const titleGroup = document.createElement('div');
    titleGroup.className = 'md-drafts-title-group';
    titleGroup.append(selectAll, heading);
    toolbar.append(titleGroup);
    if (records.length) toolbar.append(select, searchToggle);
    const search = document.createElement('input');
    search.type = 'search'; search.className = 'md-drafts-search'; search.id = 'md-drafts-search';
    search.hidden = !records.length || !searchOpen;
    search.placeholder = '搜索草稿'; search.setAttribute('aria-label', '搜索草稿'); search.value = searchText;
    const results = document.createElement('div');
    results.className = 'md-draft-results';
    const removeSelected = button('', () => {
      if (selection.size) return remove([...selection.values()], true, hiddenSelectionCount());
    });
    removeSelected.className = 'md-drafts-clear';
    const footer = document.createElement('div');
    footer.className = 'md-drafts-footer';
    footer.append(removeSelected);

    function selectRecord(record) {
      selection.set(record.id, {id:record.id, version:record.version, title:record.title});
    }
    function hiddenSelectionCount() {
      return selection.size - matches.filter(record => selection.has(record.id)).length;
    }
    function syncSelection() {
      menu.dataset.selectDrafts = String(selectionMode);
      select.textContent = selectionMode ? '取消选择' : '选择';
      select.setAttribute('aria-pressed', String(selectionMode));
      for (const control of results.querySelectorAll('[data-draft-select]')) {
        control.setAttribute('aria-checked', String(selection.has(control.dataset.draftSelect)));
      }
      const matchedSelected = matches.filter(record => selection.has(record.id)).length;
      const checked = !matchedSelected ? 'false' : matchedSelected === matches.length ? 'true' : 'mixed';
      selectAll.disabled = !matches.length;
      selectAll.setAttribute('aria-checked', checked);
      selectAll.setAttribute('aria-label', checked === 'true' ? '取消选择列表中的全部草稿' : '选择列表中的全部草稿');
      selectAll.firstElementChild.textContent = checked === 'mixed' ? '−' : '✓';
      const hidden = selection.size - matchedSelected;
      removeSelected.textContent = `删除所选 ${selection.size} 份${hidden ? '（含 ' + hidden + ' 份未显示）' : ''}`;
      footer.hidden = removeSelected.hidden = !selection.size;
      positionMenu();
    }
    function selectionControl(action) {
      const control = button('', action);
      const mark = document.createElement('span');
      mark.textContent = '✓';
      mark.setAttribute('aria-hidden','true');
      control.append(mark);
      control.className = 'md-draft-select';
      control.setAttribute('role','checkbox');
      return control;
    }
    function checkbox(record) {
      const control = selectionControl(() => {
        if (selection.has(record.id)) selection.delete(record.id);
        else selectRecord(record);
        syncSelection();
      });
      control.dataset.draftSelect = record.id;
      control.setAttribute('aria-label', `选择草稿“${record.title}”`);
      return control;
    }
    function renderResults() {
      const query = searchText.trim().normalize('NFKC').toLocaleLowerCase();
      matches = query ? records.filter(record => record.title.normalize('NFKC').toLocaleLowerCase().includes(query)) : records;
      heading.textContent = query ? `找到 ${matches.length} 份草稿` : `已保存本地草稿 ${records.length} 份`;
      results.replaceChildren(...matches.map(record => draftRow(record, checkbox)));
      if (!matches.length) results.append(emptyList(query ? '没有匹配的草稿' : '暂无已保存本地草稿'));
      syncSelection();
    }
    search.addEventListener('input', () => {
      searchText = search.value;
      renderResults();
      results.scrollTop = 0;
    });
    menu.replaceChildren(
      button('从本地打开', () => { closeMenu(); input.click(); }),
      button('从链接打开', () => {
        const anchor = trigger;
        closeMenu();
        openUrlMarkdownDialog({
          document:anchor.ownerDocument, anchor,
          reportFailure: (key, text) => window.mdMessages?.publish({
            category:'editor', level:'error', key, text
          }),
          openFile: async ({text, filename}) => {
            await replace({md:text, filename, opts:{}, templateId:'', previewType:''}, undefined, {reportSaveError:false});
            state('已从链接打开 Markdown。');
          },
        });
      }),
      button('从 OneDrive 打开', () => { const target = trigger?.closest('.preview-panel') ? 'preview' : 'editor'; closeMenu(); return window.mdOneDriveAction?.('open', target); }),
      toolbar, search, results, footer,
    );
    renderResults();
    results.scrollTop = scrollTop;
    if (searchPosition && !search.hidden) {
      search.focus({preventScroll:true});
      search.setSelectionRange(...searchPosition);
    }
  }
  async function openMenu(anchor, fileInput) {
    if (menu && !menu.hidden) { closeMenu(true); return; }
    trigger = anchor;
    searchOpen = false;
    selectionMode = false;
    searchText = '';
    selection.clear();
    const keyboard = anchor.matches(':focus-visible');
    input = fileInput;
    if (!menu) {
      menu = document.createElement('div');
      menu.id = 'md-drafts-menu';
      menu.className = 'md-drafts-menu';
      menu.setAttribute('role', 'dialog');
      menu.setAttribute('aria-label', '打开 Markdown');
      menu.tabIndex = -1;
      document.body.append(menu);
      menu.addEventListener('keydown', event => {
        if (event.isComposing) return;
        if (event.key === 'Escape') {
          event.preventDefault();
          event.stopPropagation();
          if (searchOpen && event.target.matches('.md-drafts-search')) menu.querySelector('.md-drafts-search-toggle').click();
          else closeMenu(true);
        }
        if (!event.target.matches?.('input') && (event.key === 'ArrowDown' || event.key === 'ArrowUp')) {
          event.preventDefault();
          const buttons = [...menu.querySelectorAll('button:not(:disabled)')].filter(control => control.getClientRects().length && menu.ownerDocument.defaultView.getComputedStyle(control).visibility !== 'hidden');
          const index = buttons.indexOf(menu.ownerDocument.activeElement);
          buttons[index < 0 ? (event.key === 'ArrowDown' ? 0 : buttons.length - 1) : (index + (event.key === 'ArrowDown' ? 1 : -1) + buttons.length) % buttons.length]?.focus();
        }
      });
      (window.mdWorkspaceHosts?.on || document.addEventListener.bind(document))('click', event => {
        if (event.composedPath().some(node => node.matches?.('.md-draft-confirm'))) return;
        if (!menu.contains(event.target) && !trigger.contains(event.target)) closeMenu();
      });
      (window.mdWorkspaceHosts?.on || document.addEventListener.bind(document))('focusin', event => { if (!menu.contains(event.target) && !trigger.contains(event.target) && !menu.ownerDocument.querySelector('dialog[open]')) closeMenu(); });
      if (window.mdWorkspaceHosts) {
        window.mdWorkspaceHosts.on('resize', positionMenu);
        window.mdWorkspaceHosts.on('scroll', positionMenu, true);
      } else {
        window.addEventListener('resize', positionMenu);
        window.addEventListener('scroll', positionMenu, true);
      }
      menu.addEventListener('pointerleave', scheduleMenuLeave);
      menu.addEventListener('pointerenter', cancelMenuLeave);
      menu.addEventListener('md-toolbar-dismiss', () => closeMenu());
      (window.mdWorkspaceHosts?.on || document.addEventListener.bind(document))('md-preview-pointer-enter', () => { if (!menu.hidden) scheduleMenuLeave(); });
    }
    menu.replaceChildren();
    menuViewportEvents?.abort();
    menuViewportEvents = new AbortController();
    const host = anchor.ownerDocument.defaultView;
    const viewport = host.visualViewport;
    for (const type of ['resize', 'scroll']) viewport?.addEventListener(type, positionMenu, {signal: menuViewportEvents.signal});
    menuLayoutObserver?.disconnect();
    const {panel, topbar, footers} = menuBoundaries(anchor);
    menuLayoutObserver = new host.ResizeObserver(() => positionMenu());
    for (const element of [panel, topbar, ...footers].filter(Boolean)) menuLayoutObserver.observe(element);
    menu.hidden = false;
    positionMenu();
    trigger.addEventListener('pointerleave', scheduleMenuLeave);
    trigger.addEventListener('pointerenter', cancelMenuLeave);
    trigger.setAttribute('aria-controls', menu.id);
    trigger.setAttribute('aria-haspopup', 'dialog');
    trigger.setAttribute('aria-expanded', 'true');
    try { await enqueue(() => saveNow()); } catch { /* 保留文件下载及草稿管理入口。 */ }
    await renderMenu();
    if (menu.hidden) return;
    const entry = keyboard && menu.querySelector('button:not(:disabled)');
    (entry || menu).focus({ preventScroll: true });
  }
  let reconcileAfterComposition = false;
  async function reconcile() {
    if (!startupResolved) return;
    await enqueue(async () => {
      if (active) {
        const current = await store.get(active.id);
        const changed = !current || current.version !== active.version;
        if (changed && isComposing()) { reconcileAfterComposition = true; return; }
        if (changed && activeReceiptWitness?.id === active.id && activeReceiptWitness.version === active.version) {
          await saveNow();
          return;
        }
        if (!current) {
          if (!liveReservation() && same(signature(snapshot()),savedSignature)) reset();
          else {
            const data = snapshot();
            pending = true;
            syncMirror(data, signature(data));
            const saved = await recoverDeleted(data);
            detached = true;
            finishLiveSave(saved);
            notify();
            if (pending) await saveNow();
          }
        }
        else if (changed) {
          if (same(signature(snapshot()),savedSignature)) { apply(current); adopt(current); }
          else state(new DraftConflict().message, true);
        }
      }
      if (menu && !menu.hidden) await renderMenu();
    });
  }
  function reportReconcileError(error) { pending = active ? !same(signature(snapshot()),savedSignature) : pending; syncMirror(); state(error instanceof DraftConflict ? error.message : '草稿未保存：浏览器存储不可用或空间不足。请下载 Markdown 后再离开。', true); }
  function resumeReconcile() {
    if (!reconcileAfterComposition) return;
    reconcileAfterComposition = false;
    reconcile().catch(reportReconcileError);
  }
  if (channel) channel.onmessage = () => reconcile().catch(reportReconcileError);
  document.addEventListener('md-panel-host-change', () => closeMenu());
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') enqueue(() => saveNow()).catch(() => {});
    else reconcile().catch(reportReconcileError);
  });
  window.addEventListener('beforeunload', event => { if (pending) { event.preventDefault(); event.returnValue = ''; } });

  let restored, blank = false;
  if (legacy?.id) {
    const reserved = legacy.reservationStamp ? await store.reservationState(legacy.id,legacy.reservationStamp) : null;
    restored = reserved ? reserved.record : await store.get(legacy.id);
    const staleReserved = !!reserved?.committed.has(legacy.reservationStamp);
    blank = !restored;
    if (!restored && legacy.dirty && !staleReserved) {
      pending = true;
      restored = reserved?.initial ? await saveReservedConflictCopy(legacy) : await recoverDeleted(legacy);
      detached = true;
      blank = false;
      recoveryId = null;
    }
    if (restored && legacy.dirty && !staleReserved && !same(signature(legacy),signature(restored))) {
      // 会话镜像兜住页面在防抖保存前关闭的最后修改；有并发版本时另存，避免覆盖。
      if ((isolateStartup || reserved?.initial) && legacy.version !== restored.version) {
        restored = reserved?.initial ? await saveReservedConflictCopy(legacy) : await recoverDeleted(legacy);
        recoveryId = null;
      } else {
        restored = await store.save({ ...legacy,
          id: legacy.version === restored.version ? restored.id : newId(),
          version: legacy.version === restored.version ? restored.version : 0 }, {activate:!(detached || isolateStartup), reservationStamp:legacy.version === restored.version ? legacy.reservationStamp || '' : ''});
      }
    }
  } else if (legacy?.fresh && legacy?.recoveryId) {
    ({record:restored,blank} = await resolveReservation(legacy));
    detached = true;
    recoveryId = null;
  } else if (legacy?.fresh && (legacy?.detached || isolateStartup) && legacy?.md?.trim()) {
    const reservedId = newId();
    const stamp = newReservationStamp();
    if (mirror({...legacy, recoveryId:reservedId, reservationStamp:stamp}) === false) throw new Error('session storage unavailable');
    restored = await store.save({...legacy, id:reservedId, version:0}, {activate:false, reserveFresh:true, reservationStamp:stamp});
    reservationOwner = reservedId;
    reservationStamp = stamp;
    reservationSignature = signature(legacy);
    detached = true;
  } else if (legacy?.blank) blank = true;
  else if (legacy?.md?.trim()) {
    if (!legacy.fresh) {
      const records = await store.list();
      restored = records.find(record => record.md === legacy.md && JSON.stringify(record.opts) === JSON.stringify(legacy.opts));
    }
    restored ||= await store.save({ ...legacy, id: newId(), version: 0 }, {activate: !(detached || isolateStartup)});
  } else {
    const id = await store.active();
    if (id) restored = await store.get(id);
    blank = id === null || !!id && !restored;
  }
  // A restore candidate is not the editor's active record until boot applies it.
  // Visibility and cross-tab events can fire while boot waits for the policy.
  function finishStartup({ applied = false, fresh = false, freshFilename = '', isolateFresh = false } = {}) {
    const record = applied ? restored : null;
    active = record || null;
    if (record?.id !== reservationOwner) clearReservation();
    localSaveBaseVersion = record?.version ?? null;
    filename = record?.filename || (fresh ? freshFilename : '');
    savedSignature = record ? signature(record) : null;
    freshAtStartup = fresh;
    if (fresh && isolateFresh) detached = true;
    startupResolved = true;
  }
  return { restored, blank, finishStartup, schedule, resumeReconcile, flush: () => enqueue(() => saveNow()), openMenu,
    openFile: (md, name, guard) => replace({ md, filename: name, opts: {}, templateId: '', previewType: '' }, guard),
    createBlank: () => enqueue(async () => { await saveNow(); await store.activate(null); reset(); }),
    replace, store, current: () => active?.id || null };
}
