// A transient IndexedDB read failure must not bind the next document to the old ID.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { buildStatic } from '../src/static-build.mjs';
import { startStaticServer } from '../src/static-server.mjs';
import { Chrome, findChrome } from '../src/chrome.mjs';

const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const A = '# Preserved draft A', B = '# Independent draft B';
const dirtyA = A + '\n\nConfirmed edit';
const identityModes = ['full', 'body-only', 'normal', 'native-16', 'native-120'].flatMap(limit =>
  ['first','edited'].map(phase => 'identity/'+limit+'/'+phase)).concat(['identity/pending/before','identity/pending/after','identity/deleted/committed','identity/fork/conflict']);
const previousModes = ['blank', 'blank-edited', 'file', 'same-A', 'dirty-blank', 'dirty-file',
  'dirty-template', 'startup-handoff', 'dirty-handoff', 'write-denied', 'ime-switch', 'ime-menu', 'long-mirror-quota'];
const recoveryModes = ['flush','broadcast'].flatMap(route => ['normal','before','after','mirror','later','remote-edit','remote-delete','retry-edit','retry-fork'].map(s => 'identity/normal/recovery:'+route+':'+s));
const twinModes=['new','restore'].flatMap(kind=>['early','overlap','late','late-edit','late-clear','late-ime','late-delete','late-delete-edit'].map(when=>'identity/normal/twin:'+kind+':'+when));
const clearBeforeModes=['new','restore'].flatMap(kind=>['early','overlap','late','reload'].map(when=>'identity/normal/twin:'+kind+':clear-before-'+when));
const matchingModes=['new','restore'].flatMap(kind=>['first','second','fork','options','template','other-id'].map(edge=>'identity/normal/twin:'+kind+':match-'+edge));
const clearControls=['first-visit','blank','identity/fork/conflict','identity/deleted/committed'];
const twinControls=['identity/fork/conflict','identity/deleted/committed','identity/full/first'];
const modes = process.argv.includes('--matching-only') ? matchingModes : process.argv.includes('--clear-before-only') ? [...clearBeforeModes,...clearControls] : process.argv.includes('--twins-only') ? [...twinModes,...twinControls] : process.argv.includes('--recovery-only') ? recoveryModes : process.argv.includes('--identity-only') ? identityModes : [...previousModes,...identityModes,...recoveryModes,...twinModes,...clearBeforeModes,...matchingModes,'first-visit'];
const input = (text, name) => `(() => {
  const dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, {type:'text/markdown'}));
  const el = document.querySelector('input[type=file]'); el.files=dt.files; el.dispatchEvent(new Event('change'));
})()`;
// Find the native boundary without replacing Storage APIs or assuming a quota.
function fillSessionStorage(slack) {
  const pad='m11-padding'; let low=0,high=16*1024*1024;
  while(low+1<high) {
    const mid=Math.floor((low+high)/2);
    try {sessionStorage.setItem(pad,'x'.repeat(mid));low=mid;}
    catch(e){if(e.name!=='QuotaExceededError')throw e;high=mid;}
  }
  if(!low || high===16*1024*1024)throw new Error('Could not locate the native quota');
  sessionStorage.setItem(pad,'x'.repeat(low-slack));
}
const inject = function () {
  if (window.top !== window || !/^https?:$/.test(location.protocol)) return;
  if (!sessionStorage.getItem('m9-seed')) {
    sessionStorage.setItem('m9-seed', '1');
    sessionStorage.setItem('md2pdf:draft', JSON.stringify({blank:true, md:''}));
  }
  const identityLimit=sessionStorage.getItem('m11-limit');
  if(['full','body-only'].includes(identityLimit)) {
    window.m11Hits=0;
    const put=Storage.prototype.setItem;
    Storage.prototype.setItem=function(k,v){
      if(this===sessionStorage && k==='md2pdf:draft') {
        const value=JSON.parse(v);
        if(value?.filename==='B.md' && (identityLimit==='full' || value.id)) {
          window.m11Hits++;
          throw new DOMException('Full','QuotaExceededError');
        }
      }
      return put.call(this,k,v);
    };
  }
  const cap=sessionStorage.getItem('m9-draft-cap');
  if (cap !== null) {
    sessionStorage.removeItem('m9-draft-cap');
    window.m9QuotaHits=0;
    const put=Storage.prototype.setItem;
    Storage.prototype.setItem=function(k,v) {
      if(this===sessionStorage && k==='md2pdf:draft' && v.length>Number(cap)){
        window.m9QuotaHits++; throw new DOMException('Full','QuotaExceededError');
      }
      return put.call(this,k,v);
    };
  }
  if (!sessionStorage.getItem('m9-abort')) return;
  sessionStorage.removeItem('m9-abort');
  const original = IDBObjectStore.prototype.get;
  IDBObjectStore.prototype.get = function (...args) {
    if (this.name !== 'drafts' || this.transaction.mode !== 'readonly') return original.apply(this,args);
    IDBObjectStore.prototype.get = original;
    const request = original.apply(this,args);
    window.m9Aborted = true; this.transaction.abort(); return request;
  };
};
async function run(url, mode, temp) {
  const chrome = new Chrome(findChrome(), temp);
  async function evaluate(expression, userGesture=false) {
    const r = await chrome.send('Runtime.evaluate', {expression:'(async()=>('+expression+'))()', returnByValue:true, awaitPromise:true, userGesture});
    assert.ok(!r.exceptionDetails,r.exceptionDetails?.exception?.description || JSON.stringify(r.exceptionDetails));
    return r.result.value;
  }
  async function wait(expression) {
    for (let i=0;i<150;i++) {
      try { if (await evaluate(expression)) return; } catch (e) { if (!/context|navigated/i.test(e.message)) throw e; }
      await sleep(40);
    }
    assert.fail('Timeout: '+expression);
  }
  async function reload() {
    const time=await evaluate('performance.timeOrigin');
    await chrome.send('Page.reload'); await wait('performance.timeOrigin!=='+time+' && window.__MD2PDF_APP_READY__');
  }
  async function view() {
    await evaluate('mdDrafts.flush()');
    return evaluate(`({editor:mdEditor.getValue(), current:mdDrafts.current(), global:await mdDrafts.store.active(),
      rows:await mdDrafts.store.list(), summaries:await mdDrafts.store.listMetadata()})`);
  }
  async function mouseClick(selector) {
    const p=await evaluate('(()=>{const r=document.querySelector('+JSON.stringify(selector)+').getBoundingClientRect();return {x:r.x+r.width/2,y:r.y+r.height/2}})()');
    await chrome.send('Input.dispatchMouseEvent',{type:'mousePressed',button:'left',clickCount:1,...p});
    await chrome.send('Input.dispatchMouseEvent',{type:'mouseReleased',button:'left',clickCount:1,...p});
  }
  const createMenu = async (selector, beforeClick) => {
    if (mode==='ime-menu') await mouseClick('button[aria-label="创建 Markdown"]');
    else
    await evaluate(`document.querySelector('button[aria-label="创建 Markdown"]').click()`);
    const target='document.querySelector('+JSON.stringify('#md-create-menu '+selector)+')';
    await wait(target); if (beforeClick) await beforeClick();
    if (mode==='ime-menu') await mouseClick('#md-create-menu '+selector); else await evaluate(target+'.click()');
  };
  try {
    await chrome.start();
    if(mode!=='first-visit') await chrome.send('Page.addScriptToEvaluateOnNewDocument',{source:'('+inject.toString()+')()'});
    await chrome.send('Page.navigate',{url}); await wait('window.__MD2PDF_APP_READY__ && window.mdDrafts');
    if(mode==='first-visit'){
      // No injected mirror, saved row, handoff, or app-specific storage.
      const first=await view();assert.match(first.editor,/仿生机械手控制方案/);
      assert.deepEqual(first.rows.map(row=>[row.id,row.md]),[[first.current,first.editor]]);
      await reload();assert.deepEqual(await view(),first);return;
    }
    await evaluate(input(A,'A.md')); await wait('mdEditor.getValue()==='+JSON.stringify(A)+' && mdDrafts.current()');
    const original=await view(), a=original.rows.find(d=>d.id===original.current);
    assert.deepEqual([original.rows.length,a.md,a.filename],[1,A,'A.md']);
    const oldSummary=original.summaries.find(d=>d.id===a.id);
    let other;
    if (mode==='long-mirror-quota' || mode.startsWith('identity/')) {
      other=await evaluate("mdDrafts.store.save({id:'fixture-other',version:0,md:'# Other',filename:'Other.md',opts:{}})");
    }
    const dirty=mode.startsWith('dirty-') || mode==='startup-handoff';
    const handoff = () => evaluate(`sessionStorage.setItem('md2pdf:handoff',JSON.stringify({id:'paper', type:'paper', title:'Synthetic',md:${JSON.stringify(B)},replaceConfirmed:true}))`);
    if (mode==='startup-handoff') await handoff();
    await evaluate("sessionStorage.setItem('m9-abort','yes')"); await reload();
    assert.equal(await evaluate('!!window.m9Aborted && !window.mdDrafts'),true,'did not enter fallback');
    if (mode!=='startup-handoff') assert.equal(await evaluate('mdEditor.getValue()'),A);
    if (mode.startsWith('identity/')) {
      const [,limit,phase]=mode.split('/');
      const source=B+'\n\n'+('b'.repeat(256));
      let body=source, id, version;
      await evaluate(input(source,'B.md')); await wait('mdEditor.getValue()==='+JSON.stringify(source));
      await evaluate('sessionStorage.setItem("m11-limit",'+JSON.stringify(limit==='deleted'?'body-only':limit)+')');
      await reload(); await wait('window.mdDrafts');
      await evaluate(`(() => {
        window.m11Reports=[]; const report=mdStatus.set.bind(mdStatus);
        mdStatus.set=(...args)=>{if(args[1]==='draft')m11Reports.push(args[2]);return report(...args)};
      })()`);
      async function check(label,{allowRefusal=false}={}) {
        const error=await evaluate('window.mdDrafts ? mdDrafts.flush().then(()=>null,e=>e.message) : "manager unavailable"');
        const snap=await evaluate(`(async()=>{
          const manager=window.mdDrafts,store=manager?.store || await (await import('./draft-store.mjs')).openDraftStore();
          try{return {editor:mdEditor.getValue(),current:manager?.current() || null,global:await store.active(),
            rows:await store.list(),summaries:await store.listMetadata()};}finally{if(!manager)store.close();}
        })()`);
        assert.deepEqual(snap.rows.find(d=>d.id===a.id),a);
        assert.deepEqual(snap.summaries.find(d=>d.id===a.id),oldSummary);
        assert.deepEqual(snap.rows.find(d=>d.id===other.id),other);
        assert.equal(snap.global,other.id);
        assert.deepEqual(snap.summaries.find(m=>m.id===other.id),{id:other.id,title:other.title,
          version:other.version,bytes:Buffer.byteLength(other.md),savedAt:other.savedAt});
        const items=snap.rows.filter(d=>d.filename==='B.md');
        console.log(mode,label,JSON.stringify({count:snap.rows.length,b:items.map(d=>({id:d.id,version:d.version,
          end:d.md.slice(-8),summary:snap.summaries.find(m=>m.id===d.id)})),editorEnd:snap.editor.slice(-8),current:snap.current}));
        assert.equal(snap.editor,body,'visible body regressed');
        assert.equal(snap.summaries.length,snap.rows.length);
        if(error) {
          assert.ok(allowRefusal && !id && !items.length,'failed after a reported save or created an orphan');
          assert.equal(snap.rows.length,2);
          assert.notEqual(snap.current,a.id);
          const reports=await evaluate('window.m11Reports || []');
          if(['first','edited'].includes(label))assert.match(reports.at(-1)||'',/下载/);
          return;
        }
        if(['first','edited'].includes(label)) assert.equal(
          await evaluate('m11Reports.at(-1)'),'草稿已保存到此浏览器。','do not claim a save before it completes');
        assert.equal(items.length,1,'duplicate/lost B');
        const [b]=items;
        assert.equal(snap.rows.length,3);
        assert.equal(snap.current,b.id); if(id)assert.equal(b.id,id,'saved identity changed');
        assert.equal(b.md,body); assert.equal(b.filename,'B.md');
        assert.equal(b.version,version??1);
        assert.deepEqual(snap.summaries.find(m=>m.id===b.id),{id:b.id,title:'Independent draft B',version:b.version,
          bytes:Buffer.byteLength(body),savedAt:b.savedAt});
        id=b.id; version=b.version;
      }
      if(phase.startsWith('twin:')){
        const [,kind,when]=phase.split(':');
        if(kind==='restore'){
          body+=' confirmed';await evaluate('mdEditor.setValue('+JSON.stringify(body)+')');await check('first');
        }
        await checkTwinReservation({kind,when,body,a,oldSummary,other,chrome,evaluate,wait,reload,view});return;
      }
      if(limit==='pending'){
        // Hold the first save on either side of the actual IDB commit. Edit
        // while the UI has not adopted its ID; reload without waiting for it.
        await evaluate(`(()=>{
          const store=mdDrafts.store,save=store.save.bind(store);
          store.save=async(record,opts)=>{
            if(record.filename!=='B.md')return save(record,opts);
            if(${JSON.stringify(phase)}==='after')await save(record,opts);
            window.m11Held=record.id; return new Promise(()=>{});
          };
          mdEditor.setValue(${JSON.stringify(source+' confirmed')});void mdDrafts.flush();
        })()`); await wait('window.m11Held');
        id=await evaluate('window.m11Held'); version=phase==='after'?2:1; body=source+' confirmedXYZ';
        await evaluate('mdEditor.setValue('+JSON.stringify(body)+')');
        await reload(); await check('interrupted-refresh');
        await reload(); await check('repeat-refresh');return;
      }
      // Enter new text and flush in one page turn, before the autosave timer fires.
      body+=' confirmed';
      await evaluate('(()=>{mdEditor.setValue('+JSON.stringify(body)+');'+
        (limit.startsWith('native-') ? '('+fillSessionStorage.toString()+')('+Number(limit.slice(7))+');' : '')+'})()');
      await check('first',{allowRefusal:limit!=='normal'});
      if (phase.startsWith('recovery:')) {
        const [,route,scenario]=phase.split(':');
        await checkDeletedRecovery({route,scenario,id,body,a,oldSummary,other,evaluate,wait,reload,view});
        return;
      }
      if(limit==='fork'){
        // Duplicate the tab after its first save, including the session
        // snapshot. Both copies independently reach the same revision.
        await reload(); await wait('window.mdDrafts'); await check('opener-refresh');
        assert.ok(await evaluate("!!(window.twin=window.open(location.href,'_blank'))",true));
        await wait('window.twin && !twin.closed && twin.__MD2PDF_APP_READY__ && twin.mdDrafts');
        assert.equal(await evaluate('twin.mdDrafts.current()'),id);
        const conflict=await evaluate(`(async()=>{
          twin.mdEditor.setValue(twin.mdEditor.getValue()+'ALT');
          mdEditor.setValue(mdEditor.getValue()+'X');mdEditor.setValue(mdEditor.getValue()+'YZ');
          await mdDrafts.flush();
          try{await twin.mdDrafts.flush();return null;}catch(e){return e.message;}
        })()`);
        assert.match(conflict||'',/其他页面/);
        let prior;
        for(let round=0;round<2;round++){
          const t=await evaluate('twin.performance.timeOrigin');
          await evaluate('twin.location.reload()');
          await wait('twin.performance.timeOrigin!=='+t+' && twin.__MD2PDF_APP_READY__ && twin.mdDrafts');
          await evaluate('twin.mdDrafts.flush()');
          const state=await view();
          const copy=await evaluate('({id:twin.mdDrafts.current(),editor:twin.mdEditor.getValue()})');
          assert.notEqual(copy.id,id);assert.equal(copy.editor,body+'ALT');
          assert.equal(state.global,other.id);assert.equal(state.current,id);assert.equal(state.editor,body+'XYZ');
          assert.equal(state.rows.length,4);assert.equal(state.summaries.length,4);
          assert.deepEqual(state.rows.find(d=>d.id===a.id),a);
          assert.deepEqual(state.rows.find(d=>d.id===other.id),other);
          for(const [key,md,ver] of [[id,body+'XYZ',2],[copy.id,body+'ALT',1]]){
            const row=state.rows.find(d=>d.id===key);assert.ok(row);
            assert.deepEqual([row.md,row.filename,row.version],[md,'B.md',ver]);
            assert.deepEqual(state.summaries.find(m=>m.id===key),{id:key,title:'Independent draft B',
              version:ver,bytes:Buffer.byteLength(md),savedAt:row.savedAt});
          }
          if(prior)assert.deepEqual({state,copy},prior);
          prior={state,copy};
        }
        return;
      }
      if(limit==='deleted'){
        // An independently opened connection deletes the committed row before
        // this page can reconcile. Its only durable mirror is still pre-adopt.
        assert.ok(id && await evaluate('window.m11Hits>0'));
        await evaluate(`(async()=>{
          const otherStore=await (await import('./draft-store.mjs')).openDraftStore();
          try{await otherStore.remove([await otherStore.get(${JSON.stringify(id)})]);}
          finally{otherStore.close();}
        })()`);
        for(const release of [false,true]){
          if(release)await evaluate('sessionStorage.removeItem("m11-limit")');
          await reload(); await wait('window.mdDrafts');
          const recovered=await view();
          assert.deepEqual(recovered.rows.map(d=>d.id).sort(),[a.id,other.id].sort(),'deleted B must not be re-created under any ID');
          assert.deepEqual(recovered.rows.find(d=>d.id===a.id),a);
          assert.deepEqual(recovered.rows.find(d=>d.id===other.id),other);
          assert.deepEqual(recovered.summaries.map(d=>d.id).sort(),[a.id,other.id].sort());
          assert.equal(recovered.global,other.id);
          assert.notEqual(recovered.current,id);assert.notEqual(recovered.editor,body);
        }
        return;
      }
      if(limit==='full') assert.ok(await evaluate('window.m11Hits>0'));
      if(phase==='edited'){
        body+='XYZ'; if(id) version++;
        await evaluate('mdEditor.setValue('+JSON.stringify(body)+')');
        await check('edited',{allowRefusal:limit!=='normal'});
      }
      await reload();
      await check('constrained-refresh',{allowRefusal:limit!=='normal'});
      await evaluate('(()=>{sessionStorage.removeItem("m11-limit");sessionStorage.removeItem("m11-padding")})()');
      await reload(); await wait('window.mdDrafts');
      await check('released-refresh');
      await reload(); await wait('window.mdDrafts'); await check('repeat-refresh');
      return;
    }
    if (mode==='long-mirror-quota') {
      const longer=B+'\u005cn\u005cn'+'b'.repeat(16384);
      await evaluate(input(longer,'B.md')); await wait('mdEditor.getValue()==='+JSON.stringify(longer));
      assert.deepEqual(await evaluate(`['md2pdf:draft','md2pdf:startup-draft'].map(k=>JSON.parse(sessionStorage.getItem(k)).md)`),[A,longer]);
      await evaluate("sessionStorage.setItem('m9-draft-cap',sessionStorage.getItem('md2pdf:draft').length)");
      await reload(); await wait('window.mdDrafts');
      // Either a safely reserved B or a failed save is valid; the recovery
      // information must survive another reload without generating a second B.
      await evaluate("mdDrafts.flush().catch(()=>{})");
      assert.ok(await evaluate('window.m9QuotaHits>0'),'fixture did not actually reject the B mirror');
      assert.equal(await evaluate('mdEditor.getValue()'),longer);
      assert.equal(await evaluate('mdDrafts.store.active()'),other.id);
      await reload(); await wait('window.mdDrafts');
      const saved=await view(), b=saved.rows.filter(d=>d.md===longer);
      assert.deepEqual(saved.rows.find(d=>d.id===a.id),a);
      assert.deepEqual(saved.rows.find(d=>d.id===other.id),other);
      assert.equal(saved.global,other.id);
      assert.equal(saved.rows.length,3,'duplicate/lost B after recovery');
      assert.equal(b.length,1); assert.equal(b[0].id,saved.current); assert.equal(b[0].filename,'B.md');
      assert.equal(saved.editor,longer); assert.equal(saved.summaries.length,3);
      assert.deepEqual(saved.summaries.find(d=>d.id===a.id),oldSummary);
      await reload(); await wait('window.mdDrafts'); assert.deepEqual(await view(),saved);
      return;
    }
    if (dirty && mode!=='startup-handoff') await evaluate('mdEditor.setValue('+JSON.stringify(dirtyA)+')');
    let expected=B;
    if (mode==='dirty-handoff') {
      // Both boots lose IDB access. Persist the pending A edit on pagehide, then
      // consume an independent template handoff; the third boot recovers both.
      await handoff(); await evaluate("sessionStorage.setItem('m9-abort','yes')"); await reload();
      assert.equal(await evaluate('!!window.m9Aborted && !window.mdDrafts'),true);
    } else if (mode==='same-A') { expected=dirtyA; await evaluate('mdEditor.setValue('+JSON.stringify(expected)+')'); }
    else if (mode==='write-denied') {
      await evaluate(`(() => {
        window.m9Reports=[];const report=mdStatus.set.bind(mdStatus);
        mdStatus.set=(...args)=>{window.m9Reports.push(args[2]);return report(...args)};
        const put=Storage.prototype.setItem;
        Storage.prototype.setItem=function(k,v){if(this===sessionStorage && k.startsWith('md2pdf:'))throw new DOMException('Full','QuotaExceededError');return put.call(this,k,v)};
      })()`);
      await createMenu('[aria-label="创建空文件"]'); await wait('m9Reports.some(x=>/未保存|失败/.test(x))');
      assert.ok(!await evaluate("m9Reports.includes('已创建空白文档。')"));
      expected=A; assert.equal(await evaluate('mdEditor.getValue()'),A);
    } else if (mode==='dirty-template') {
      await createMenu('[data-template-id="paper"]');
      await wait('!!document.querySelector("dialog[open] button.primary") || window.currentTemplateId==="paper"');
      await evaluate('document.querySelector("dialog[open] button.primary")?.click()');
      await wait('window.currentTemplateId==="paper" && mdEditor.getValue()!=='+JSON.stringify(dirtyA)); expected=await evaluate('mdEditor.getValue()');
    } else if (mode.includes('file')) {
      await evaluate(input(B,'B.md')); await wait('mdEditor.getValue()==='+JSON.stringify(B));
    } else if (mode!=='startup-handoff') {
      if (mode.startsWith('ime-')) {
        await evaluate("((window.m9Ends=[]),document.addEventListener('compositionend',e=>window.m9Ends.push(e.data),true),true)");
        await evaluate('((mdEditor.focus(),mdEditor.setSelection('+A.length+','+A.length+')),true)');
        await chrome.send('Input.imeSetComposition',{text:'zhong',selectionStart:5,selectionEnd:5});
        await wait("mdEditor.getValue().includes('zhong')");
      }
      // Opening the popup itself moves focus and may cause a genuine browser
      // composition commit. Invoke its actual command without blurring first.
      if (mode==='ime-switch') await evaluate('mdCreateBlank()');
      else await createMenu('[aria-label="创建空文件"]',mode==='ime-menu' ? async () => {
        assert.deepEqual(await evaluate('m9Ends'),[],'opening menu committed provisional pinyin');
      } : undefined);
      await wait('mdEditor.getValue()===""');
      expected=(mode==='blank')?'':B;
      if (expected) await evaluate('mdEditor.setValue('+JSON.stringify(B)+')');
    }
    assert.equal(await evaluate('mdEditor.getValue()'),expected);
    await reload(); await wait('window.mdDrafts'); let recovered=await view();
    assert.equal(recovered.global,original.global,'fallback transition replaced the globally active record');
    const old=recovered.rows.find(d=>d.id===a.id);
    const expectedA = (dirty && mode!=='startup-handoff') || mode==='same-A' ? dirtyA : A;
    assert.deepEqual([old?.md,old?.filename,old?.version],[expectedA,'A.md',a.version+Number(expectedA!==A)],'original record');
    const meta=recovered.summaries.find(d=>d.id===a.id);
    if (expectedA===A) assert.deepEqual(meta,oldSummary,'original summary');
    else assert.deepEqual([meta.title,meta.version,meta.bytes],[old.title,old.version,Buffer.byteLength(expectedA)]);
    assert.equal(recovered.editor,expected,'restored visible document');
    const independent = !['blank','same-A','write-denied'].includes(mode);
    assert.equal(recovered.rows.length,1+Number(independent));
    assert.equal(recovered.summaries.length,recovered.rows.length);
    if (independent) {
      assert.notEqual(recovered.current,a.id);
      const b=recovered.rows.find(d=>d.id===recovered.current); assert.equal(b.md,expected);
      assert.equal(b.filename || '',mode.includes('file')?'B.md':'');
      if (['dirty-template','startup-handoff','dirty-handoff'].includes(mode)) assert.equal(b.templateId,'paper');
      await evaluate('mdEditor.setValue('+JSON.stringify(expected+'\n\nB edited')+')'); recovered=await view();
    } else if (mode==='blank') assert.ok(!recovered.current);
    else assert.equal(recovered.current,a.id);
    await reload(); await wait('window.mdDrafts'); assert.deepEqual(await view(),recovered,'second reload must be idempotent');
  } finally { await chrome.stop(); }
}

