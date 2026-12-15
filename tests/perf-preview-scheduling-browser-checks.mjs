import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {setTimeout as sleep} from 'node:timers/promises';
import {createApp} from '../src/server.mjs';
import {buildStatic} from '../src/static-build.mjs';
import {startStaticServer} from '../src/static-server.mjs';
import {Chrome,findChrome} from '../src/chrome.mjs';

const app = createApp();
let staticServer;
const temp = await mkdtemp(path.join(os.tmpdir(),'md2pdf-scheduling-'));
const flags = process.argv.slice(2);
const fixtures = [false, true].filter(isStatic => !flags.includes('--server') || !isStatic).filter(isStatic => !flags.includes('--static') || isStatic);
const timeout = async (fn, delay) => { await sleep(delay); await fn(); };

async function run(url, isStatic) {
  const chrome = new Chrome(findChrome(),temp);
  async function evaluate(expression, userGesture = false) {
    const r = await chrome.send('Runtime.evaluate',{expression,returnByValue:true,awaitPromise:true,userGesture}).catch(error=>{throw new Error(error.message+' evaluating '+expression,{cause:error});});
    assert.equal(r.exceptionDetails,undefined,r.exceptionDetails?.exception?.description);
    return r.result.value;
  }
  async function wait(expression) {
    for (let i=0;i<280;i++) {
      try { if (await evaluate('Promise.resolve('+expression+').then(Boolean)')) return; } catch(error) {
        if (!/context|navigat/i.test(error.message)) throw error;
      }
      await sleep(30);
    }
    assert.fail('Timed out: '+expression+' '+JSON.stringify(await evaluate('({app:window.__MD2PDF_APP_READY__,calls:window.previewRequests?.length,status:document.querySelector("#status")?.textContent,visibility:document.visibilityState,rect:document.querySelector("#preview")?.getBoundingClientRect().toJSON()})')));
  }
  async function reload({confirmLeave = false} = {}) {
    const previous = await evaluate('performance.timeOrigin');
    // A draft can install a beforeunload warning. Accept it only when the
    // fixture intentionally reloads with a dirty mirror.
    let dialog;
    const onDialog = event => {
      if (JSON.parse(event.data).method === 'Page.javascriptDialogOpening')
        dialog = chrome.send('Page.handleJavaScriptDialog',{accept:confirmLeave});
    };
    chrome.ws.addEventListener('message',onDialog);
    try {
      await chrome.send('Page.reload');
      await wait(`performance.timeOrigin!==${previous} && window.mdEditor`);
      await dialog;
    } finally { chrome.ws.removeEventListener('message',onDialog); }
  }
  const settled = () => wait('window.mdDrafts && window.__MD2PDF_PREVIEW_READY__');
  const observe = () => evaluate(`window.frame=document.querySelector('#preview');window.writes=0;
    new MutationObserver(records=>writes+=records.length).observe(frame,{attributes:true,attributeFilter:['srcdoc']});
    window.hidePreview=()=>{frame.style.display='none';document.dispatchEvent(new Event('md-window-layout'))};
    window.revealPreview=()=>{frame.style.removeProperty('display');document.dispatchEvent(new Event('md-window-layout'))}`);
  try {
    await chrome.start();
    await chrome.send('Emulation.setDeviceMetricsOverride',{width:1440,height:900,deviceScaleFactor:1,mobile:false});
    await chrome.send('Page.addScriptToEvaluateOnNewDocument',{source:'('+function(){
      if (window.top !== window) return;
      if (sessionStorage.getItem('test-disable-draft-broadcast')) window.BroadcastChannel=undefined;
      window.previewRequests=[];
      window.previewSchedules=[];
      const delay = window.setTimeout;
      window.setTimeout = function(callback, milliseconds, ...args) {
        // An explicit gate makes the delete-before-autosave branch deterministic.
        // Only A's existing 350 ms save timer is gated, never B's writes.
        if (window.holdDraftAutosave && milliseconds===350) return delay.call(this,callback,30000,...args);
        if (callback?.name !== 'renderPreview') return delay.call(this,callback,milliseconds,...args);
        const entry = {delay: milliseconds, scheduled:performance.now(), md:window.mdEditor?.getValue()};
        previewSchedules.push(entry);
        return delay.call(this, (...values) => { entry.started=performance.now(); callback(...values); },milliseconds,...args);
      };
      const open=IDBFactory.prototype.open;
      IDBFactory.prototype.open=function(...args){
        const request=open.apply(this,args);
        if (args[0] !== 'md2pdf-local-documents') return request;
        window.draftsStarted=true;
        if (!sessionStorage.getItem('test-hold-drafts')) return request;
        const handler=Object.getOwnPropertyDescriptor(IDBRequest.prototype,'onsuccess');
        Object.defineProperty(request,'onsuccess',{set(callback){
          handler.set.call(request,event=>{window.releaseDraftRead=()=>callback.call(request,event)});
        }});
        return request;
      };
      const raw=window.fetch;
      window.fetch=(url,opts)=>{
        if (window.holdAssetBoundary && String(url).endsWith('/version-data.json') && /assetBoundary/.test(new Error().stack)) {
          return new Promise(resolve=>{window.releaseAssetBoundary=()=>resolve(raw(url,opts));});
        }
        if(url==='/api/policy' && sessionStorage.getItem('test-hold-policy')) return new Promise(resolve=>{
          window.releasePolicy=()=>resolve(raw(url,opts));
        });
        if(/^\/api\/(?:render|preview)$/.test(String(url))) {
          previewRequests.push({md:JSON.parse(opts.body).md});
          if(window.holdResponse) return new Promise(resolve=>{
            window.releaseResponse=(ok)=>resolve(ok ? raw(url,{...opts,signal:undefined}) : new Response('{}',{status:500}));
          });
        }
        return raw(url,opts);
      };
    }+')()'});
    await chrome.send('Page.navigate',{url});
    await wait('window.mdDrafts && window.__MD2PDF_APP_READY__');
    const changeComposition = text => chrome.send('Input.imeSetComposition',{
      text,selectionStart:text.length,selectionEnd:text.length
    });
    const selectForComposition = (from, to = from) =>
      evaluate(`mdEditor.focus();mdEditor.setSelection(${from},${to})`);
    const runtime = isStatic ? 'static' : 'server';
    const mirror = "JSON.parse(sessionStorage.getItem('md2pdf:draft'))";
    const snapshot = (old, other) => evaluate(`(async()=>({
      editor:mdEditor.getValue(),current:mdDrafts.current(),mirror:${mirror},old:await mdDrafts.store.get(${JSON.stringify(old)}),
      stored:mdDrafts.current() && await mdDrafts.store.get(mdDrafts.current()),
      rows:await mdDrafts.store.listMetadata(), global:await mdDrafts.store.active(),
      other:await mdDrafts.store.get(${JSON.stringify(other)}),
    }))()`);
    const addAtEnd = async value => {
      const before = await evaluate('mdEditor.getValue()');
      await selectForComposition(before.length);
      await chrome.send('Input.insertText',{text:value});
      await wait(`mdEditor.getValue()===${JSON.stringify(before+value)}`);
    };
    const m8 = {};
    for (const name of ['confirm','cancel-pending','ordinary-pending','cancel-clean','missed-broadcast-refresh']) {
      const refresh = name==='missed-broadcast-refresh';
      const compositional = ['confirm','cancel-pending','cancel-clean'].includes(name);
      const fixture = '# Conflict A '+name;
      const pendingEdit = ['cancel-pending','ordinary-pending','missed-broadcast-refresh'].includes(name);
      const wanted = name==='cancel-clean' ? '' : fixture+(pendingEdit?' plus':'')+(name==='confirm'?'中':'');
      if (refresh) {
        await evaluate("sessionStorage.setItem('test-disable-draft-broadcast','yes')");
        await reload();
        await wait("window.mdDrafts && typeof BroadcastChannel==='undefined'");
      }
      // These storage cases control save order, independent of renderer speed.
      // M7 and M5 exercise the actual preview lifecycle below.
      await evaluate(`document.querySelector('#preview').style.display='none';
        document.dispatchEvent(new Event('md-window-layout'))`);
      await evaluate(`mdDrafts.replace({md:${JSON.stringify(fixture)},filename:'Conflict-A.md',
        templateId:'paper',previewType:'general',opts:{fontSize:'13'}})`);
      await evaluate('mdDrafts.flush()');
      const old=await evaluate('mdDrafts.current()');
      await evaluate("window.m8DeleteTab=window.open(location.href,'m8-delete-tab');void 0",true);
      await wait(`window.m8DeleteTab?.mdDrafts?.current()===${JSON.stringify(old)}`);
      await evaluate("m8DeleteTab.mdDrafts.openFile('# Other','Other.md')");
      await evaluate(`m8DeleteTab.document.querySelector('button[aria-label="打开 Markdown"]').click()`);
      const target = `.md-draft-row:has([data-draft-open="${old}"]) .md-draft-delete`;
      await wait(`m8DeleteTab.document.querySelector(${JSON.stringify(target)})`);
      await evaluate(`m8DeleteTab.document.querySelector(${JSON.stringify(target)}).click()`);
      await wait("m8DeleteTab.document.querySelector('.md-draft-confirm[open] .primary')");
      const other=await evaluate('m8DeleteTab.mdDrafts.current()');
      await chrome.send('Page.bringToFront');
      await evaluate('mdDrafts.flush()');
      await wait(`mdDrafts.store.active().then(id=>id===${JSON.stringify(other)})`);
      const before=await snapshot(old,other);
      assert.equal(before.old.md,fixture);
      const unaffected=before.rows.map(x=>x.id).filter(id=>id!==old).sort();
      await evaluate("window.holdDraftAutosave=true");
      if (pendingEdit) await addAtEnd(' plus');
      const confirmed = fixture+(pendingEdit?' plus':'');
      if (compositional) {
        await selectForComposition(confirmed.length);
        await changeComposition('zhong');
        await wait(`mdEditor.getValue()===${JSON.stringify(confirmed+'zhong')}`);
      }
      assert.equal((await snapshot(old,other)).old.md,fixture,'delete must precede the autosave');
      await evaluate("m8DeleteTab.document.querySelector('.md-draft-confirm[open] .primary').click()");
      await wait(`mdDrafts.store.get(${JSON.stringify(old)}).then(r=>!r)`);
      assert.equal(await evaluate('m8DeleteTab.mdEditor.getValue()'),'# Other');
      if (compositional) {
        await sleep(420);
        const during=await snapshot(old,other);
        assert.equal(during.editor,confirmed+'zhong','remote deletion must wait for the composition');
        assert.equal(during.mirror.md,confirmed,'preedit must stay out of session storage');
        assert.deepEqual(during.rows.map(x=>x.id).sort(),unaffected,'no copy before composition ends');
        if (name==='confirm') await chrome.send('Input.insertText',{text:'中'});
        else await changeComposition('');
      }
      if (refresh) {
        const beforeReload=await snapshot(old,other);
        assert.deepEqual({id:beforeReload.mirror.id,md:beforeReload.mirror.md,dirty:beforeReload.mirror.dirty},
          {id:old,md:wanted,dirty:true},'startup must see the dirty mirror of a deleted ID');
        assert.deepEqual(beforeReload.rows.map(x=>x.id).sort(),unaffected);
        // Do not let a pagehide flush race the reload: this fixture models a
        // missed update followed by a close where only sessionStorage survives.
        await evaluate(`window.addEventListener('pagehide',e=>e.stopImmediatePropagation(),true);
          document.addEventListener('visibilitychange',e=>e.stopImmediatePropagation(),true);`);
        await reload({confirmLeave:true});
        await wait('window.mdDrafts');
      } else {
        await wait(`mdDrafts.current()!==${JSON.stringify(old)}`);
        await evaluate('window.holdDraftAutosave=false;mdDrafts.flush()');
      }
      const after=await snapshot(old,other);
      assert.equal(after.editor,wanted,`M8 ${runtime}: ${name} loses confirmed text`);
      assert.equal(after.old,undefined,'must never resurrect the old ID');
      assert.deepEqual(after.other,before.other,'must not overwrite the other draft');
      assert.equal(after.global,other,'recovery must not change the other tab’s active draft');
      assert.equal(after.mirror.md,wanted);
      assert.equal(after.mirror.dirty,false);
      if (wanted) {
        assert.ok(after.current && after.current!==old && after.current!==other,'must get a new draft ID');
        assert.equal(after.mirror.id,after.current);
        assert.equal(after.mirror.version,after.stored.version);
        assert.deepEqual({md:after.stored.md,filename:after.stored.filename,
          templateId:after.stored.templateId,opts:after.stored.opts},
          {md:wanted,filename:before.old.filename,templateId:before.old.templateId,opts:before.old.opts});
        assert.deepEqual(after.rows.map(r=>r.id).sort(),[...unaffected,after.current].sort(),'exactly one copy');
        const summary=after.rows.find(r=>r.id===after.current);
        assert.deepEqual({title:summary.title,bytes:summary.bytes,version:summary.version},
          {title:wanted.slice(2),bytes:new TextEncoder().encode(wanted).length,version:after.stored.version});
        if (!refresh) {
          await evaluate(`const channel=new m8DeleteTab.BroadcastChannel('md2pdf-drafts');
            channel.postMessage({changed:true});channel.postMessage({changed:true});channel.close();`);
        }
        const reopened = after.current;
        await reload();
        await wait('window.mdDrafts && !!window.__MD2PDF_APP_READY__');
        await evaluate('mdDrafts.flush()');
        const roundTrip=await snapshot(old,other);
        assert.equal(roundTrip.editor,wanted);
        assert.equal(roundTrip.current,reopened,'refresh must not create a second copy');
        assert.deepEqual(roundTrip.rows.map(r=>r.id).sort(),[...unaffected,reopened].sort());
        assert.deepEqual(roundTrip.other,before.other);
        assert.equal(roundTrip.global,other);
        if (name==='confirm') {
          await addAtEnd(' again');
          await evaluate('mdDrafts.flush()');
          const edited=await snapshot(old,other);
          assert.equal(edited.current,reopened);
          assert.equal(edited.stored.md,wanted+' again');
          assert.equal(edited.mirror.md,wanted+' again');
          assert.equal(edited.old,undefined);
          assert.deepEqual(edited.other,before.other);
          assert.equal(edited.global,other);
        }
      } else {
        assert.equal(after.current,null);
        assert.equal(after.mirror.id,undefined);
        assert.equal(after.mirror.blank,true);
        assert.deepEqual(after.rows.map(x=>x.id).sort(),unaffected,'clean cancellation must not create a copy');
      }
      // Reopen any existing named tab from this profile after refresh to close
      // it, so it cannot leak into the next scenario or receive future edits.
      await evaluate("window.open('', 'm8-delete-tab')?.close();void 0",true);
      m8[name]=true;
    }
    console.log(JSON.stringify({runtime,m8}));
    if (flags.includes('--m8-only')) return;
    await evaluate("sessionStorage.removeItem('test-disable-draft-broadcast')");
    await reload();
    await settled();

    const original=await evaluate(`(async()=>{
      const previous=(await mdDrafts.store.list()).map(({id,version})=>({id,version}));
      await mdDrafts.store.remove(previous);
      return mdDrafts.store.save({id:'startup-A',version:0,md:'# Saved A',filename:'old.md',
        opts:{type:'',theme:'',landscape:'',toc:'',numbering:'',fontSize:'12',margin:'',lineHeight:''},
        templateId:'paper',previewType:'general'});
    })()`);
    const prepareRace = async mode => {
      await evaluate(`(async()=>{await mdDrafts.store.activate('startup-A');
        sessionStorage.removeItem('md2pdf:draft');
        sessionStorage.setItem('test-hold-${mode}','yes');})()`);
      await reload();
      await wait("window.releasePolicy || window.releaseDraftRead");
      assert.equal(await evaluate('!!window.__MD2PDF_APP_READY__'),false);
    };
    const release = () => evaluate("sessionStorage.removeItem('test-hold-drafts');sessionStorage.removeItem('test-hold-policy');(releaseGate=>releaseGate())(window.releasePolicy||window.releaseDraftRead)");
    const assertOriginal = async () => assert.deepEqual(await evaluate("mdDrafts.store.get('startup-A')"),original,'startup input overwrote original draft A');
    const assertFresh = async value => {
      await evaluate('mdDrafts.flush()');
      await assertOriginal();
      const fresh=await evaluate("mdDrafts.store.get(mdDrafts.current())");
      assert.notEqual(fresh.id,original.id);
      assert.equal(fresh.md,value);
      assert.equal(fresh.filename,'');
      assert.equal(await evaluate("JSON.parse(sessionStorage.getItem('md2pdf:draft')).id"),fresh.id);
      return fresh.id;
    };

    // Hold initialization after the editor is interactive and let Chrome's
    // real IME remain active across boot, not a synthetic DOM composition event.
    // The seeded draft is restored, not a direct editor-only fixture.
    await evaluate("mdDrafts.store.activate('startup-A');sessionStorage.removeItem('md2pdf:draft')");
    await reload();
    await settled();
    const readDraftState = id => evaluate(`(async()=>({record: await mdDrafts.store.get(${JSON.stringify(id)}),
      summary: (await mdDrafts.store.listMetadata()).find(r=>r.id===${JSON.stringify(id)}),
      mirror: JSON.parse(sessionStorage.getItem('md2pdf:draft'))}))()`);
    const beforeHeld = await readDraftState(original.id);
    await selectForComposition(0,original.md.length);
    await changeComposition('zhong');
    await wait('mdEditor.getValue()==="zhong"');
    await sleep(750);
    const afterHeld = await readDraftState(original.id);
    await reload();
    await settled();
    assert.deepEqual({during:afterHeld, restored:await evaluate('mdEditor.getValue()')},
      {during:beforeHeld,restored:original.md},
      `M7 all-selection preedit changed draft on ${isStatic?'static':'server'}`);

    const m7 = { heldRefresh: await evaluate('mdEditor.getValue()') };
    const measureAfter = (id, md, version) => wait(`(async()=>{const r=await mdDrafts.store.get(${JSON.stringify(id)});
      return r?.md===${JSON.stringify(md)} && r.version===${version};})()`);
    // Use wait with a promise explicitly, rather than testing promise truthiness.
    async function assertDraftWrite(id, md, version) {
      await measureAfter(id, md, version).catch(async error=>{throw new Error(error.message+' '+JSON.stringify(await readDraftState(id)));});
      const actual = await readDraftState(id);
      assert.deepEqual({md:actual.record.md,id:actual.record.id,version:actual.record.version,
        mirror:actual.mirror.md,mirrorVersion:actual.mirror.version,bytes:actual.summary.bytes},
        {md,id,version,mirror:md,mirrorVersion:version,bytes:new TextEncoder().encode(md).length});
    }
    await selectForComposition(2,7);
    await changeComposition('zhong');
    await wait('mdEditor.getValue().includes("zhong")');
    await evaluate(`Object.defineProperty(document,'visibilityState',{value:'hidden',configurable:true});
      document.dispatchEvent(new Event('visibilitychange'));mdDrafts.flush();`);
    assert.deepEqual(await readDraftState(original.id),beforeHeld,'hidden and flush must retain saved A during partial selection');
    await sleep(750);
    await changeComposition('');
    await wait(`mdEditor.getValue()===${JSON.stringify(original.md)}`);
    await evaluate(`delete document.visibilityState;document.dispatchEvent(new Event('visibilitychange'));mdDrafts.flush();`);
    assert.deepEqual(await readDraftState(original.id),beforeHeld,'cancellation must restore the selected text without a save');
    m7.partialHiddenCancel = true;

    await evaluate("mdDrafts.openFile('# Pending','pending.md')");
    const pending = await evaluate('mdDrafts.current()');
    await evaluate(`mdEditor.applyEdit(9,9,' B',11);mdEditor.focus();mdEditor.setSelection(2,9)`);
    await changeComposition('zhong');
    await wait('mdEditor.getValue().includes("zhong")');
    await sleep(750); // queued 350 ms autosave must still write the earlier edit
    await assertDraftWrite(pending,'# Pending B',2);
    await reload();
    await settled();
    assert.equal(await evaluate('mdEditor.getValue()'),'# Pending B');
    // Rendering the previously hidden preview can advance metadata. Settle it
    // before counting the one content revision attributable to confirmation.
    await evaluate('mdDrafts.flush();previewSchedules.length=0');
    await evaluate('mdDrafts.flush()');
    const pendingVersion = (await readDraftState(pending)).record.version;
    await assertDraftWrite(pending,'# Pending B',pendingVersion);
    m7.pendingEditRefresh = true;

    await observe();
    await selectForComposition(0,11);
    await changeComposition('zhong');
    await wait('mdEditor.getValue()==="zhong"');
    await sleep(380);
    assert.equal(await evaluate('writes'),0);
    await chrome.send('Input.insertText',{text:'中'});
    await wait('mdEditor.getValue()==="中"');
    await settled();
    await evaluate('mdDrafts.flush()');
    await assertDraftWrite(pending,'中',pendingVersion+1);
    assert.equal(await evaluate('writes'),1);
    assert.equal(await evaluate('previewSchedules.filter(s=>s.started!==undefined).length'),1);
    m7.confirmation = true;

    // Test the reverse ordering: completion event before the editor's final
    // transaction. Simulate only the ordering; use the app's actual save path.
    await evaluate(`const bridge=document.querySelector('#markdown');mdEditor.setSelection(0,1);
      bridge.dispatchEvent(new CompositionEvent('compositionstart',{bubbles:true}));
      mdEditor.applyEdit(0,1,'zhong',5);
      bridge.dispatchEvent(new CompositionEvent('compositionend',{bubbles:true,data:'中国'}));
      mdEditor.applyEdit(0,5,'中国',2);`);
    await sleep(400);
    await assertDraftWrite(pending,'中国',pendingVersion+2);
    m7.finalInputAfterEnd = true;

    // A new document has no record to poll. Held or cancelled preedit must
    // create neither a blank entry nor overwrite its blank session marker.
    await evaluate('mdDrafts.createBlank()');
    const recordsBeforeBlank = await evaluate('mdDrafts.store.listMetadata()');
    await selectForComposition(0);
    await changeComposition('zhong');
    await wait('mdEditor.getValue()==="zhong"');
    await sleep(750);
    await evaluate('mdDrafts.flush()');
    assert.equal(await evaluate("JSON.parse(sessionStorage.getItem('md2pdf:draft')).md"),'');
    assert.deepEqual(await evaluate('mdDrafts.store.listMetadata()'),recordsBeforeBlank);
    await changeComposition('');
    await wait('mdEditor.getValue()===""');
    await evaluate('mdDrafts.flush()');
    assert.equal(await evaluate('mdDrafts.current()'),null);
    assert.deepEqual(await evaluate('mdDrafts.store.listMetadata()'),recordsBeforeBlank);
    m7.blankCancel = true;

    // Real second tab with its own editor and session mirror (same origin).
    await evaluate("mdDrafts.openFile('# Concurrent','concurrent.md')");
    await settled();
    await evaluate('mdDrafts.flush()');
    const concurrent = await evaluate('mdDrafts.current()');
    const concurrentVersion = (await readDraftState(concurrent)).record.version;
    await evaluate(`window.secondDraftTab=window.open(location.href,'m7-tab');void 0`);
    await wait("window.secondDraftTab?.mdDrafts && window.secondDraftTab.mdEditor.getValue()==='# Concurrent'");
    await selectForComposition(2,12);
    await changeComposition('zhong');
    await wait('mdEditor.getValue().includes("zhong")');
    await evaluate(`secondDraftTab.mdEditor.setValue('# Other tab');secondDraftTab.mdDrafts.flush();`);
    await sleep(420);
    assert.equal(await evaluate('mdEditor.getValue()'),'# zhong');
    assert.equal((await readDraftState(concurrent)).record.md,'# Other tab');
    await changeComposition('');
    await wait('mdEditor.getValue()==="# Other tab"');
    await assertDraftWrite(concurrent,'# Other tab',concurrentVersion+1);
    await evaluate('secondDraftTab.close()');
    m7.crossTabCancel = true;

    // An explicit switch invalidates the old snapshot and the browser's old
    // native composition, so its late end/cancel cannot truncate the new file.
    await selectForComposition(0,11);
    await changeComposition('zhong');
    await wait('mdEditor.getValue()==="zhong"');
    await evaluate("mdDrafts.openFile('# New document','new.md')");
    const switched = await evaluate('mdDrafts.current()');
    await changeComposition('');
    await sleep(400);
    const switchedState=await readDraftState(switched);
    assert.equal(switchedState.record.md,'# New document');
    assert.equal(switchedState.mirror.md,'# New document');
    assert.equal(await evaluate('mdEditor.getValue()'),'# New document');
    assert.equal((await readDraftState(concurrent)).record.md,'# Other tab');
    m7.switchDocument = true;

    const startupIme = {};
    async function startupComposition({cancel = false, hidden = false} = {}) {
      await prepareRace(isStatic ? 'drafts' : 'policy');
      await observe();
      const before = cancel ? '# Keep text after cancelling IME' : '';
      if (before) await evaluate(`mdEditor.setValue(${JSON.stringify(before)})`);
      await evaluate('mdEditor.focus();mdEditor.setSelection(mdEditor.getLength())');
      if (hidden) await evaluate('hidePreview()');
      await changeComposition('zhong');
      await wait("mdEditor.getValue().endsWith('zhong')");
      await release();
      await wait('window.__MD2PDF_APP_READY__');
      if (hidden) await evaluate('revealPreview()'); // Do not start the queued preview here.
      await sleep(750);
      const during=await evaluate(`({scheduled:previewSchedules.map(s=>s.delay),started:previewSchedules.filter(s=>s.started!==undefined).length,requests:previewRequests.length,writes})`);
      assert.deepEqual(during,{scheduled:[],started:0,requests:0,writes:0},
        `startup ${isStatic?'static':'server'} published ongoing composition: ${JSON.stringify(during)}`);
      if (hidden) await evaluate('hidePreview()');
      if (cancel) await changeComposition('');
      else await chrome.send('Input.insertText',{text:'中'});
      const final = before + (cancel ? '' : '中');
      await wait(`mdEditor.getValue()===${JSON.stringify(final)}`);
      if (hidden) {
        await sleep(320);
        assert.equal(await evaluate('writes'),0,'composition committed while preview hidden');
        assert.equal(await evaluate('previewSchedules.length'),0);
        await evaluate('revealPreview()');
      }
      await settled();
      await assertFresh(final);
      const after=await evaluate(`({started:previewSchedules.filter(s=>s.started!==undefined).map(s=>({delay:s.delay,md:s.md})),requests:previewRequests.map(r=>r.md),writes,hasPreedit:frame.srcdoc.includes('zhong')})`);
      assert.deepEqual(after,{started:[{delay:hidden?0:220,md:final}],requests:isStatic?[]:[final],writes:1,hasPreedit:false});
      startupIme[hidden?'hidden':cancel?'cancel':'commit']={during,after};
    }
    await startupComposition();
    await startupComposition({cancel:true});
    await startupComposition({hidden:true});

    // Empty, provisional startup compositions must not defeat recovery of A,
    // whether cancellation arrives before or after the delayed startup gate.
    for (const duringBoot of [false, true]) {
      await prepareRace(isStatic ? 'drafts' : 'policy');
      await selectForComposition(0);
      await changeComposition('zhong');
      await wait('mdEditor.getValue()==="zhong"');
      await sleep(750);
      assert.equal(await evaluate("sessionStorage.getItem('md2pdf:startup-draft')"),null);
      if (!duringBoot) { await release(); await wait('window.mdDrafts'); await evaluate('mdDrafts.flush()'); }
      await changeComposition('');
      if (duringBoot) { await wait('mdEditor.getValue()===""'); await release(); }
      await settled();
      assert.equal(await evaluate('mdDrafts.current()'),original.id);
      await assertOriginal();
    }
    m7.startupCancelBeforeAndAfterRecovery = true;
    await prepareRace(isStatic ? 'drafts' : 'policy');
    await selectForComposition(0);
    await changeComposition('zhong');
    await wait('mdEditor.getValue()==="zhong"');
    await release();
    await wait('window.mdDrafts');
    await evaluate("mdDrafts.openFile('# Startup switch','startup-switch.md')");
    await evaluate("mdEditor.setValue('# Edit after startup switch');mdDrafts.flush()");
    const switchedStartup = await evaluate('mdDrafts.current()');
    assert.equal((await readDraftState(switchedStartup)).record.md,'# Edit after startup switch');
    assert.equal((await readDraftState(switchedStartup)).mirror.md,'# Edit after startup switch');
    await assertOriginal();
    m7.startupSwitch = true;


    // In Node, policy is last; in both modes the real IndexedDB open can be last.
    if (!isStatic) {
      await prepareRace('policy');
      await wait('window.draftsStarted');
      await evaluate("mdEditor.setValue('# First input before policy')");
      await sleep(100);
      await release();
      await settled();
      await assertFresh('# First input before policy');
    }
    await prepareRace('drafts');
    await evaluate("mdEditor.setValue('# First input before draft read')");
    await release();
    await settled();
    const fresh = await assertFresh('# First input before draft read');
    await reload();
    await settled();
    assert.equal(await evaluate('mdDrafts.current()'),fresh);
    await evaluate(`document.querySelector('button[aria-label="打开 Markdown"]').click()`);
    await wait(`document.querySelector('[data-draft-open="startup-A"]') && document.querySelector('[data-draft-open="${fresh}"]')`);
    await evaluate(`document.querySelector('[data-draft-open="startup-A"]').click()`);
    await wait("mdDrafts.current()==='startup-A'");
    assert.equal(await evaluate('mdEditor.getValue()'),original.md);

    await prepareRace('drafts');
    await evaluate("mdEditor.setValue('# Deleted before restore');mdEditor.setValue('')");
    await release();
    await wait('window.mdDrafts');
    await evaluate('mdDrafts.flush()');
    assert.equal(await evaluate('mdEditor.getValue()'),'');
    assert.equal(await evaluate('mdDrafts.current()'),null);
    await assertOriginal();

    // Refresh while the editor is already usable but async initialization is still blocked.
    await prepareRace('drafts');
    await evaluate("mdEditor.setValue('# Survives refresh')");
    assert.equal(await evaluate("JSON.parse(sessionStorage.getItem('md2pdf:startup-draft')).md"),'# Survives refresh');
    await reload();
    await wait('window.releaseDraftRead');
    assert.equal(await evaluate('mdEditor.getValue()'),'# Survives refresh');
    await evaluate("mdEditor.applyEdit(18,18,'!',19)");
    await release();
    await settled();
    await assertFresh('# Survives refresh!');
    await prepareRace('drafts');
    await release();
    await settled();
    assert.equal(await evaluate('mdDrafts.current()'),original.id);
    assert.equal(await evaluate('mdEditor.getValue()'),original.md);

    await observe();
    await evaluate("hidePreview();previewSchedules.length=0;mdEditor.setValue('# Hidden old');mdEditor.setValue('# Hidden latest')");
    await sleep(480);
    assert.equal(await evaluate('previewSchedules.length'),0);
    assert.equal(await evaluate('writes'),0);
    await evaluate("revealPreview()");
    await settled();
    assert.deepEqual(await evaluate('previewSchedules.map(r=>r.md)'),['# Hidden latest']);
    assert.equal(await evaluate('writes'),1);

    // Exercise the real form handlers rather than asserting a source-code
    // spelling of schedulePreview(). Release may only promote pending work.
    await evaluate(`window.rangeProbe=document.querySelector('[data-range-slider="fontSize"]');
      window.optionSchedules=previewSchedules.length;window.optionWrites=writes;
      rangeProbe.dispatchEvent(new PointerEvent('pointerdown',{bubbles:true}));
      for(const value of ['13','14']) {
        rangeProbe.value=value;
        rangeProbe.dispatchEvent(new Event('input',{bubbles:true}));
      }
      rangeProbe.dispatchEvent(new PointerEvent('pointerup',{bubbles:true}));
      rangeProbe.dispatchEvent(new Event('change',{bubbles:true}));`);
    await settled();
    assert.deepEqual(await evaluate('previewSchedules.slice(optionSchedules).map(({delay})=>delay)'),[120,120,0]);
    assert.deepEqual(await evaluate('previewSchedules.slice(optionSchedules).filter(s=>s.started!==undefined).map(({delay})=>delay)'),[0]);
    assert.equal(await evaluate('rangeProbe.form.elements.fontSize.value'),'14');
    assert.equal(await evaluate('writes-optionWrites'),1);
    await evaluate("window.optionSchedules=previewSchedules.length;rangeProbe.dispatchEvent(new Event('change',{bubbles:true}))");
    await sleep(160);
    assert.equal(await evaluate('previewSchedules.length-optionSchedules'),0,'idle slider release must not queue a preview');
    await evaluate(`const theme=rangeProbe.form.elements.theme;
      theme.value=theme.value==='minimal'?'elegant':'minimal';
      theme.dispatchEvent(new Event('input',{bubbles:true}));`);
    await settled();
    assert.deepEqual(await evaluate('previewSchedules.slice(optionSchedules).map(({delay})=>delay)'),[0]);

    // Browser ClipboardEvent / CodeMirror's default paste handler, not a textarea/setValue stand-in.
    const paste = value => evaluate(`(()=>{
      const transfer=new DataTransfer();transfer.setData('text/plain',${JSON.stringify(value)});
      mdEditor.focus();mdEditor.setSelection(0,mdEditor.getLength());
      document.querySelector('.cm-content').dispatchEvent(new ClipboardEvent('paste',{bubbles:true,cancelable:true,clipboardData:transfer}));
    })()`);
    const timed = async (source, delay) => {
      await wait(`previewSchedules.some(s=>s.md===${JSON.stringify(source)} && s.started!==undefined)`);
      const sample=await evaluate(`previewSchedules.findLast(s=>s.md===${JSON.stringify(source)} && s.started!==undefined)`);
      assert.equal(sample.delay,delay);
      await settled();
      return Number((sample.started-sample.scheduled).toFixed(1));
    };
    const timings={};
    for (const [name,source] of [['pasteShort','# Actual clipboard paste'],['pasteLong','# Long clipboard paste\n\n'+'x'.repeat(50005)]]) {
      await paste(source);
      timings[name]=await timed(source,40);
    }
    const longTyped = await evaluate("mdEditor.applyEdit(2,2,'Z',3);mdEditor.getValue()");
    timings.longType = await timed(longTyped,420);
    await paste('# Fast edit superseded');
    const superseding = await evaluate("mdEditor.applyEdit(2,2,'Z',3);mdEditor.getValue()");
    timings.ordinaryType=await timed(superseding,220);
    assert.equal(await evaluate("previewSchedules.some(s=>s.md==='# Fast edit superseded' && s.started!==undefined)"),false);

    await evaluate("mdEditor.focus();mdEditor.setSelection(2);window.beforeCompositionWrites=writes;window.beforeCompositionSchedules=previewSchedules.length");
    for (const text of ['zhong', '中国']) {
      await chrome.send('Input.imeSetComposition',{text,selectionStart:text.length,selectionEnd:text.length});
      await sleep(300);
      assert.equal(await evaluate('writes'),await evaluate('beforeCompositionWrites'));
      assert.equal(await evaluate('previewSchedules.length'),await evaluate('beforeCompositionSchedules'));
    }
    await chrome.send('Input.insertText',{text:'中国'});
    const composed=await evaluate('mdEditor.getValue()');
    assert.match(composed,/中国/);
    timings.composition=await timed(composed,220);
    assert.equal(await evaluate('writes-beforeCompositionWrites'),1);

    const imageSource=await evaluate(`(async()=>{
      const picker=document.querySelector('.md-image-picker');
      const canvas=document.createElement('canvas');canvas.width=canvas.height=2;
      const blob=await new Promise(resolve=>canvas.toBlob(resolve,'image/png'));
      const files=new DataTransfer();files.items.add(new File([blob],'test.png',{type:'image/png'}));
      const updated=new Promise(resolve=>document.addEventListener('md-editor-transaction',resolve,{once:true}));
      window.imageSelectedAt=performance.now();picker.files=files.files;picker.dispatchEvent(new Event('change',{bubbles:true}));
      await updated;
      return mdEditor.getValue();
    })()`);
    assert.match(imageSource,/!\[test .*data:image\/png;base64/);
    timings.imageDispatch=await timed(imageSource,40);
    timings.imageSelectToEditor=await evaluate("Number((previewSchedules.findLast(s=>s.md.includes('data:image/png')).scheduled-imageSelectedAt).toFixed(1))");
    const undone = await evaluate("mdEditor.runCommand('undo');mdEditor.getValue()");
    assert.doesNotMatch(undone,/data:image/);
    timings.undo=await timed(undone,220);
    const scheduled = await evaluate("window.cancelSchedules=previewSchedules.length;document.querySelector('.md-image-picker').dispatchEvent(new Event('cancel'));cancelSchedules");
    await sleep(120);
    assert.equal(await evaluate('previewSchedules.length'),scheduled);

    // Hold image preparation in both runtimes, ignoring abort in the fixture so the late completion is exercised.
    await evaluate(`window.oldImageAssets=mdOneDrive.imageAssets;
      mdOneDrive.imageAssets=()=>new Promise(resolve=>{window.releaseImages=()=>resolve({})});
      window.beforeHiddenWrites=writes;mdEditor.setValue('# Image results arrive late')`);
    await wait('window.releaseImages');
    await evaluate("hidePreview();releaseImages()");
    await sleep(450);
    assert.equal(await evaluate('writes-beforeHiddenWrites'),0);
    assert.equal(await evaluate('!!window.__MD2PDF_PREVIEW_ERROR__ || !!window.__MD2PDF_PREVIEW_READY__'),false);
    await evaluate("mdOneDrive.imageAssets=oldImageAssets;revealPreview()");
    await settled();
    assert.equal(await evaluate('writes-beforeHiddenWrites'),1);

    if (!isStatic) {
      for (const changed of [false,true]) {
        const head='# Render response held '+changed;
        await evaluate(`window.holdResponse=true;window.releaseResponse=null;window.beforeHiddenWrites=writes;mdEditor.setValue(${JSON.stringify(head)})`);
        await wait('window.releaseResponse');
        await evaluate(`hidePreview();holdResponse=false;releaseResponse(${changed});${changed ? "mdEditor.setValue('# Hidden one');mdEditor.setValue('# Hidden two');mdEditor.setValue('# Final hidden edit')" : ''}`);
        await timeout(async()=>{
          assert.equal(await evaluate('writes-beforeHiddenWrites'),0);
          assert.equal(await evaluate('!!window.__MD2PDF_PREVIEW_ERROR__ || !!window.__MD2PDF_PREVIEW_READY__'),false);
        },250);
        await evaluate("revealPreview()");
        await settled();
        assert.equal(await evaluate('writes-beforeHiddenWrites'),1);
        assert.equal(await evaluate('previewRequests.at(-1).md'),changed?'# Final hidden edit':head);
      }
    }
    if (isStatic) {
      await evaluate("sessionStorage.setItem('md2pdf:draft',JSON.stringify({blank:true}));");
      await reload();
      await wait("window.mdDrafts && mdEditor.getValue()===''");
      await observe();
      await evaluate("window.holdAssetBoundary=true;mdEditor.setValue('# Static render awaiting assets')");
      await wait('window.releaseAssetBoundary');
      await evaluate("hidePreview();holdAssetBoundary=false;releaseAssetBoundary()");
      await sleep(250);
      assert.equal(await evaluate('writes'),0);
      assert.equal(await evaluate('!!window.__MD2PDF_PREVIEW_ERROR__ || !!window.__MD2PDF_PREVIEW_READY__'),false);
      await evaluate("revealPreview()");
      await settled();
      assert.equal(await evaluate('writes'),1);
    }

    // The actual writing/preview mode controls, not just display:none, with real Mermaid, math and a local image.
    const composedDoc=['# Figures and math','', '```mermaid','flowchart LR','  A --> B','```','',
      '$$','x^2+y^2=z^2','$$','',imageSource.split('\n').find(line=>line.includes('data:image/png'))].join('\n');
    const writing=".editor-panel [data-panel-fullscreen]";
    const presentation=".preview-panel [data-panel-fullscreen]";
    const click = selector => evaluate(`document.querySelector(${JSON.stringify(selector)}).click()`);
    await click(writing);
    await wait("frame.getBoundingClientRect().width===0");
    await evaluate(`window.beforeHiddenWrites=writes;mdEditor.setValue(${JSON.stringify(composedDoc)})`);
    await sleep(400);
    assert.equal(await evaluate('writes-beforeHiddenWrites'),0);
    await click(writing);
    await settled();
    assert.equal(await evaluate('writes-beforeHiddenWrites'),1);
    for (let i=0;i<2;i++) {
      await click(presentation);
      await wait(`document.querySelector(${JSON.stringify(presentation)}).getAttribute('aria-pressed')==='true'`);
      assert.equal(await evaluate('!!window.__MD2PDF_PREVIEW_ERROR__'),false);
      await click(presentation);
      await wait(`document.querySelector(${JSON.stringify(presentation)}).getAttribute('aria-pressed')==='false'`);
    }
    assert.equal(await evaluate('writes-beforeHiddenWrites'),1);
    console.log(JSON.stringify({runtime:isStatic?'static':'server',status:'PASS: startup draft identity, startup IME, paste/image intents, visibility and late results',startupIme,m7,timingsMs:timings}));
  } finally { await chrome.stop(); }
}

try {
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  for (const isStatic of fixtures) {
    if (isStatic) {
      const {directory}=await buildStatic();
      staticServer=await startStaticServer({directory,port:0});
    }
    await run('http://127.0.0.1:'+(isStatic?staticServer.address().port:app.server.address().port)+'/',isStatic);
  }
} finally {
  if (staticServer) await new Promise(resolve=>staticServer.close(resolve)); await app.close(); await rm(temp,{recursive:true,force:true});
}
