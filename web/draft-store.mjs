import { firstHeadingTitle, frontmatterTitle } from './editor-files.mjs';

export function draftTitle({ md = '', filename = '', opts = {} }) {
  return frontmatterTitle(md, opts.type || '') || firstHeadingTitle(md) || filename.replace(/\.(md|markdown|mdown)$/i, '') || '未命名文档';
}
const withTitle = record => record ? { ...record, title: draftTitle(record) } : record;

const summary = record => ({id:record.id,title:draftTitle(record),savedAt:record.savedAt,
  version:record.version,bytes:new TextEncoder().encode(record.md || '').length});

const reservationKey = id => 'fresh-reservation:' + id;
const reservationStampKey = (id, stamp) => reservationKey(id) + ':' + stamp;

export class DraftConflict extends Error {
  constructor() { super('草稿已在其他页面修改或删除，请先下载当前 Markdown，再重新打开草稿。'); }
}

// 更新和删除均在同一个事务中核对版本，避免旧标签页覆盖新内容或复活已删草稿。
export function openDraftStore(factory = globalThis.indexedDB) {
  return new Promise((resolve, reject) => {
    const request = factory.open('md2pdf-local-documents', 2);
    request.onupgradeneeded = () => {
      const db = request.result;
      if (!db.objectStoreNames.contains('drafts')) db.createObjectStore('drafts', {keyPath:'id'});
      if (!db.objectStoreNames.contains('meta')) db.createObjectStore('meta');
      const summaries = db.createObjectStore('summaries', {keyPath:'id'});
      // The versionchange transaction commits both stores or neither; old tabs
      // close on versionchange. Migration is the only whole-library scan.
      request.transaction.objectStore('drafts').openCursor().onsuccess = event => {
        const cursor = event.target.result;
        if (!cursor) return;
        summaries.put(summary(cursor.value));
        cursor.continue();
      };
    };
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error('请关闭其他 md2pdf 页面后重试。'));
    request.onsuccess = () => {
      const db = request.result;
      db.onversionchange = () => db.close();
      function transact(mode, work) {
        return new Promise((done, fail) => {
          const tx = db.transaction(['drafts', 'meta', 'summaries'], mode);
          let result, failure;
          tx.oncomplete = () => done(result);
          tx.onabort = tx.onerror = () => fail(failure || tx.error || new Error('无法保存草稿。'));
          work(tx.objectStore('drafts'), tx.objectStore('meta'), value => { result = value; }, error => { failure = error; tx.abort(); }, tx.objectStore('summaries'));
        });
      }
      resolve({
        close: () => db.close(),
        list: () => transact('readonly', (drafts, meta, done) => {
          drafts.getAll().onsuccess = event => done(event.target.result.map(withTitle).sort((a, b) => b.savedAt - a.savedAt || a.id.localeCompare(b.id)));
        }),
        listMetadata: () => transact('readonly', (drafts, meta, done, fail, summaries) => {
          summaries.getAll().onsuccess = event => done(event.target.result.sort((a,b)=>b.savedAt-a.savedAt || a.id.localeCompare(b.id)));
        }),
        get: id => transact('readonly', (drafts, meta, done) => { drafts.get(id).onsuccess = event => done(withTitle(event.target.result)); }),
        reservationState: (id, ...stamps) => transact('readonly', (drafts, meta, done) => {
          // A pending save may commit between separate transactions. The row,
          // initial marker and receipts must describe one consistent snapshot.
          const row = drafts.get(id), initial = meta.get(reservationKey(id));
          const receipts = [...new Set(stamps.filter(Boolean))].map(stamp => [stamp, meta.get(reservationStampKey(id, stamp))]);
          const last = receipts.at(-1)?.[1] || initial;
          last.onsuccess = () => done({
            record: withTitle(row.result), initial: initial.result,
            committed: new Set(receipts.filter(([, request]) => request.result).map(([stamp]) => stamp)),
          });
        }),
        active: () => transact('readonly', (drafts, meta, done) => { meta.get('active').onsuccess = event => done(event.target.result); }),
        activate: id => transact('readwrite', (drafts, meta) => { meta.put(id, 'active'); }),
        activateIf: (expected, next) => transact('readwrite', (drafts, meta, done) => {
          meta.get('active').onsuccess = event => {
            if (event.target.result !== expected) { done(false); return; }
            if (next === undefined) meta.delete('active'); else meta.put(next, 'active');
            done(true);
          };
        }),
        save: (record, { activate = true, reserveFresh = false, reservationStamp = '' } = {}) => transact('readwrite', (drafts, meta, done, fail, summaries) => {
          const check = () => { drafts.get(record.id).onsuccess = event => {
            const previous = event.target.result;
            if (record.version ? !previous || previous.version !== record.version : previous) { fail(new DraftConflict()); return; }
            const next = { ...record, version: (previous?.version || 0) + 1, savedAt: Date.now() };
            next.title = draftTitle(next);
            drafts.put(next);
            // A receipt identifies this exact editor snapshot, not a counter
            // cloned with sessionStorage into another tab. Keep the markers
            // after deletion: an interrupted tab must not recreate the old ID.
            if (reserveFresh) {
              meta.put(reservationStamp || true, reservationKey(next.id));
              if (reservationStamp) meta.put(true, reservationStampKey(next.id,reservationStamp));
            } else if (reservationStamp) meta.get(reservationKey(next.id)).onsuccess = event => {
              if (event.target.result) meta.put(true, reservationStampKey(next.id,reservationStamp));
            };
            summaries.put(summary(next));
            if (activate) meta.put(next.id, 'active');
            done(next);
          }; };
          if (reserveFresh) meta.get(reservationKey(record.id)).onsuccess = event => {
            if (event.target.result) { fail(new DraftConflict()); return; }
            check();
          }; else check();
        }),
        remove: records => transact('readwrite', (drafts, meta, done, fail, summaries) => {
          for (const record of records) {
            drafts.get(record.id).onsuccess = event => {
              const current = event.target.result;
              if (current && current.version !== record.version) { fail(new DraftConflict()); return; }
              drafts.delete(record.id);
              summaries.delete(record.id);
            };
          }
          meta.get('active').onsuccess = event => {
            if (records.some(record => record.id === event.target.result)) meta.put(null, 'active');
          };
          done(true);
        }),
      });
    };
  });
}