// Exercise the two production detection paths independently. Only the session
// mirror and the boundary around store.save are fault-injected: actual IDB
// transactions, conflict detection, broadcast delivery and page boot are real.
async function checkDeletedRecovery({route,scenario,id,body,a,oldSummary,other,evaluate,wait,reload,view}) {
  const gated=['before','after'].includes(scenario);
  const live=scenario.startsWith('retry-');
  const limited=['mirror','later','remote-edit','remote-delete'].includes(scenario);
  const latest=body+'XYZ'+(scenario==='later'?'END':'');
  async function initiate(old,route,scenario,limited) {
    const store=mdDrafts.store, peer=await (await import('./draft-store.mjs')).openDraftStore();
    try { await peer.remove([await peer.get(old)]); } finally { peer.close(); }
    const save=store.save.bind(store),put=Storage.prototype.setItem;
    const spy=window.recoveryProbe={attempts:[],hits:0};
    Storage.prototype.setItem=function(key,value) {
      if(this!==sessionStorage || key!=='md2pdf:draft')return put.call(this,key,value);
      if(limited && spy.reserved){spy.hits++;throw new DOMException('After reservation','QuotaExceededError');}
      const res=put.call(this,key,value), m=JSON.parse(value);
      if(m.recoveryId && m.recoveryId!==old && m.md.endsWith('XYZ'))spy.reserved=m.recoveryId;
      return res;
    };
    store.save=async(record,opts)=>{
      spy.attempts.push(record.id);
      if(record.id===old || record.filename!=='B.md')return save(record,opts);
      if(!spy.id) {
        spy.id=record.id;
        if(scenario.startsWith('retry-')){
          await save(record,opts); // Commit succeeded; acknowledgement was lost.
          const peer=await (await import('./draft-store.mjs')).openDraftStore();
          try{
            const row=await peer.get(record.id);
            await peer.save({...row,md:row.md+' REMOTE'},{activate:false});
          }finally{peer.close();}
          if(scenario==='retry-fork')mdEditor.setValue(mdEditor.getValue()+' LOCAL');
          spy.rejected=true;
          throw new Error('Lost acknowledgement after commit');
        }
        if(scenario==='before' || scenario==='after') {
          if(scenario==='after')await save(record,opts);
          spy.held=true;
          return new Promise(()=>{}); // Browser is reloaded; never resolve to adopt().
        }
      }
      return save(record,opts);
    };
    mdEditor.setValue(mdEditor.getValue()+'XYZ');
    if(route==='flush')void mdDrafts.flush().catch(e=>{spy.error=e.message;});
    else {
      const ch=new BroadcastChannel('md2pdf-drafts');ch.postMessage({changed:true});ch.close();
    }
  }
  await evaluate('('+initiate+')('+[id,route,scenario,limited].map(JSON.stringify).join(',')+')');
  await wait(live?'window.recoveryProbe.rejected':gated?'window.recoveryProbe.held':'window.recoveryProbe.id && mdDrafts.current()===recoveryProbe.id');
  const probe=await evaluate('window.recoveryProbe'), r=probe.id;
  assert.ok(r && r!==id);
  assert.deepEqual(probe.attempts.slice(0,route==='flush'?2:1),route==='flush'?[id,r]:[r]);
  assert.equal(probe.reserved,r,'durable reservation before R transaction');
  if(live){
    let prior;
    for(let n=0;n<3;n++){
      if(n){await reload();await wait('window.mdDrafts');}
      const state=await view(), fork=scenario==='retry-fork', remote=state.rows.find(row=>row.id===r);
      assert.equal(remote?.md,latest+' REMOTE','retry overwrote a peer edit');
      assert.equal(remote.version,2);
      const local=state.rows.find(row=>row.id===state.current);
      assert.equal(state.editor,fork?latest+' LOCAL':remote.md);
      assert.equal(local.md,state.editor);assert.equal(local.filename,'B.md');
      if(fork){assert.notEqual(local.id,r);assert.equal(local.version,1);}else assert.equal(local.id,r);
      assert.deepEqual(state.rows.map(row=>row.id).sort(),[a.id,other.id,r,...(fork?[local.id]:[])].sort());
      assert.equal(state.global,other.id);
      assert.deepEqual(state.rows.find(row=>row.id===a.id),a);
      assert.deepEqual(state.rows.find(row=>row.id===other.id),other);
      assert.equal(state.rows.length,state.summaries.length);
      for(const row of state.rows)assert.deepEqual(state.summaries.find(m=>m.id===row.id),
        {id:row.id,title:row.title,version:row.version,bytes:Buffer.byteLength(row.md),savedAt:row.savedAt});
      if(prior)assert.deepEqual(state,prior,'live result must survive repeated refresh');
      prior=state;
    }
    return;
  }
  if(gated){
    const committed=await evaluate('mdDrafts.store.get('+JSON.stringify(r)+')');
    if(scenario==='before')assert.ok(!committed); else assert.equal(committed.md,latest);
    assert.notEqual(await evaluate('mdDrafts.current()'),r,'R not adopted at test boundary');
  }else{
    if(scenario==='later')await evaluate("mdEditor.setValue(mdEditor.getValue()+'END')");
    const before=await view();
    assert.deepEqual([before.current,before.editor],[r,latest]);
    assert.deepEqual(before.rows.map(d=>d.id).sort(),[r,a.id,other.id].sort());
    if(limited)assert.ok(await evaluate('recoveryProbe.hits>0'),'postreservation mirror fault not exercised');
  }
  if(scenario==='remote-edit' || scenario==='remote-delete'){
    await evaluate(`(async()=>{const peer=await (await import('./draft-store.mjs')).openDraftStore();
      try{const row=await peer.get(${JSON.stringify(r)}); ${scenario==='remote-edit'?
        "await peer.save({...row,md:row.md+' REMOTE'},{activate:false})":
        "await peer.remove([row])"};}finally{peer.close();}})()`);
  }
  let previous;
  for(let n=0;n<2;n++){
    await reload();await wait('window.mdDrafts');
    const state=await view(), deleted=scenario==='remote-delete';
    const ids=[a.id,other.id,...(deleted?[]:[r])].sort();
    assert.deepEqual(state.rows.map(d=>d.id).sort(),ids,'no obsolete or extra recovery body');
    assert.deepEqual(state.summaries.map(d=>d.id).sort(),ids,'summary and body identity sets agree');
    assert.equal(state.global,other.id);
    assert.deepEqual(state.rows.find(d=>d.id===a.id),a);
    assert.deepEqual(state.rows.find(d=>d.id===other.id),other);
    assert.deepEqual(state.summaries.find(d=>d.id===a.id),oldSummary);
    assert.deepEqual(state.summaries.find(d=>d.id===other.id),{id:other.id,title:other.title,
      version:other.version,bytes:Buffer.byteLength(other.md),savedAt:other.savedAt});
    if(!deleted){
      const row=state.rows.find(d=>d.id===r), expected=latest+(scenario==='remote-edit'?' REMOTE':'');
      assert.deepEqual([state.current,state.editor,row.md,row.filename],[r,expected,expected,'B.md']);
      assert.equal(row.version,['later','remote-edit'].includes(scenario)?2:1);
      assert.deepEqual(state.summaries.find(d=>d.id===r),{id:r,title:'Independent draft B',version:row.version,
        bytes:Buffer.byteLength(row.md),savedAt:row.savedAt});
    }else{
      assert.notEqual(state.current,id);assert.notEqual(state.current,r);assert.notEqual(state.editor,latest);
    }
    if(previous)assert.deepEqual(state,previous,'second refresh changed persisted recovery');
    previous=state;
  }
}

