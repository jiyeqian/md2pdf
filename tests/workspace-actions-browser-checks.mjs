import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { Chrome, findChrome } from '../src/chrome.mjs';

const app = createApp();
const temp = await mkdtemp(path.join(os.tmpdir(), 'md2pdf-actions-'));
const browser = new Chrome(findChrome(), temp);
const evaluate = async expression => {
  const result = await browser.send('Runtime.evaluate', { expression, returnByValue:true, awaitPromise:true });
  assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
  return result.result.value;
};
const wait = async expression => {
  for (let n=0;n<200;n++) {
    if (await evaluate(`Boolean(${expression})`)) return;
    await new Promise(resolve => setTimeout(resolve,50));
  }
  throw new Error('Timeout: '+expression);
};
const clickCreate = async () => {
  await evaluate(`document.querySelector('#create-markdown').click()`);
  await wait(`document.querySelector('#md-create-menu:not([hidden]) [data-template-id]')`);
};
const geometry = () => evaluate(`(()=>{
  const menu=document.querySelector('.md-quick-actions'),r=menu.getBoundingClientRect(),c=mdEditor.coordsAtPos(mdEditor.getSelection().from),v=visualViewport;
  return {visible:!menu.hidden&&getComputedStyle(menu).visibility==='visible',x:r.left,y:r.top,width:r.width,height:r.height,
    caretTop:c.top,caretBottom:c.bottom,left:v.offsetLeft,top:v.offsetTop,right:v.offsetLeft+v.width,bottom:v.offsetTop+v.height};
})()`);
const assertAnchored = g => {
  assert.ok(g.visible, JSON.stringify(g));
  assert.ok(g.x>=g.left && g.x+g.width<=g.right+1,JSON.stringify(g));
  assert.ok(g.y>=g.top && g.y+g.height<=g.bottom+1,JSON.stringify(g));
  assert.ok(Math.min(Math.abs(g.y+g.height-g.caretTop),Math.abs(g.y-g.caretBottom))<=9,JSON.stringify(g));
};
try {
  await new Promise(resolve=>app.server.listen(0,'127.0.0.1',resolve));
  await browser.start();
  await browser.send('Page.navigate',{url:`http://127.0.0.1:${app.server.address().port}`});
  await wait('window.mdDrafts && window.mdEditor');
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.md-wt-group--academic > .md-wt-basic > button')].map(button=>button.getAttribute('aria-label'))`), ['插入参考文献','插入引用']);
  await evaluate(`mdEditor.setValue('hello world');mdEditor.setSelection(0,5);mdEditor.focus()`);
  await wait(`document.querySelector('.md-quick-actions')?.style.visibility==='visible'`);
  assert.equal(await evaluate(`document.querySelectorAll('.md-quick-actions .is-active').length`),0,'selection actions have no default active item');
  await evaluate(`mdEditor.setSelection(0,0);document.querySelector('#md-wt-basic-format').click()`);
  assert.equal(await evaluate(`document.activeElement===document.querySelector('#md-wt-basic-menu')`),true,'basic menu starts without focusing an item');
  await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}))`);
  assert.equal(await evaluate(`document.activeElement?.getAttribute('aria-label')`),'一级标题','keyboard navigation enters the first item');
  await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true,cancelable:true}))`);

  await evaluate(`document.querySelector('button[aria-label="插入参考文献"]').click()`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.md-wt-group--academic .md-wt-basic-menu:not([hidden]) button')].map(button=>button.getAttribute('aria-label'))`), ['参考文献','BibTeX参考文献','DOI参考文献']);
  assert.equal(await evaluate(`document.activeElement===document.querySelector('.md-wt-group--academic .md-wt-basic-menu:not([hidden])')`),true,'academic menu starts without focusing an item');
  await evaluate(`document.activeElement.dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true,cancelable:true}))`);
  assert.equal(await evaluate(`document.activeElement?.getAttribute('aria-label')`),'DOI参考文献','backward navigation enters the last item');
  await evaluate(`document.querySelector('.md-wt-group--academic .md-wt-basic-menu:not([hidden])').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
  await evaluate(`document.querySelector('button[aria-label="插入引用"]').click()`);
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.md-wt-group--academic .md-wt-basic-menu:not([hidden]) button')].map(button=>button.getAttribute('aria-label'))`), ['图表引用','公式引用','文献引用']);
  await evaluate(`document.querySelector('.md-wt-group--academic .md-wt-basic-menu:not([hidden])').dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true}))`);
  const origin=await evaluate('performance.timeOrigin');
  await evaluate(`mdEditor.setValue('# 保留此文档'); mdDrafts.schedule()`);
  assert.equal(await evaluate(`(()=>{const e=new Event('beforeunload',{cancelable:true});dispatchEvent(e);return e.defaultPrevented})()`),true,'unsaved edits retain leaving protection');
  const original=await evaluate(`mdDrafts.flush().then(()=>mdDrafts.current())`);
  await evaluate(`mdDrafts.schedule()`);
  assert.equal(await evaluate(`(()=>{const e=new Event('beforeunload',{cancelable:true});dispatchEvent(e);return e.defaultPrevented})()`),false,'unchanged draft must not mark pending');
  await clickCreate();
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('#md-create-menu > :is(button,a)')].map(n=>n.textContent)`),['创建空文件','通用文档','学术论文','国家标准','更多模板']);
  assert.ok(await evaluate(`(()=>{
    const line=document.querySelector('#md-create-menu > hr');
    const box=line.getBoundingClientRect();
    return box.height>0 && box.width>0 && line.previousElementSibling.textContent==='创建空文件' && !!line.nextElementSibling.dataset.templateId;
  })()`), 'a visible separator divides the blank document from the templates');
  assert.equal(await evaluate(`document.activeElement===document.querySelector('#md-create-menu')`),true,'create menu starts without focusing an item');
  assert.ok(await evaluate(`(()=>{const menu=document.querySelector('#md-create-menu'),a=menu.querySelector('a'),b=menu.querySelector('button'),r=menu.getBoundingClientRect(),range=document.createRange();range.selectNodeContents(a);const text=range.getBoundingClientRect(),item=a.getBoundingClientRect();return r.width<210&&Math.abs((text.left-item.left)-12)<1&&getComputedStyle(a).fontSize===getComputedStyle(b).fontSize&&getComputedStyle(a).color===getComputedStyle(b).color})()`));
  assert.deepEqual(await evaluate(`(()=>{const create=document.querySelector('#md-create-menu'), item=create.querySelector('button'), link=create.querySelector('a'), template=create.querySelector('[data-template-id]'), preview=document.querySelector('.preview-toolbar .option-popover'), choice=preview.querySelector('.option-choice');return {createOuter:getComputedStyle(create).paddingLeft,previewOuter:getComputedStyle(preview).paddingLeft,itemLeft:getComputedStyle(item).paddingLeft,itemRight:getComputedStyle(item).paddingRight,linkLeft:getComputedStyle(link).paddingLeft,linkRight:getComputedStyle(link).paddingRight,previewRight:getComputedStyle(choice).paddingRight,templateLeft:getComputedStyle(template).paddingLeft}})()`), {createOuter:'5px',previewOuter:'5px',itemLeft:'12px',itemRight:'12px',linkLeft:'12px',linkRight:'12px',previewRight:'12px',templateLeft:'12px'});
  assert.ok(await evaluate(`(()=>{const item=document.querySelector('#md-create-menu > button'),choice=document.querySelector('.preview-toolbar .option-choice');return getComputedStyle(item).paddingLeft===getComputedStyle(choice).paddingLeft})()`), 'visible text starts at the same inset as preview menu text');
  const labelLefts = await evaluate(`[...document.querySelectorAll('#md-create-menu > button, #md-create-menu > a')].map(item=>{const label=document.createRange();label.selectNodeContents(item);return label.getBoundingClientRect().left})`);
  assert.ok(labelLefts.every(left=>Math.abs(left-labelLefts[0])<1), 'all create menu labels share the same left edge');
  await evaluate(`document.querySelector('#browse-examples').click()`);
  await wait(`document.querySelector('[data-view="templates"]').hidden===false`);
  assert.equal(await evaluate('performance.timeOrigin'),origin,'template navigation stays in the same page');
  assert.equal(await evaluate(`mdDrafts.current()`),original);
  await wait(`document.querySelector('[data-create-template]')`);
  assert.equal(await evaluate(`document.querySelector('[data-create-template]').getAttribute('aria-label')`),'从该模板创建');
  await evaluate(`document.querySelector('#editor-link-top').click()`);
  await wait(`document.querySelector('[data-view="editor"]').hidden===false`);
  await clickCreate();
  await evaluate(`document.querySelector('button[aria-label="创建空文件"]').click()`);
  await wait(`mdEditor.getValue()==='' && mdDrafts.current()===null`);
  assert.equal(await evaluate(`mdDrafts.store.get(${JSON.stringify(original)}).then(d=>d.md)`),'# 保留此文档');
  await clickCreate();
  await evaluate(`document.querySelector('[data-template-id="paper"]').click()`);
  await wait(`JSON.parse(sessionStorage.getItem('md2pdf:draft') || '{}').templateId==='paper' && mdEditor.getValue().trim()!==''`);
  assert.equal(await evaluate(`document.querySelector('[data-view="editor"]').hidden`),false);
  assert.equal(await evaluate('performance.timeOrigin'),origin);
  assert.equal(await evaluate(`mdDrafts.store.get(${JSON.stringify(original)}).then(d=>d.md)`),'# 保留此文档');
  // Footer layout preserves the gutter switch and aligns count/status on one row.
  assert.ok(await evaluate(`(()=>{const footer=document.querySelector('.editor-footer'),count=document.querySelector('#count'),status=document.querySelector('#draft-save-status');return footer.contains(count)&&footer.contains(status)&&!footer.querySelector('math')&&count.getBoundingClientRect().left<footer.getBoundingClientRect().left+90&&count.getBoundingClientRect().left<status.getBoundingClientRect().left&&Math.abs((count.getBoundingClientRect().top+count.getBoundingClientRect().bottom-status.getBoundingClientRect().top-status.getBoundingClientRect().bottom)/2)<2})()`));
  assert.deepEqual(await evaluate(`[...document.querySelectorAll('.md-wt-zoom input')].map(n=>[n.min,n.max])`),[['20','200'],['20','200']]);
  await evaluate(`(()=>{const slider=document.querySelector('.md-wt-zoom input');slider.value='200';slider.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  assert.equal(await evaluate(`getComputedStyle(document.querySelector('.cm-content')).fontSize`),'26px');
  await evaluate(`(()=>{const slider=document.querySelector('.md-wt-zoom input');slider.value='100';slider.dispatchEvent(new Event('input',{bubbles:true}))})()`);
  // Cursor popup follows actual page/editor scrolls, resizing and visual viewport panning.
  await browser.send('Emulation.setDeviceMetricsOverride',{width:390,height:844,deviceScaleFactor:1,mobile:true});
  await evaluate(`mdEditor.setValue(${JSON.stringify('/b\n\n'+Array.from({length:80},(_,i)=>'正文 '+i).join('\n'))});mdEditor.setSelection(2);mdEditor.focus()`);
  await wait(`document.querySelector('.md-quick-actions')?.style.visibility==='visible'`);
  assert.equal(await evaluate(`document.querySelectorAll('.md-quick-actions .is-active').length`),0,'slash actions have no default active item');
  await evaluate(`document.querySelector('.cm-content').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowRight',bubbles:true,cancelable:true}))`);
  assert.equal(await evaluate(`document.querySelector('.md-quick-actions .is-active')?.dataset.action`),'footnote','first arrow selects first action');
  await evaluate(`document.querySelector('.cm-content').dispatchEvent(new KeyboardEvent('keydown',{key:'ArrowLeft',bubbles:true,cancelable:true}))`);
  assert.equal(await evaluate(`document.querySelector('.md-quick-actions .is-active')?.dataset.action`),'doi','backward arrow wraps to last action');
  assertAnchored(await geometry());
  await evaluate(`scrollTo(0,70)`);
  await evaluate(`new Promise(r=>setTimeout(r,160))`);
  assertAnchored(await geometry());
  await browser.send('Emulation.setDeviceMetricsOverride',{width:390,height:520,deviceScaleFactor:1,mobile:true});
  await evaluate(`new Promise(r=>setTimeout(r,160))`);
  assertAnchored(await geometry());
  await evaluate(`document.querySelector('.cm-scroller').scrollTop=600`);
  await wait(`document.querySelector('.md-quick-actions').style.visibility==='hidden'`);
  await evaluate(`document.querySelector('.cm-scroller').scrollTop=0`);
  await wait(`document.querySelector('.md-quick-actions').style.visibility==='visible'`);
  assertAnchored(await geometry());
  // Simulated visual viewport offsets exercise the same layout-coordinate boundary calculation.
  await browser.send('Emulation.setPageScaleFactor',{pageScaleFactor:1.5});
  await evaluate(`new Promise(r=>setTimeout(r,160))`);
  const scaled=await geometry();
  if(scaled.caretTop>=scaled.top && scaled.caretBottom<=scaled.bottom) assertAnchored(scaled);
  await browser.send('Emulation.setPageScaleFactor',{pageScaleFactor:1});
  await browser.send('Emulation.setDeviceMetricsOverride',{width:1200,height:800,deviceScaleFactor:1,mobile:false});
  await evaluate(`scrollTo(0,0);mdEditor.setSelection(2)`);
  await wait(`document.querySelector('.md-quick-actions').style.visibility==='visible'`);
  assertAnchored(await geometry());
  await evaluate(`document.querySelector('.md-quick-actions [data-action="footnote"]').click()`);
  assert.equal(await evaluate(`mdEditor.getValue().startsWith('/b')`),false,'popup action still consumes its trigger');
  console.log('Workspace actions: leave protection, template/blank creation, draft preservation, footer, zoom, and caret popup scroll/viewport positioning passed');
} finally {
  await browser.stop();
  await app.close();
  await rm(temp,{recursive:true,force:true});
}
