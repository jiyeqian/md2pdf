import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { buildStatic } from '../src/static-build.mjs';
import { startStaticServer } from '../src/static-server.mjs';
import { Chrome, findChrome } from '../src/chrome.mjs';

const app = createApp();
let staticServer;
const temp = await mkdtemp(path.join(os.tmpdir(), 'md2pdf-drafts-'));
const browser = new Chrome(findChrome(), temp);
const evaluate = async expression => {
  if (expression.includes('await ') && !expression.startsWith('(async()=>')) {
    expression = expression.startsWith('await ') || expression.includes(';') ? `(async()=>{${expression}})()` : `(async()=>(${expression}))()`;
  }
  const result = await browser.send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true });
  assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
  return result.result.value;
};
const wait = async expression => {
  for (let n = 0; n < 300; n++) {
    try { if (await evaluate(`Boolean(${expression})`)) return; } catch (error) {
      if (!/navigated|context|Cannot find/.test(error.message)) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 50));
  }
  throw new Error('Timeout: ' + expression);
};
const reload = async () => {
  const previous = await evaluate('performance.timeOrigin');
  await browser.send('Page.reload');
  await wait(`performance.timeOrigin!==${previous} && window.mdDrafts && window.mdEditor`);
};
const openMenu = async () => {
  await evaluate(`document.querySelector('button[aria-label="打开 Markdown"]').click()`);
  await wait(`document.querySelector('#md-drafts-menu:not([hidden]) [data-draft-open]')`);
};
const accept = async text => {
  await wait(`document.querySelector('dialog[open]')`);
  assert.equal(await evaluate(`document.querySelector('dialog[open] p').textContent`), text);
  assert.equal(await evaluate(`!!document.querySelector('dialog[open] .primary') && !!document.querySelector('dialog[open] .template-confirm-cancel')`),true);
  await evaluate(`[...document.querySelectorAll('dialog[open] button')].find(b=>b.textContent==='删除').click()`);
  await wait(`!document.querySelector('dialog[open]')`);
};
async function run(url) {
  await browser.send('Page.navigate', { url });
  await wait('window.mdDrafts && window.mdEditor');
  await evaluate('mdDrafts.flush()');
  assert.equal(await evaluate('mdEditor.getValue()'), '# 旧草稿');
  assert.equal(await evaluate('document.querySelector("#options").elements.fontSize.value'), '12');
  assert.equal(await evaluate('(await mdDrafts.store.list()).length'), 1);
  const firstId = await evaluate('mdDrafts.current()');
  await evaluate(`mdEditor.setValue('# 改名后的标题'); await mdDrafts.flush()`);
  assert.deepEqual(await evaluate('(await mdDrafts.store.list()).map(d=>({id:d.id,title:d.title}))'), [{ id: firstId, title: '改名后的标题' }]);
  // Import creates a distinct document, persists the previous one, and uses filename only as fallback.
  await evaluate(`(()=>{const files=new DataTransfer();files.items.add(new File(['没有标题的正文'],'A.md',{type:'text/markdown'}));const input=document.querySelector('input[type=file]');input.files=files.files;input.dispatchEvent(new Event('change'))})()`);
  await wait(`mdDrafts.current()!==${JSON.stringify(firstId)}`);
  await evaluate('mdDrafts.flush()');
  const secondId = await evaluate('mdDrafts.current()');
  assert.notEqual(secondId, firstId);
  assert.equal(await evaluate('(await mdDrafts.store.get(mdDrafts.current())).title'), 'A');
  await evaluate(`mdEditor.setValue(${JSON.stringify('---\ntitle: B\n---\n# 其他标题')}); await mdDrafts.flush()`);
  assert.equal(await evaluate('mdDrafts.current()'), secondId);
  assert.equal(await evaluate('(await mdDrafts.store.get(mdDrafts.current())).title'), 'B');
  // A fresh browser session has no sessionStorage but shares durable IndexedDB.
  await evaluate('await mdDrafts.flush(); sessionStorage.removeItem("md2pdf:draft")');
  await reload();
  assert.equal(await evaluate('mdDrafts.current()'), secondId);
  assert.match(await evaluate('mdEditor.getValue()'), /title: B/);
  await openMenu();
  const shortMenuWidth=await evaluate(`document.querySelector('#md-drafts-menu').getBoundingClientRect().width`);
  assert.ok(shortMenuWidth>=220&&shortMenuWidth<276);
  assert.ok(await evaluate(`(() => {
    const list=document.querySelector('.md-draft-results');
    return list.scrollHeight === list.clientHeight;
  })()`));
  assert.match(await evaluate(`document.querySelector('.md-draft-row small').textContent`), /(?:B|KiB|MiB) · .+/);
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.md-draft-row:has([aria-current="true"])')).backgroundColor`), 'rgb(225, 234, 245)');
  await evaluate(`document.querySelector('[data-draft-open="${firstId}"]').click()`);
  // The new ID is observable before the async restore closes the old menu.
  // Do not click the menu toggle again until that close has actually finished.
  await wait(`window.mdDrafts.current()===${JSON.stringify(firstId)} && document.querySelector('#md-drafts-menu').hidden`);
  assert.equal(await evaluate('mdEditor.getValue()'), '# 改名后的标题');
  assert.equal(await evaluate('document.querySelector("#options").elements.fontSize.value'), '12');
  // Cancel is a no-op. Current deletion closes the document and does not recreate it on reload.
  await openMenu();
  await evaluate(`document.querySelector('[data-draft-delete="${firstId}"]').click()`);
  await wait(`document.querySelector('dialog[open]')`);
  await evaluate(`document.querySelector('dialog[open] button').click()`);
  assert.equal(await evaluate('mdDrafts.current()'), firstId);
  await evaluate(`document.querySelector('[data-draft-delete="${firstId}"]').click()`);
  await accept('当前正在编辑“改名后的标题”，确认删除？');
  await wait('mdDrafts.current()===null && mdEditor.getValue()===""');
  await evaluate('mdDrafts.flush()');
  assert.equal(await evaluate(`!!(await mdDrafts.store.get(${JSON.stringify(firstId)}))`), false);
  await reload();
  assert.equal(await evaluate('mdEditor.getValue()'), '');
  // One menu contains every draft, with search revealed only on demand.
  await evaluate(`for(let i=0;i<30;i++)await mdDrafts.openFile('# 文档'+i,'doc'+i+'.md'); await mdDrafts.flush()`);
  await openMenu();
  const before = await evaluate('(await mdDrafts.store.list()).length');
  assert.equal(before,31);
  assert.equal(await evaluate('document.querySelectorAll("[data-draft-open]").length'),31);
  assert.equal(await evaluate(`document.querySelector('.md-drafts-search').hidden && document.querySelector('.md-drafts-clear').hidden`),true);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('#md-drafts-menu > button:not([hidden])')].map(node=>node.textContent)`),
    ['从本地打开','从链接打开','从 OneDrive 打开']);
  const ordered = await evaluate('(await mdDrafts.store.list()).map(d=>({id:d.id,title:d.title}))');
  const older = ordered.at(-1), other = ordered.at(-2);
  const showSearch = async () => {
    await evaluate(`document.querySelector('.md-drafts-search-toggle').click()`);
    await wait(`document.querySelector('.md-drafts-search')===document.activeElement`);
  };
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('[data-draft-open]')].map(node=>node.dataset.draftOpen)`),ordered.map(draft=>draft.id));
  const placement = `(() => {
    const menu = document.querySelector('#md-drafts-menu');
    const trigger = document.querySelector('button[aria-label="打开 Markdown"]');
    const list = menu.querySelector('.md-draft-results');
    const center = rect => (rect.left + rect.right) / 2;
    const box = menu.getBoundingClientRect();
    const panel = trigger.closest('.editor-panel').getBoundingClientRect();
    return {
      top: box.top, bottom: box.bottom, anchor: trigger.getBoundingClientRect().bottom,
      topbar: document.querySelector('#app-topbar').getBoundingClientRect().bottom,
      editorFooter: document.querySelector('.editor-footer').getBoundingClientRect().top,
      systemFooter: document.querySelector('.app-bottom').getBoundingClientRect().top,
      panelInsets: [box.left-panel.left, panel.right-box.right],
      viewportBottom: visualViewport.offsetTop + visualViewport.height,
      rows: list.clientHeight / list.firstElementChild.offsetHeight,
      selectionOffset: list.querySelector('.md-draft-select > span').getBoundingClientRect().left
        - menu.querySelector('.md-draft-select-all > span').getBoundingClientRect().left,
      iconOffset: center(menu.querySelector('.md-drafts-search-toggle svg').getBoundingClientRect())
        - center(list.querySelector('.md-draft-delete svg').getBoundingClientRect())
    };
  })()`;
  await browser.send('Emulation.setDeviceMetricsOverride', {width:1280,height:540,deviceScaleFactor:1,mobile:false});
  await wait(`(() => {const p=${placement};return p.viewportBottom===540 && p.bottom<=Math.min(p.editorFooter,p.systemFooter,p.viewportBottom)-7;})()`);
  const desktop = await evaluate(placement);
  assert.ok(Math.abs(desktop.top-desktop.anchor-4)<1 && desktop.bottom<=desktop.viewportBottom-7, JSON.stringify(desktop));
  assert.ok(desktop.bottom<=Math.min(desktop.editorFooter,desktop.systemFooter)-7 && desktop.panelInsets.every(inset=>inset>=3), JSON.stringify(desktop));
  assert.ok(Math.abs(desktop.selectionOffset)<1 && Math.abs(desktop.iconOffset)<1, JSON.stringify(desktop));
  assert.deepEqual(await evaluate(`(() => {
    const list=document.querySelector('.md-draft-results'), style=getComputedStyle(list);
    return [style.scrollbarWidth, style.scrollbarColor];
  })()`),['thin','rgb(145, 164, 187) rgba(0, 0, 0, 0)']);
  await evaluate(`document.querySelector('.editor-footer').style.height='82px'`);
  await wait(`(() => {const p=${placement};return Math.abs(p.editorFooter-${desktop.editorFooter})>1 && p.bottom<=p.editorFooter-7;})()`).catch(async error => { throw new Error(error.message + ' ' + JSON.stringify(await evaluate(placement))); });
  await evaluate(`document.querySelector('.editor-footer').style.removeProperty('height')`);
  await evaluate(`document.querySelector('.md-draft-results').scrollTop=99999`);
  assert.ok(await evaluate(`(() => {
    const list=document.querySelector('.md-draft-results');
    return list.lastElementChild.getBoundingClientRect().bottom <= list.getBoundingClientRect().bottom+1;
  })()`));
  await evaluate(`document.querySelector('.md-draft-results').scrollTop=0`);
  await browser.send('Emulation.setDeviceMetricsOverride', {width:1280,height:240,deviceScaleFactor:1,mobile:false});
  await wait(`(() => {const p=${placement};return p.viewportBottom===240 && p.bottom<=Math.min(p.editorFooter,p.systemFooter,p.viewportBottom)-7;})()`);
  const compact = await evaluate(placement);
  assert.ok(compact.top>=compact.topbar && compact.bottom<=compact.viewportBottom-7 && compact.rows>=1, JSON.stringify(compact));
  assert.ok(compact.bottom<=Math.min(compact.editorFooter,compact.systemFooter)-7, JSON.stringify(compact));
  await browser.send('Emulation.setDeviceMetricsOverride', {width:1280,height:540,deviceScaleFactor:1,mobile:false});
  await wait(`(() => {const p=${placement};return p.viewportBottom===540 && Math.abs(p.top-p.anchor-4)<1 && p.rows>=1;})()`);
  const hoverRow = "document.querySelector('.md-draft-results .md-draft-row')";
  const titleLeft = await evaluate(`${hoverRow}.querySelector('.md-draft-title').getBoundingClientRect().left`);
  const point = await evaluate(`(() => {
    const box=${hoverRow}.getBoundingClientRect();
    return {x:box.left+85,y:box.top+box.height/2};
  })()`);
  assert.equal(await evaluate(`getComputedStyle(${hoverRow}.querySelector('.md-draft-select')).opacity`),'0');
  await browser.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
  await wait(`getComputedStyle(${hoverRow}.querySelector('.md-draft-select')).opacity==='1'`);
  assert.equal(await evaluate(`${hoverRow}.querySelector('.md-draft-title').getBoundingClientRect().left`),titleLeft);
  const hoverCheckbox = `${hoverRow}.querySelector('.md-draft-select')`;
  const hoverMark = `${hoverCheckbox}.firstElementChild`;
  assert.equal(await evaluate(`getComputedStyle(${hoverMark}).color`),'rgba(0, 0, 0, 0)');
  const markPoint = await evaluate(`(() => {
    const box=${hoverMark}.getBoundingClientRect();
    return {x:box.left+box.width/2,y:box.top+box.height/2};
  })()`);
  await browser.send('Input.dispatchMouseEvent',{type:'mouseMoved',...markPoint});
  await wait(`getComputedStyle(${hoverMark}).color==='rgb(97, 115, 134)'`);
  assert.equal(await evaluate(`${hoverCheckbox}.getAttribute('aria-checked')`),'false');
  await evaluate(`${hoverCheckbox}.click()`);
  await wait(`${hoverCheckbox}.getAttribute('aria-checked')==='true'`);
  await browser.send('Input.dispatchMouseEvent',{type:'mouseMoved',...point});
  assert.deepEqual(await evaluate(`(() => {
    const mark=getComputedStyle(${hoverMark});
    return [mark.color, mark.backgroundColor, mark.borderColor];
  })()`),['rgb(255, 255, 255)','rgb(55, 107, 160)','rgb(55, 107, 160)']);
  await browser.send('Input.dispatchMouseEvent',{type:'mouseMoved',...markPoint});
  await evaluate(`${hoverCheckbox}.click()`);
  await wait(`${hoverCheckbox}.getAttribute('aria-checked')==='false'`);
  assert.deepEqual(await evaluate(`(() => {
    const mark=getComputedStyle(${hoverMark});
    return [mark.color, mark.backgroundColor];
  })()`),['rgb(97, 115, 134)','rgba(0, 0, 0, 0)']);
  const draftDelete = `${hoverRow}.querySelector('.md-draft-delete')`;
  assert.equal(await evaluate(`getComputedStyle(${draftDelete}).color`),'rgb(96, 113, 136)');
  const draftDeletePoint = await evaluate(`(() => {
    const box=${draftDelete}.getBoundingClientRect();
    return {x:box.left+box.width/2,y:box.top+box.height/2};
  })()`);
  await browser.send('Input.dispatchMouseEvent',{type:'mouseMoved',...draftDeletePoint});
  await wait(`getComputedStyle(${draftDelete}).color==='rgb(165, 52, 52)'`);
  assert.equal(await evaluate(`getComputedStyle(${draftDelete}).backgroundColor`),'rgba(0, 0, 0, 0)');
  await showSearch();
  const searchGeometry = `(() => {
    const menu=document.querySelector('#md-drafts-menu'), input=menu.querySelector('.md-drafts-search');
    const a=menu.getBoundingClientRect(), b=input.getBoundingClientRect(), style=getComputedStyle(input);
    return {left:b.left-a.left,right:a.right-b.right,outline:style.outlineStyle,shadow:style.boxShadow,border:style.borderColor,
      commands:[...menu.querySelectorAll(':scope > button:not([hidden])')].map(button=>button.textContent)};
  })()`;
  const searchBox = await evaluate(searchGeometry);
  assert.ok(searchBox.left>=16 && searchBox.right>=16 && Math.abs(searchBox.left-searchBox.right)<1);
  assert.equal(searchBox.outline,'none');
  assert.equal(searchBox.shadow,'none');
  assert.equal(searchBox.border,'rgb(217, 224, 233)');
  assert.deepEqual(searchBox.commands,['从本地打开','从链接打开','从 OneDrive 打开']);
  await browser.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await browser.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Escape',code:'Escape',windowsVirtualKeyCode:27});
  await wait(`document.querySelector('.md-drafts-search').hidden && !document.querySelector('#md-drafts-menu').hidden`);
  await showSearch();
  const searchFor = title => evaluate(`(() => {
    const control=document.querySelector('.md-drafts-search');
    control.value=${JSON.stringify(title)};
    control.dispatchEvent(new Event('input',{bubbles:true}));
  })()`);
  await searchFor('不存在的草稿');
  assert.equal(await evaluate(`document.querySelector('.md-draft-results').textContent.trim()`),'没有匹配的草稿');
  await searchFor(older.title);
  await evaluate(`document.querySelector('[data-draft-open="${older.id}"]').click()`);
  await wait(`mdDrafts.current()===${JSON.stringify(older.id)} && document.querySelector('#md-drafts-menu').hidden`);
  await openMenu();
  await showSearch();
  const list = "document.querySelector('.md-draft-results')";
  const geometry = `(() => {
    const menu=document.querySelector('#md-drafts-menu'), list=${list};
    const search=menu.querySelector('.md-drafts-search'), footer=menu.lastElementChild;
    return [list.scrollHeight>list.clientHeight,search.getBoundingClientRect().bottom,footer.getBoundingClientRect().top];
  })()`;
  assert.equal((await evaluate(geometry))[0],true);
  const selectAll = "document.querySelector('.md-draft-select-all')";
  assert.match(await evaluate("document.querySelector('.md-drafts-count').textContent"), /^已保存本地草稿 \d+ 份$/);
  assert.equal(await evaluate(`${selectAll}.getAttribute('aria-checked')`),'false');
  const mouseMoveTo = async selector => {
    const [x, y] = await evaluate(`(()=>{const r=document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect();return [r.left+r.width/2,r.top+r.height/2]})()`);
    await browser.send('Input.dispatchMouseEvent',{type:'mouseMoved',x,y});
  };
  await mouseMoveTo('#md-drafts-menu > button');
  assert.equal(await evaluate(`getComputedStyle(${selectAll}).opacity`),'0');
  assert.equal(await evaluate(`getComputedStyle(${selectAll}).pointerEvents`),'none');
  await mouseMoveTo('.md-drafts-count');
  await wait(`getComputedStyle(${selectAll}).opacity==='1'`);
  await mouseMoveTo('.md-draft-select-all');
  assert.equal(await evaluate(`getComputedStyle(${selectAll}).opacity`),'1');
  await mouseMoveTo('.md-drafts-search-toggle');
  await wait(`getComputedStyle(${selectAll}).opacity==='0'`);
  assert.equal(await evaluate("getComputedStyle(document.querySelector('.md-drafts-search-toggle')).backgroundColor"),'rgba(0, 0, 0, 0)');
  const headingStyle = await evaluate(`(()=>{const count=getComputedStyle(document.querySelector('.md-drafts-count')), title=getComputedStyle(document.querySelector('.md-draft-row:not(:has([aria-current=true])) .md-draft-title'));return [count.fontFamily===title.fontFamily,count.fontSize===title.fontSize,count.fontWeight===title.fontWeight,count.color===title.color]})()`);
  assert.deepEqual(headingStyle,[true,true,true,true]);
  const titleStart = await evaluate("document.querySelector('.md-drafts-count').getBoundingClientRect().left");
  await evaluate(`${selectAll}.click()`);
  assert.equal(await evaluate("document.querySelector('.md-drafts-count').getBoundingClientRect().left"),titleStart);
  await wait(`${selectAll}.getAttribute('aria-checked')==='true'`);
  assert.equal(await evaluate("document.querySelectorAll('[data-draft-select][aria-checked=true]').length"),31);
  assert.equal(await evaluate('mdDrafts.current()'),older.id);
  await evaluate(`${selectAll}.click()`);
  await wait(`${selectAll}.getAttribute('aria-checked')==='false'`);
  assert.equal(await evaluate("document.querySelector('.md-drafts-clear').hidden"),true);
  assert.deepEqual(await evaluate(`(()=>{
    const menu=document.querySelector('#md-drafts-menu'), group=menu.querySelector('.md-drafts-toolbar');
    const left=el=>el.getBoundingClientRect().left;
    const right=el=>el.getBoundingClientRect().right;
    const row=menu.querySelector('.md-draft-row');
    return [Math.abs(left(${selectAll})-left(row.querySelector('[data-draft-select]')))<1,
      Math.abs(left(group.querySelector('.md-drafts-count'))-left(row.querySelector('.md-draft-title')))<1,
      [...menu.querySelectorAll(':scope > button')].every(el => Math.abs(left(el)+parseFloat(getComputedStyle(el).paddingLeft)-left(row.querySelector('.md-draft-title')))<1),
      Math.abs(right(group.querySelector('.md-drafts-search-toggle'))-right(row.querySelector('.md-draft-delete')))<1,
      getComputedStyle(group,'::after').borderBottomWidth,
      getComputedStyle(menu).paddingTop===getComputedStyle(menu).paddingBottom];
  })()`),[true,true,true,true,'1px',true]);
  const firstCheckbox = `document.querySelector('[data-draft-select="${older.id}"]')`;
  await browser.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await browser.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await evaluate(`${firstCheckbox}.focus()`);
  assert.equal(await evaluate(`getComputedStyle(${firstCheckbox}).opacity`),'1','keyboard focus reveals the selection control');
  await browser.send('Input.dispatchKeyEvent',{type:'keyDown',key:' ',code:'Space',windowsVirtualKeyCode:32});
  await browser.send('Input.dispatchKeyEvent',{type:'keyUp',key:' ',code:'Space',windowsVirtualKeyCode:32});
  await wait(`${firstCheckbox}.getAttribute('aria-checked')==='true' && !document.querySelector('.md-drafts-clear').hidden`);
  assert.equal(await evaluate(`${selectAll}.getAttribute('aria-checked')`),'mixed');
  assert.equal(await evaluate(`getComputedStyle(${selectAll}).opacity`),'1');
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.md-drafts-footer')).paddingTop`),'6px');
  const beforeScroll = await evaluate(geometry);
  const selectedPlacement = await evaluate(placement);
  assert.ok(selectedPlacement.bottom<=Math.min(selectedPlacement.editorFooter,selectedPlacement.systemFooter)-7, JSON.stringify(selectedPlacement));
  await evaluate(`${list}.scrollTop=0`);
  assert.deepEqual(await evaluate(geometry),beforeScroll);
  assert.equal(await evaluate(`${firstCheckbox}.getAttribute('aria-checked')`),'true');
  await searchFor(other.title);
  assert.equal(await evaluate("document.querySelector('.md-drafts-count').textContent"),'找到 1 份草稿');
  await evaluate(`${selectAll}.click()`);
  await wait(`${selectAll}.getAttribute('aria-checked')==='true'`);
  assert.equal(await evaluate(`document.querySelector('[data-draft-select="${other.id}"]').getAttribute('aria-checked')`),'true');
  await evaluate(`${selectAll}.click()`);
  await wait(`${selectAll}.getAttribute('aria-checked')==='false'`);
  assert.match(await evaluate("document.querySelector('.md-drafts-clear').textContent"), /删除所选 1 份（含 1 份未显示）/);
  await evaluate(`${selectAll}.click()`);
  await wait(`document.querySelector('.md-drafts-clear').textContent==='删除所选 2 份（含 1 份未显示）'`);
  await evaluate(`document.querySelector('.md-drafts-clear').click()`);
  await wait(`document.querySelector('dialog[open] .template-confirm-cancel')`);
  await evaluate(`document.querySelector('dialog[open] .template-confirm-cancel').click()`);
  assert.equal(await evaluate('(await mdDrafts.store.list()).length'),31);
  assert.equal(await evaluate(`!document.querySelector('#md-drafts-menu').hidden && document.querySelector('.md-drafts-clear').textContent==='删除所选 2 份（含 1 份未显示）'`),true);
  await evaluate(`document.querySelector('.md-drafts-clear').click()`);
  await accept('确认删除所选 2 份本地草稿（包含当前草稿，含 1 份未显示）？');
  await wait(`!mdDrafts.current() && document.querySelector('.md-drafts-clear')?.hidden`).catch(async error => {
    const status = await evaluate(`(async()=>({active:mdDrafts.current(),status:document.querySelector('#draft-save-status').textContent,
      menu:document.querySelector('#md-drafts-menu').hidden, text:document.querySelector('.md-drafts-clear')?.textContent,
      count:(await mdDrafts.store.list()).length}))()`);
    throw new Error(error.message+' '+JSON.stringify(status));
  });
  const remaining = await evaluate('(await mdDrafts.store.list()).map(d=>d.id)');
  assert.deepEqual(remaining,ordered.filter(d=>d.id!==older.id && d.id!==other.id).map(d=>d.id));
  assert.equal(await evaluate('mdEditor.getValue()'),'');
  await evaluate(`document.querySelector('.md-drafts-search-toggle').click()`);
  await wait(`document.querySelector('.md-drafts-search').hidden && document.querySelectorAll('[data-draft-open]').length===29`);
  // Direct second-client writes exercise IDB transaction concurrency, not a mock store.
  assert.deepEqual(await evaluate(`(async()=>{
    const {openDraftStore}=await import('/draft-store.mjs');const other=await openDraftStore();
    const first=await other.save({id:crypto.randomUUID(),version:0,md:'# 并发',opts:{}});
    await mdDrafts.store.save({...first,md:'# 新版本'});
    let conflict=false,deleted=false;
    try{await other.save({...first,md:'# 旧版本'})}catch{conflict=true}
    const current=await other.get(first.id);await other.remove([current]);
    try{await mdDrafts.store.save({...current,md:'# 复活'})}catch{deleted=true}
    other.close();return {conflict,deleted};
  })()`), { conflict: true, deleted: true });
  // Mobile menu stays inside the visual viewport and names remain bounded with a full tooltip.
  await browser.send('Emulation.setTouchEmulationEnabled', { enabled:true, maxTouchPoints:1 });
  await browser.send('Emulation.setDeviceMetricsOverride', { width:390, height:720, deviceScaleFactor:1, mobile:true });
  await browser.send('Input.dispatchMouseEvent',{type:'mouseMoved',x:2,y:2});
  await evaluate(`document.querySelector('#md-drafts-menu').hidden=true;await mdDrafts.openFile('# '+ '超长草稿标题'.repeat(20),'long.md')`);
  await openMenu();
  assert.ok(await evaluate(`document.querySelector('#md-drafts-menu').getBoundingClientRect().width`)>shortMenuWidth);
  const withinViewport = await evaluate(`(()=>{const menu=document.querySelector('#md-drafts-menu'),r=menu.getBoundingClientRect(),v=visualViewport;return r.left>=v.offsetLeft&&r.right<=v.offsetLeft+v.width+1&&r.top>=v.offsetTop&&r.bottom<=v.offsetTop+v.height+1})()`);
  assert.equal(withinViewport,true);
  const longDraft = "document.querySelector('#md-drafts-menu [aria-current=true]')";
  await wait(`${longDraft}?.querySelector('.md-draft-title').scrollWidth > ${longDraft}?.querySelector('.md-draft-title').clientWidth`);
  await browser.send('Input.dispatchKeyEvent',{type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await browser.send('Input.dispatchKeyEvent',{type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
  await evaluate(`${longDraft}.focus()`);
  await wait(`document.querySelector('.md-ui-tip')?.textContent === ${longDraft}?.querySelector('.md-draft-title').textContent`);
  assert.ok(await evaluate(`(()=>{const menu=document.querySelector('#md-drafts-menu'), row=menu.querySelector('.md-draft-row'), title=row.querySelector('.md-draft-title').getBoundingClientRect(), del=row.querySelector('.md-draft-delete'), button=del.getBoundingClientRect(), glyph=del.querySelector('svg').getBoundingClientRect();const local=menu.firstElementChild,textStart=local.getBoundingClientRect().left+parseFloat(getComputedStyle(local).paddingLeft);return menu.getBoundingClientRect().width<=Math.min(400,visualViewport.width-16)+1&&parseFloat(getComputedStyle(menu).fontSize)<=parseFloat(getComputedStyle(document.querySelector('.cm-content')).fontSize)&&Math.abs(title.left-textStart)<1&&Math.abs((glyph.left+glyph.right-button.left-button.right)/2)<1&&Math.abs((glyph.top+glyph.bottom-button.top-button.bottom)/2)<2})()`));
  await evaluate(`document.querySelector('#md-drafts-menu').dispatchEvent(new PointerEvent('pointerleave',{pointerType:'touch'}))`);
  assert.equal(await evaluate(`document.querySelector('#md-drafts-menu').hidden`),false);
  await evaluate(`document.querySelector('#md-drafts-menu').dispatchEvent(new PointerEvent('pointerleave',{pointerType:'mouse'}))`);
  await wait(`document.querySelector('#md-drafts-menu').hidden`);
  await openMenu();
  await evaluate(`document.querySelector('button[aria-label="打开 Markdown"]').click(); await mdDrafts.flush()`);
  assert.deepEqual(await evaluate(`(async()=>{
    const original=mdDrafts.store.save;const before=mdDrafts.current();const text=mdEditor.getValue();
    mdDrafts.store.save=async()=>{throw new Error('模拟存储额度不足')};
    let blocked=false;try{await mdDrafts.openFile('# 不应替换','fail.md')}catch{blocked=true}
    mdDrafts.store.save=original;return {blocked,same:mdDrafts.current()===before&&mdEditor.getValue()===text};
  })()`), {blocked:true,same:true});
  await evaluate(`(async()=>{const record=await mdDrafts.store.get(mdDrafts.current());await mdDrafts.store.remove([record]);const channel=new BroadcastChannel('md2pdf-drafts');channel.postMessage({changed:true});channel.close()})()`);
  await wait('mdDrafts.current()===null && mdEditor.getValue()===""');
  await openMenu();
  assert.equal(await evaluate(`document.querySelector('.md-drafts-search').hidden`),true);
  const touchToggle = "document.querySelector('.md-draft-touch-select')";
  const mobileCheckbox = "document.querySelector('[data-draft-select]')";
  assert.equal(await evaluate(`!!${touchToggle}.getClientRects().length`),true);
  assert.equal(await evaluate(`getComputedStyle(${mobileCheckbox}).visibility`),'hidden');
  assert.equal(await evaluate(`getComputedStyle(${selectAll}).visibility`),'hidden');
  await evaluate(`${touchToggle}.click()`);
  await wait(`getComputedStyle(${mobileCheckbox}).opacity==='1' && getComputedStyle(${selectAll}).visibility==='visible'`);
  await evaluate(`${mobileCheckbox}.click()`);
  await wait(`document.querySelector('.md-drafts-clear').textContent==='删除所选 1 份'`);
  await showSearch();
  const mobileSearch = await evaluate(searchGeometry);
  assert.ok(mobileSearch.left>=16 && mobileSearch.right>=16 && mobileSearch.outline==='none');
  await browser.send('Emulation.setDeviceMetricsOverride', {width:390,height:340,deviceScaleFactor:1,mobile:true});
  await wait(`(() => {const p=${placement};return p.viewportBottom===340 && p.bottom<=p.viewportBottom-7;})()`);
  const keyboard = await evaluate(placement);
  assert.ok(keyboard.top>=keyboard.topbar && keyboard.rows>=1, JSON.stringify(keyboard));
  assert.ok(await evaluate(`document.activeElement===document.querySelector('.md-drafts-search')`));
  assert.equal(await evaluate(`(() => {
    const menu=document.querySelector('#md-drafts-menu'),r=menu.getBoundingClientRect(),v=visualViewport;
    return r.right<=v.offsetLeft+v.width+1&&r.bottom<=v.offsetTop+v.height+1;
  })()`),true);
  // Start with a save conflict before any deletion broadcast. A rejected write
  // must leave the latest confirmed text and retry identity in this tab.
  const failed = await evaluate(`(async()=>{
    await mdDrafts.replace({md:'# Recovery source',filename:'recovery.md',templateId:'paper',opts:{fontSize:'12'}});
    await mdDrafts.flush();
    const {openDraftStore}=await import('/draft-store.mjs');
    const other=await openDraftStore();
    const old=await mdDrafts.store.get(mdDrafts.current());
    const keep=await other.save({id:crypto.randomUUID(),version:0,md:'# Other stays active',opts:{}});
    const save=mdDrafts.store.save;
    mdDrafts.store.save=(record,options)=>record.version===0
      ? Promise.reject(new DOMException('Simulated quota','QuotaExceededError')) : save(record,options);
    window.restoreRecoveryWrites=()=>{
      const ready=new Promise(resolve=>{window.releaseRecoveryWrite=resolve});
      mdDrafts.store.save=async(record,options)=>{
        if (record.id===JSON.parse(sessionStorage.getItem('md2pdf:draft'))?.recoveryId && record.version===0) {
          window.recoveryWriteWaiting=true;
          await ready;
          mdDrafts.store.save=save;
        }
        return save(record,options);
      };
    };
    await other.remove([old]);other.close();
    mdEditor.setValue('# Recovery edited');
    let rejected=false;try{await mdDrafts.flush()}catch{rejected=true}
    const mirror=JSON.parse(sessionStorage.getItem('md2pdf:draft'));
    return {old,keep,rejected,mirror,editor:mdEditor.getValue(),status:document.querySelector('#draft-save-status').textContent};
  })()`);
  assert.equal(failed.rejected,true);
  assert.equal(failed.editor,'# Recovery edited');
  assert.equal(failed.mirror.md,failed.editor);
  assert.equal(failed.mirror.recoverySource,failed.old.id);
  assert.equal(failed.mirror.id,undefined);
  assert.equal(failed.mirror.fresh,true);
  assert.equal(failed.mirror.dirty,true);
  assert.ok(failed.mirror.recoveryId && failed.mirror.recoveryId!==failed.old.id);
  assert.match(failed.status,/未保存.*下载 Markdown/);
  // The retry must stay pending until the actual recovery write is released.
  // Run that evaluation concurrently so another CDP command can open the gate.
  let retryFinished=false, retryError;
  const retry = evaluate(`(async()=>{restoreRecoveryWrites();await mdDrafts.flush()})()`)
    .then(()=>{retryFinished=true}, error=>{retryFinished=true;retryError=error});
  try {
    await wait('window.recoveryWriteWaiting');
    assert.equal(await evaluate('mdDrafts.current()'),failed.old.id);
    assert.equal(await evaluate("JSON.parse(sessionStorage.getItem('md2pdf:draft')).dirty"),true);
    assert.equal(retryFinished,false,'retry evaluation returned before the gated recovery write completed');
  } finally {
    await evaluate('window.releaseRecoveryWrite?.()');
    await retry;
  }
  if (retryError) throw retryError;

  // Listen on the exact receiver owned by the app, after its handler has been
  // installed. Each handler enqueues reconcile synchronously. Once both events
  // arrive, a flush queued behind them drains the same serial queue.
  assert.equal(await evaluate(`(async()=>{
    const receiver=window.draftNotificationReceiver;
    const sender=new BroadcastChannel('md2pdf-drafts');
    const duplicate={changed:true,testToken:crypto.randomUUID()};
    let received=0;
    try {
      await new Promise(resolve=>{
        const observe=event=>{
          if (event.data?.testToken!==duplicate.testToken) return;
          if (++received!==2) return;
          receiver.removeEventListener('message',observe);
          resolve();
        };
        receiver.addEventListener('message',observe);
        sender.postMessage(duplicate);
        sender.postMessage(duplicate);
      });
      document.dispatchEvent(new Event('visibilitychange'));
      await mdDrafts.flush();
      return received;
    } finally { sender.close(); }
  })()`),2);
  const inspectRecovery = () => evaluate(`(async()=>({active:await mdDrafts.store.active(),
    current:mdDrafts.current(),text:mdEditor.getValue(),mirror:JSON.parse(sessionStorage.getItem('md2pdf:draft')),
    record:await mdDrafts.store.get(mdDrafts.current()),old:await mdDrafts.store.get(${JSON.stringify(failed.old.id)}),
    matches:(await mdDrafts.store.listMetadata()).filter(x=>x.title==='Recovery edited')}))()`);
  for (let reloads=0;reloads<3;reloads++) {
    if (reloads) { await reload(); await evaluate('mdDrafts.flush()'); }
    const restored=await inspectRecovery();
    assert.equal(restored.active,failed.keep.id);
    assert.equal(restored.current,failed.mirror.recoveryId);
    assert.equal(restored.text,failed.editor);
    assert.equal(restored.old,undefined);
    assert.equal(restored.mirror.dirty,false);
    assert.equal(restored.mirror.id,restored.current);
    assert.equal(restored.record.filename,failed.old.filename);
    assert.equal(restored.record.templateId,failed.old.templateId);
    assert.deepEqual(restored.record.opts,failed.old.opts);
    assert.deepEqual(restored.matches.map(x=>x.id),[restored.current]);
  }
  console.log('M8: failed write, retry, repeated notifications and two reloads passed:',url);
  console.log('Local drafts: migration, search, selection, scoped deletion, concurrency and mobile menu passed:',url);
}

try {
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const build=await buildStatic();
  staticServer=await startStaticServer({directory:build.directory,port:0});
  await browser.start();
  // Seed the legacy draft on each origin and capture the app's draft channel,
  // without replacing its handler or substituting for browser delivery.
  await browser.send('Page.addScriptToEvaluateOnNewDocument', {source:`(()=>{
    if(!sessionStorage.getItem('test-seeded')){
      sessionStorage.setItem('test-seeded','1');
      sessionStorage.setItem('md2pdf:draft',JSON.stringify({md:'# 旧草稿',opts:{fontSize:'12'},savedAt:1}));
    }
    const NativeChannel=window.BroadcastChannel;
    window.BroadcastChannel=class extends NativeChannel {
      constructor(name) {
        super(name);
        if (name==='md2pdf-drafts') {
          window.draftNotificationReceiver=this;
          window.BroadcastChannel=NativeChannel;
        }
      }
    };
  })()`});
  for (const port of [app.server.address().port,staticServer.address().port]) {
    await browser.send('Emulation.clearDeviceMetricsOverride');
    await browser.send('Emulation.setTouchEmulationEnabled',{enabled:false});
    await run(`http://127.0.0.1:${port}/`);
  }
} finally {
  await browser.stop();
  await app.close();
  if (staticServer) await new Promise(resolve=>staticServer.close(resolve));
  await rm(temp, { recursive: true, force: true });
}