// The twin has already committed the held snapshot. Change its record again
// before the opener receives the conflict, without relying on broadcast timing.
async function checkResolvedTwinEdge({when,key,body,a,oldSummary,other,chrome,evaluate,wait}){
  const original=body+'XYZ', ime=when==='late-ime', changed=when==='late-delete-edit';
  const local=original+(ime?'中':' EXTRA');
  if(ime){
    await evaluate(`(async()=>{
      const store=twin.mdDrafts.store,row=await store.get(m13ID);
      await store.save({...row,md:row.md+' REMOTE'},{activate:false});
    })()`);
    await chrome.send('Page.bringToFront');
    await evaluate('((mdEditor.focus(),mdEditor.setSelection('+original.length+','+original.length+')),true)');
    await chrome.send('Input.imeSetComposition',{text:'zhong',selectionStart:5,selectionEnd:5});
    await wait('mdEditor.getValue()==='+JSON.stringify(original+'zhong'));
  }else{
    await evaluate('(async()=>{const s=twin.mdDrafts.store;await s.remove([await s.get(m13ID)]);})()');
    if(changed)await evaluate('mdEditor.setValue('+JSON.stringify(local)+')');
  }
  await evaluate('m13Release()');await evaluate('m13First');
  if(ime){
    const pending=await evaluate("({editor:mdEditor.getValue(),rows:await mdDrafts.store.list(),mirror:JSON.parse(sessionStorage.getItem('md2pdf:draft'))})");
    assert.equal(pending.editor,original+'zhong','incoming winner must not replace ongoing composition');
    assert.ok(!pending.mirror.md.includes('zhong'));
    assert.equal(pending.rows.length,3);assert.equal(pending.rows.find(r=>r.id===key)?.md,original+' REMOTE');
    await chrome.send('Input.insertText',{text:'中'});
    await wait('mdEditor.getValue()==='+JSON.stringify(local)+
      ' && JSON.parse(sessionStorage.getItem("md2pdf:draft")).md==='+JSON.stringify(local));
  }
  await evaluate('mdDrafts.flush()');
  const read=()=>evaluate("({current:mdDrafts.current(),editor:mdEditor.getValue(),rows:await mdDrafts.store.list(),summaries:await mdDrafts.store.listMetadata(),global:await mdDrafts.store.active()})");
  const state=await read(),rows=state.rows;
  assert.equal(state.global,other.id);assert.deepEqual(rows.find(r=>r.id===a.id),a);assert.deepEqual(rows.find(r=>r.id===other.id),other);
  assert.deepEqual(state.summaries.find(r=>r.id===a.id),oldSummary);
  const old=rows.find(r=>r.id===key);
  if(ime)assert.deepEqual([old?.md,old?.version],[original+' REMOTE',2]);else assert.equal(old,undefined);
  assert.equal(rows.length,2+Number(ime)+Number(ime || changed));
  assert.deepEqual(state.summaries.map(r=>r.id).sort(),rows.map(r=>r.id).sort());
  for(const row of rows)assert.deepEqual(state.summaries.find(r=>r.id===row.id),
    {id:row.id,title:row.title,version:row.version,bytes:Buffer.byteLength(row.md),savedAt:row.savedAt});
  assert.notEqual(state.current,key);
  if(ime || changed){
    const fork=rows.find(r=>r.id===state.current);
    assert.deepEqual([state.editor,fork?.md,fork?.version],[local,local,1]);
  }
  const time=await evaluate('performance.timeOrigin');await chrome.send('Page.reload');
  await wait('performance.timeOrigin!=='+time+' && window.mdDrafts && window.__MD2PDF_APP_READY__');
  await evaluate('mdDrafts.flush()');
  const after=await read();assert.deepEqual(after.rows,state.rows);assert.deepEqual(after.summaries,state.summaries);
  assert.equal(after.global,other.id);
  if(ime || changed)assert.deepEqual([after.current,after.editor],[state.current,local]);
  else assert.notEqual(after.editor,original);
}

