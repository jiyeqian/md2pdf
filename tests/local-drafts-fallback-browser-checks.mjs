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
const modes = ['blank', 'blank-edited', 'file', 'same-A', 'dirty-blank', 'dirty-file',
  'dirty-template', 'startup-handoff', 'dirty-handoff', 'write-denied', 'ime-switch', 'ime-menu', 'long-mirror-quota'];
const input = (text, name) => `(() => {
  const dt = new DataTransfer(); dt.items.add(new File([${JSON.stringify(text)}], ${JSON.stringify(name)}, {type:'text/markdown'}));
  const el = document.querySelector('input[type=file]'); el.files=dt.files; el.dispatchEvent(new Event('change'));
})()`;
const inject = function () {
  if (window.top !== window || !/^https?:$/.test(location.protocol)) return;
  if (!sessionStorage.getItem('m9-seed')) {
    sessionStorage.setItem('m9-seed', '1');
    sessionStorage.setItem('md2pdf:draft', JSON.stringify({blank:true, md:''}));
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
  async function evaluate(expression) {
    const r = await chrome.send('Runtime.evaluate', {expression:'(async()=>('+expression+'))()', returnByValue:true, awaitPromise:true});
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
    await chrome.send('Page.addScriptToEvaluateOnNewDocument',{source:'('+inject.toString()+')()'});
    await chrome.send('Page.navigate',{url}); await wait('window.__MD2PDF_APP_READY__ && window.mdDrafts');
    await evaluate(input(A,'A.md')); await wait('mdEditor.getValue()==='+JSON.stringify(A)+' && mdDrafts.current()');
    const original=await view(), a=original.rows.find(d=>d.id===original.current);
    assert.deepEqual([original.rows.length,a.md,a.filename],[1,A,'A.md']);
    const oldSummary=original.summaries.find(d=>d.id===a.id);
    let other;
    if (mode==='long-mirror-quota') {
      other=await evaluate("mdDrafts.store.save({id:'fixture-other',version:0,md:'# Other',filename:'Other.md',opts:{}})");
    }
    const dirty=mode.startsWith('dirty-') || mode==='startup-handoff';
    const handoff = () => evaluate(`sessionStorage.setItem('md2pdf:handoff',JSON.stringify({id:'paper', type:'paper', title:'Synthetic',md:${JSON.stringify(B)},replaceConfirmed:true}))`);
    if (mode==='startup-handoff') await handoff();
    await evaluate("sessionStorage.setItem('m9-abort','yes')"); await reload();
    assert.equal(await evaluate('!!window.m9Aborted && !window.mdDrafts'),true,'did not enter fallback');
    if (mode!=='startup-handoff') assert.equal(await evaluate('mdEditor.getValue()'),A);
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