// Real tabs inherit the same cleared mirror. Do not infer identity from equal text:
// a committed receipt, the same ID, and the complete current snapshot must agree.
async function checkSameClearHandoff({edge,cut,key,a,other,chrome,evaluate,wait,reload,view}){
  const text='同稿续写',local=edge==='fork'?'原页另写':text;
  const sig=r=>[r.md,r.opts,r.templateId,r.previewType,r.filename];
  const mirror=()=>evaluate("JSON.parse(sessionStorage.getItem('md2pdf:draft'))");
  await evaluate("mdEditor.setValue('')");
  const clear=await mirror();
  assert.equal(clear.md,'');assert.equal(clear.recoveryId,key);assert.ok(clear.reservationStamp);
  assert.ok(await evaluate("!!(window.twin=window.open('about:blank','_blank'))",true));
  if(cut){
    await evaluate('m13Release()');await wait('typeof m14ReleaseClear==="function"');
    assert.equal(await evaluate('(await mdDrafts.store.get(m13ID)).version'),1);
  }
  await evaluate('void(twin.location.href=location.href)');
  await wait('twin.__MD2PDF_APP_READY__ && twin.mdDrafts');
  assert.deepEqual(await evaluate('[twin.mdDrafts.current(),twin.mdEditor.getValue()]'),[key,'']);
  assert.equal(await evaluate('mdDrafts.store.reservationState(m13ID,'+
    JSON.stringify(clear.reservationStamp)+').then(s=>s.committed.size)'),1);
  await evaluate('twin.mdEditor.setValue('+JSON.stringify(text)+')');await evaluate('twin.mdDrafts.flush()');
  // Commit a peer's configuration independently of the opener, on the real DB.
  if(edge==='options' || edge==='template'){
    const change=edge==='options'?'opts:{...r.opts,fontSize:r.opts.fontSize===16?12:16}':"templateId:r.templateId==='paper'?'gb':'paper'";
    await evaluate('(async()=>{const store=twin.mdDrafts.store,r=await store.get(m13ID);return store.save({...r,'+change+'},{activate:false});})()');
  }
  const remote=await evaluate('mdDrafts.store.get(m13ID)');
  assert.equal(remote.version,1+Number(cut)+1+Number(['options','template'].includes(edge)));
  const independent=edge==='other-id' ? await evaluate("(async()=>{const s=twin.mdDrafts.store,r=await s.get(m13ID);return s.save({...r,id:'fixture-identical',version:0},{activate:false})})()") : null;
  if(independent)assert.deepEqual(sig(independent),sig(remote));
  await chrome.send('Page.bringToFront');await evaluate('void mdEditor.focus()');
  await chrome.send('Input.insertText',{text:local});await wait('mdEditor.getValue()==='+JSON.stringify(local));
  const pending=await mirror(),fork=['fork','options','template'].includes(edge);
  if(fork)assert.notDeepEqual(sig(pending),sig(remote));else assert.deepEqual(sig(pending),sig(remote));
  if(edge==='options' || edge==='template')assert.equal(pending.md,remote.md);
  await evaluate(cut?'m14ReleaseClear()':'m13Release()');assert.equal(await evaluate('m13First'),null);
  const s=await view(),current=s.rows.find(r=>r.id===s.current);
  assert.equal(s.editor,local);assert.equal(s.global,other.id);
  assert.deepEqual(s.rows.find(r=>r.id===a.id),a);assert.deepEqual(s.rows.find(r=>r.id===other.id),other);
  assert.deepEqual(s.rows.find(r=>r.id===key),remote);
  if(independent)assert.deepEqual(s.rows.find(r=>r.id===independent.id),independent);
  assert.equal(s.current===key,!fork);assert.equal(s.rows.length,3+Number(fork)+Number(!!independent));
  assert.deepEqual(sig(current),sig(pending));assert.equal(current.version,fork?1:remote.version);
  for(let i=0;i<2;i++){await reload();await wait('window.mdDrafts');assert.deepEqual(await view(),s);}
  await evaluate("mdEditor.setValue(mdEditor.getValue()+' END')");const next=await view();
  assert.equal(next.current,s.current);assert.equal(next.global,s.global);
  assert.deepEqual(next.rows.filter(r=>r.id!==s.current),s.rows.filter(r=>r.id!==s.current));
  const updated=next.rows.find(r=>r.id===s.current);
  assert.equal(updated.md,local+' END');assert.equal(updated.version,current.version+1);
  await reload();await wait('window.mdDrafts');assert.deepEqual(await view(),next);
}

// Open a real second tab: it inherits the opener's still-unbound session mirror.
async function checkTwinReservation({when,kind,body,a,oldSummary,other,chrome,evaluate,wait,reload,view}) {
  const match=when.startsWith('match-');
  const cut=when==='clear-before-overlap' || (match && when!=='match-first');
  function holdFirstSave(kind,cut) {
    return (async()=>{
      const store=mdDrafts.store, old=mdDrafts.current();
      if(kind==='restore') {
        if(!old) throw Error('Expected existing draft for deletion');
        const peer=await (await import('./draft-store.mjs')).openDraftStore();
        try{await peer.remove([await peer.get(old)]);}finally{peer.close();}
      }else if(old)throw Error('Expected unbound first save');
      const save=store.save.bind(store);
      store.save=async(row,opts)=>{
        if(!window.m13ID && !row.version && row.id!==old){
          window.m13ID=row.id;
          await new Promise(resolve=>{window.m13Release=resolve;});
        }
        // Hold the opener's follow-up clear after v1 has landed, until the twin finishes startup.
        if(cut && row.id===window.m13ID && row.version===1 && !window.m14ReleaseClear)
          await new Promise(resolve=>{window.m14ReleaseClear=resolve;});
        return save(row,opts);
      };
      mdEditor.setValue(mdEditor.getValue()+'XYZ');
      window.m13First=mdDrafts.flush().then(()=>null,e=>e.message);
    })();
  }
  await evaluate('('+holdFirstSave+')('+JSON.stringify(kind)+','+cut+')');
  await wait('typeof window.m13Release==="function"');
  const key=await evaluate('m13ID');
  if(match)return checkSameClearHandoff({edge:when.slice(6),cut,key,a,other,chrome,evaluate,wait,reload,view});
  const clearBefore=when.startsWith('clear-before-');
  if(clearBefore){
    when=when.slice('clear-before-'.length);
    // The opener has an uncommitted B. Clear BEFORE window.open copies its mirror.
    await evaluate("mdEditor.setValue('')");
    const mirror=await evaluate("JSON.parse(sessionStorage.getItem('md2pdf:draft'))");
    assert.equal(mirror.md,'');assert.equal(mirror.recoveryId,key);assert.ok(mirror.reservationStamp);
    if(kind==='new')assert.equal(mirror.blank,true);
  }
  const single=when==='reload';
  if(single){await reload();await wait('window.mdDrafts');return verifyClear();}
  assert.ok(await evaluate("!!(window.twin=window.open('about:blank','_blank'))",true));
  if(when==='early') {await evaluate('m13Release()');await wait('mdDrafts.current()===m13ID');
    if(clearBefore){assert.equal(await evaluate('m13First'),null);await evaluate('mdDrafts.flush()');}
  }
  if(when==='overlap'){
    // Release the writer as the reader *queues* its first relevant read.
    // The outcome, not the number/order of metadata requests, is asserted.
    function releaseOnRead(cut){
      if(window.top!==window || !window.opener || (cut && opener.m14ResumeRead))return;
      const get=IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get=function(k){
        const req=get.call(this,k);
        if(this.name==='drafts' && this.transaction.mode==='readonly' && k===opener.m13ID){
          IDBObjectStore.prototype.get=get;
          window.m13Hit=true;
          if(cut){
            // Preserve the real empty IDB snapshot, but delay resolving it to the app.
            const tx=this.transaction, done=tx.oncomplete;
            tx.oncomplete=e=>{
              opener.m14ReadEmpty=req.result===undefined;
              opener.m14ResumeRead=()=>done.call(tx,e);
              opener.m13Release();
            };
          }else opener.m13Release();
        }
        return req;
      };
    }
    const t=(await chrome.send('Target.getTargets')).targetInfos.find(t=>t.openerId && t.url==='about:blank');
    assert.ok(t,'missing child tab');
    const {sessionId}=await chrome.send('Target.attachToTarget',{targetId:t.targetId,flatten:true});
    async function child(method,params={}){
      const id=++chrome.id;
      return new Promise((resolve,reject)=>{
        const timer=setTimeout(()=>{chrome.pending.delete(id);reject(Error(method+' timed out'));},5000);
        chrome.pending.set(id,{resolve:m=>{clearTimeout(timer);m.error?reject(Error(m.error.message)):resolve(m.result);},
          reject:e=>{clearTimeout(timer);reject(e);}});
        chrome.ws.send(JSON.stringify({id,sessionId,method,params}));
      });
    }
    await child('Page.enable');
    await child('Page.addScriptToEvaluateOnNewDocument',{source:'('+releaseOnRead+')('+cut+')'});
  }
  await evaluate('void(twin.location.href=location.href)');
  if(cut){
    await wait('window.m14ResumeRead && window.m14ReleaseClear');
    assert.equal(await evaluate('m14ReadEmpty'),true,'twin first read must see an absent reserved row');
    assert.equal(await evaluate('(await mdDrafts.store.get(m13ID)).version'),1,'opener has committed only v1');
    await evaluate('m14ResumeRead()');
  }
  await wait('twin.__MD2PDF_APP_READY__ && twin.mdDrafts');
  if(cut){
    assert.deepEqual(await evaluate('[twin.mdDrafts.current(),twin.mdEditor.getValue()]'),[key,'']);
    await evaluate('m14ReleaseClear()');
  }
  if(when==='overlap')assert.ok(await evaluate('!!twin.m13Hit'));
  const edit=when==='late-edit', clear=when==='late-clear';
  if(when.startsWith('late')){
    assert.equal(await evaluate('twin.mdDrafts.current()'),key,'child must commit before opener');
    if(['late-ime','late-delete','late-delete-edit'].includes(when))return await checkResolvedTwinEdge({when,key,body,a,oldSummary,other,chrome,evaluate,wait});
    if(edit || clear)await evaluate('mdEditor.setValue('+JSON.stringify(clear?'':body+'XYZ appended')+')');
    await evaluate('m13Release()');
  }
  assert.equal(await evaluate('m13First'),null,'first save should adopt the winning receipt');
  await evaluate('mdDrafts.flush()');await evaluate('mdDrafts.flush()');
  async function snapshot(expected,version){
    const s=await evaluate(`({first:mdDrafts.current(),second:${single?'null':'twin.mdDrafts.current()'},editor:mdEditor.getValue(),
      copy:${single?'null':'twin.mdEditor.getValue()'},global:await mdDrafts.store.active(),rows:await mdDrafts.store.list(),
      summaries:await mdDrafts.store.listMetadata()})`);
    assert.deepEqual([s.first,s.second,s.editor,s.copy,s.global],[key,single?null:key,expected,single?null:expected,other.id]);
    assert.deepEqual(s.rows.map(x=>x.id).sort(),[a.id,other.id,key].sort());
    assert.deepEqual(s.rows.find(x=>x.id===a.id),a);assert.deepEqual(s.rows.find(x=>x.id===other.id),other);
    assert.deepEqual(s.summaries.map(x=>x.id).sort(),s.rows.map(x=>x.id).sort());
    assert.deepEqual(s.summaries.find(x=>x.id===a.id),oldSummary);
    const row=s.rows.find(x=>x.id===key);
    assert.equal(row.md,expected);assert.equal(row.filename,'B.md');
    if(version!==undefined)assert.equal(row.version,version);else assert.ok(row.version>=1);
    for(const r of [row,other])assert.deepEqual(s.summaries.find(x=>x.id===r.id),
      {id:r.id,title:r.title,version:r.version,bytes:Buffer.byteLength(r.md),savedAt:r.savedAt});
    return row.version;
  }
  async function refreshTwin(){
    const old=await evaluate('twin.performance.timeOrigin');await evaluate('twin.location.reload()');
    await wait('twin.performance.timeOrigin!=='+old+' && twin.__MD2PDF_APP_READY__ && twin.mdDrafts');
  }
  async function verifyClear(){
    const refresh=single?reload:refreshTwin;
    const v=await snapshot('');
    await refresh();await snapshot('',v);
    await evaluate("mdEditor.setValue('After handoff')");await evaluate('mdDrafts.flush()');
    await refresh();await snapshot('After handoff',v+1);
  }
  if(clearBefore)return verifyClear();
  const md=clear?'':body+'XYZ'+(edit?' appended':''), version=edit || clear?2:1;
  if(edit || clear)await refreshTwin(); // Twin's own binding is older than the opener's pending confirmed edit.
  await snapshot(md,version);await refreshTwin();await snapshot(md,version);
  // The original tab is still open; a real subsequent edit must save normally.
  await evaluate("mdEditor.setValue(mdEditor.getValue()+'END')");await evaluate('mdDrafts.flush()');
  await refreshTwin();await snapshot(md+'END',version+1);
}

const app=createApp(), temp=await mkdtemp(path.join(os.tmpdir(),'md2pdf-fallback-'));
let staticServer;
const failures=[];
try {
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  staticServer=await startStaticServer({directory:(await buildStatic()).directory,port:0});
  for (const [kind,port] of [['server',app.server.address().port],['static',staticServer.address().port]]) {
    for (const mode of modes) {
      try { await run('http://127.0.0.1:'+port+'/',mode,temp); console.log(kind,mode,'PASS'); }
      catch(error){ failures.push(kind+'/'+mode); console.error(kind,mode,error.stack); }
    }
  }
  assert.deepEqual(failures,[]);
} finally {
  await app.close(); if(staticServer) await new Promise(resolve=>staticServer.close(resolve));
  await rm(temp,{recursive:true,force:true});
}
