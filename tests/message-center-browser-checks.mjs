import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Chrome, findChrome } from '../src/chrome.mjs';
import { createApp } from '../src/server.mjs';
import { buildStatic } from '../src/static-build.mjs';
import { startStaticServer } from '../src/static-server.mjs';

const temp = await mkdtemp(path.join(os.tmpdir(), 'md2pdf-messages-'));
const app = createApp({ publicHost:'', lanHost:'' });
let staticServer;
const condition = async (evaluate, expression) => {
  for (let attempt = 0; attempt < 240; attempt++) {
    try {
      if (await evaluate(`(async () => Boolean(await (${expression})))()`)) return;
    } catch (error) {
      if (!/Inspected target navigated or closed|Execution context was destroyed|Cannot find context/.test(error.message)) throw error;
    }
    await new Promise(resolve => setTimeout(resolve, 100));
  }
  assert.fail(expression);
};

try {
  const { directory } = await buildStatic();
  staticServer = await startStaticServer({ directory, port:0 });
  await new Promise((resolve, reject) => {
    app.server.once('error', reject);
    app.server.listen(0, '127.0.0.1', resolve);
  });
  for (const [name, port] of [['node', app.server.address().port], ['static', staticServer.address().port]]) {
    const browser = new Chrome(findChrome(), temp);
    try {
      await browser.start();
      const evaluate = async expression => {
        const result = await browser.send('Runtime.evaluate', { expression, returnByValue:true, awaitPromise:true })
          .catch(error => { throw new Error(error.message + ': ' + expression.slice(0, 160), {cause:error}); });
        assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails));
        return result.result.value;
      };
      const wait = expression => condition(evaluate, expression);
      const url = 'http://127.0.0.1:' + port;
      await browser.send('Emulation.setDeviceMetricsOverride', { width:1440, height:960, deviceScaleFactor:1, mobile:false });
      await browser.send('Emulation.setTimezoneOverride', {timezoneId:'America/Los_Angeles'});
      await browser.send('Page.navigate', { url });
      await wait('window.mdMessages && window.mdStatus && window.mdEditor && window.mdDrafts && window.__MD2PDF_PREVIEW_READY__');
      await evaluate('mdMessages.ready');
      assert.deepEqual(await evaluate(`['正在生成预览...', '检查更新失败', '已连接到 OneDrive。', '加载云文件列表….', ''].map(mdMessages.formatText)`),
        ['生成预览…', '检查更新失败。', '已连接到 OneDrive。', '加载云文件列表…', '']);
      await evaluate(`mdEditor.setValue('# 消息中心测试');`);
      await wait(`window.__MD2PDF_PREVIEW_READY__ && document.querySelector('#preview').srcdoc.includes('消息中心测试')`);

      const trigger = 'document.querySelector(".md-messages-trigger")';
      const panel = 'document.querySelector("#md-messages-panel")';
      const shellGeometry = `(() => {
        const box = selector => document.querySelector(selector).getBoundingClientRect();
        const nav = box('.topbar-actions'), footer = box('.app-bottom');
        const content = box('.app-page-scroll:not([hidden]) .app-page-frame > :first-child');
        return [nav.left, nav.top, nav.right, footer.top, footer.bottom, content.left, content.right, content.top];
      })()`;
      const gutter = (left, right) => evaluate(`(() => {
        const a=document.querySelector(${JSON.stringify(left)}).getBoundingClientRect();
        const b=document.querySelector(${JSON.stringify(right)}).getBoundingClientRect();
        return [a.right,b.left];
      })()`);
      for (const width of [1440, 390]) {
        await browser.send('Emulation.setDeviceMetricsOverride', {width,height:800,deviceScaleFactor:1,mobile:false});
        await wait(`innerWidth===${width} && document.querySelector('.workspace').offsetWidth>0`);
        const statusGeometry = await evaluate(`['.editor-footer','.preview-footer','.app-bottom'].map(selector=>{
          const node=document.querySelector(selector),style=getComputedStyle(node);
          return [node.getBoundingClientRect().height,style.paddingTop,style.paddingBottom,style.borderTopWidth];
        })`);
        assert.deepEqual(statusGeometry, [32,32,width>700?32:53].map(height=>[height,'3px','3px','1px']));
        if (width > 900) {
          const sync = "document.querySelector('#md-wt-sync')";
          const syncPoint=await evaluate(`(() => {
            const box=${sync}.getBoundingClientRect();
            return {x:box.left+box.width/2,y:box.top+box.height/2};
          })()`);
          await browser.send('Input.dispatchMouseEvent',{type:'mouseMoved',...syncPoint});
          await wait(`${sync}.matches(':hover')`);
          assert.equal(await evaluate(`getComputedStyle(${sync}).backgroundColor`),'rgba(0, 0, 0, 0)');
        }
        const original = await evaluate(shellGeometry);
        const editorGutter = width > 900 ? await gutter('.editor-panel','.preview-panel') : null;
        for (const view of ['templates','messages','editor']) {
          await evaluate(`document.querySelector('.topbar-actions [data-view-link="${view}"]').click()`);
          await wait(`document.querySelector('.topbar-actions [data-view-link="${view}"]').getAttribute('aria-current')==='page'`);
          const current = await evaluate(shellGeometry);
          assert.ok(current.every((value,index)=>Math.abs(value-original[index])<=1), JSON.stringify({width,view,original,current}));
          if (view === 'templates' && editorGutter) {
            await wait(`document.querySelectorAll('.example-card').length>1`);
            const templateGutter = await gutter('.example-card:nth-child(1)','.example-card:nth-child(2)');
            assert.ok(templateGutter.every((value,index)=>Math.abs(value-editorGutter[index])<=1), JSON.stringify({editorGutter,templateGutter}));
          }
        }
      }
      await browser.send('Emulation.setDeviceMetricsOverride', {width:1440,height:960,deviceScaleFactor:1,mobile:false});
      await wait('innerWidth===1440');
      const workspaceFrame = () => evaluate(`new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(()=>{
        const box=document.querySelector('.workspace').getBoundingClientRect();resolve([box.left,box.top,box.right,box.bottom]);
      })))`);
      for (const focus of [false,true]) {
        if (focus) await evaluate(`document.querySelector('.editor-panel .md-focus-toggle').click()`);
        const split = await workspaceFrame();
        for (const panelName of ['editor','preview']) {
          const button = `document.querySelector('.${panelName}-panel [data-panel-fullscreen]')`;
          await evaluate(`${button}.click()`);
          await wait(`${button}.getAttribute('aria-pressed')==='true'`);
          const full = await workspaceFrame();
          assert.ok(full.every((value,index)=>Math.abs(value-split[index])<=1), JSON.stringify({focus,panelName,split,full}));
          await evaluate(`${button}.click()`);
          await wait(`${button}.getAttribute('aria-pressed')==='false'`);
        }
        if (focus) await evaluate(`document.querySelector('.editor-panel .md-focus-toggle').click()`);
      }
      await evaluate(`mdMessages.publish({category:'editor',level:'error',text:'保存失败。',key:'save'});
        mdMessages.publish({category:'preview',level:'warning',text:'预览警告。',key:'preview'});`);
      await evaluate(`${trigger}.click()`);
      await wait(`${panel}.hidden === false`);
      assert.equal(await evaluate('document.title'), '消息中心 · md2pdf');
      assert.equal(await evaluate(`${panel}.querySelector('.md-messages-strip [data-filter="source"][data-value="cloud"]').textContent`), '侧边栏');
      assert.ok(await evaluate(`${panel}.textContent.includes('保存失败。') && ${panel}.textContent.includes('预览警告。')`));
      assert.ok(await evaluate(`${panel}.querySelector('.md-messages-level') && !${panel}.querySelector('.md-messages-level .md-message-level-icon')`));
      assert.ok(await evaluate(`${panel}.querySelector('[data-unread=true]') && !${panel}.querySelector('[data-unread=true]').textContent.includes('未读')`));
      assert.ok(await evaluate(`${trigger}.getAttribute('aria-current') === 'page' && !${panel}.querySelector('h2, select')`));
      await browser.send('Input.dispatchMouseEvent', {type:'mouseMoved',x:0,y:0});
      const messageDelete = `${panel}.querySelector('.md-messages-remove')`;
      assert.equal(await evaluate(`getComputedStyle(${messageDelete}).color`),'rgb(96, 113, 136)');
      const messageDeletePoint = await evaluate(`(() => {
        const box=${messageDelete}.getBoundingClientRect();
        return {x:box.left+box.width/2,y:box.top+box.height/2};
      })()`);
      await browser.send('Input.dispatchMouseEvent', {type:'mouseMoved',...messageDeletePoint});
      await wait(`getComputedStyle(${messageDelete}).color==='rgb(165, 52, 52)'`);
      assert.equal(await evaluate(`getComputedStyle(${messageDelete}).backgroundColor`),'rgba(0, 0, 0, 0)');
      await browser.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
      await browser.send('Input.dispatchKeyEvent', {type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
      const checkMessageTips = `(() => {
        const row = [...${panel}.querySelectorAll('.md-messages-item')].find(item => item.textContent.includes('预览警告。'));
        const summary = row.querySelector('.md-messages-summary');
        const time = row.querySelector('time');
        time.tabIndex = -1;
        const focus = node => {
          node.focus({preventScroll:true});
          const text = document.querySelector('.md-ui-tip')?.textContent ?? null;
          node.blur();
          return text;
        };
        const complete = [focus(summary), focus(time)];
        summary.style.maxWidth = '1em';
        const clipped = focus(summary);
        return {complete, clipped, cleared: !document.querySelector('.md-ui-tip'), icon: ${trigger}.title};
      })()`;
      assert.deepEqual(await evaluate(checkMessageTips), {
        complete: [null, null], clipped:'预览警告。', cleared:true, icon:'消息中心'
      });
      const hoverStyle = `(() => {
        const hovered = ${panel}.querySelector('.md-messages-summary:hover');
        if (!hovered) return false;
        const style = getComputedStyle(hovered);
        return style.textDecorationLine === 'underline' && parseFloat(style.textUnderlineOffset) >= 2;
      })()`;
      let hoverVerified = false;
      for (let attempt = 0; attempt < 8 && !hoverVerified; attempt++) {
        await browser.send('Input.dispatchMouseEvent', {type:'mouseMoved', x:0, y:0});
        const position = await evaluate(`(() => {
          const summary = [...${panel}.querySelectorAll('.md-messages-summary')].find(node => node.textContent === '预览警告。');
          const {left, top, width, height} = summary.getBoundingClientRect();
          return {x:left + Math.min(10,width / 2),y:top + height / 2};
        })()`);
        await browser.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...position});
        hoverVerified = await evaluate(hoverStyle);
      }
      assert.equal(hoverVerified,true,'hovering a warning underlines its text');
      const tag = (filter, value) => evaluate(`(() => {
        const page = ${panel};
        const selector = 'button[data-filter=${filter}][data-value=${value}]:not([hidden])';
        const inline = page.querySelector('.md-messages-strip ' + selector);
        if (inline) { inline.click(); return; }
        const more = page.querySelector('.md-messages-more');
        if (more.getAttribute('aria-expanded') === 'false') more.click();
        page.querySelector('.md-messages-overflow ' + selector).click();
        more.click();
      })()`);
      await tag('source', 'editor');
      assert.ok(await evaluate(`${panel}.textContent.includes('保存失败。') && !${panel}.textContent.includes('预览警告。')`));
      await tag('source', 'editor');
      assert.ok(await evaluate(`${panel}.textContent.includes('预览警告。')`));
      await tag('source', 'editor');
      await tag('level', 'warning');
      assert.ok(await evaluate(`!${panel}.querySelector('.md-messages-empty').hidden`));
      await tag('source', 'all');
      assert.ok(await evaluate(`${panel}.querySelector('.md-messages-item').textContent.includes('预览警告。')`));
      await evaluate(`${panel}.querySelector('.md-messages-summary').click()`);
      const strategyDialog = await evaluate(`(() => {
        const dialog = document.querySelector('.md-status-details[open]');
        return {hasTitle:!!dialog.querySelector('h2'),text:dialog.textContent};
      })()`);
      assert.equal(strategyDialog.hasTitle,false);
      assert.ok(!strategyDialog.text.includes('预览警告。') && !strategyDialog.text.includes('标为已读'));
      assert.ok(await evaluate(`!${panel}.querySelector('.md-messages-item[data-unread=true]')`));
      await evaluate(`document.querySelector('.md-status-details[open] button').click()`);
      await tag('reading', 'unread');
      assert.ok(await evaluate(`!${panel}.querySelector('.md-messages-empty').hidden`));
      await tag('reading', 'read');
      assert.ok(await evaluate(`${panel}.querySelector('.md-messages-item')?.textContent.includes('预览警告。')`));
      await tag('reading', 'all');
      await evaluate(`${panel}.querySelector('[data-action=read]').click()`);
      assert.equal(await evaluate(`${trigger}.querySelector('.md-messages-dot').hidden`), true);
      await evaluate(`document.querySelector('#editor-link-top').click()`);
      await wait(`${panel}.hidden`);
      await browser.send('Emulation.setDeviceMetricsOverride', { width:320, height:660, deviceScaleFactor:1, mobile:false });
      await evaluate(`${trigger}.click()`);
      await wait(`${panel}.hidden === false`);
      const geometry = await evaluate(`(() => {
        const content = ${panel}.getBoundingClientRect(), footer = document.querySelector('.app-bottom').getBoundingClientRect();
        return {overflow:document.documentElement.scrollWidth > innerWidth, width:content.width, viewport:innerWidth, bottom:footer.bottom, height:innerHeight, order:footer.top>=content.bottom};
      })()`);
      assert.ok(!geometry.overflow && geometry.width === geometry.viewport && geometry.order && geometry.bottom <= geometry.height + 1, JSON.stringify(geometry));
      for (const width of [447, 640, 760, 900, 1440, 320, 240]) {
        await browser.send('Emulation.setDeviceMetricsOverride', {width,height:660,deviceScaleFactor:1,mobile:false});
        await wait(`innerWidth===${width}`);
        await wait(`(() => {
          const strip = ${panel}.querySelector('.md-messages-strip');
          const more = ${panel}.querySelector('.md-messages-more');
          const bars = [...strip.querySelectorAll('[data-filter-group]:not([hidden])')];
          const visible = [...strip.querySelectorAll('button')].filter(button=>button.getClientRects().length);
          const rows = new Set(visible.map(button=>Math.round(button.getBoundingClientRect().top)));
          const fits = bars.every(bar=>bar.scrollWidth<=bar.clientWidth);
          if (${width}<=600) return bars.length===3 && rows.size===3 && fits &&
            bars.every(bar=>getComputedStyle(bar).borderInlineStartWidth==='0px') && (${width}!==240 || !more.hidden);
          return rows.size===1 && fits && strip.scrollWidth<=strip.clientWidth &&
            (${width}!==1440 || more.hidden && visible.length===13);
        })()`);
      }
      const moreGap = await evaluate(`(() => {
        const button = ${panel}.querySelector('.md-messages-more');
        const bar = ${panel}.querySelector('.md-messages-tags.has-more');
        const last = [...bar.querySelectorAll('button:not([hidden])')].at(-1);
        return {actual:button.getBoundingClientRect().left-last.getBoundingClientRect().right, expected:parseFloat(getComputedStyle(bar).columnGap)};
      })()`);
      assert.ok(Math.abs(moreGap.actual-moreGap.expected)<1,JSON.stringify(moreGap));
      await evaluate(`${panel}.querySelector('.md-messages-more').click()`);
      await browser.send('Input.dispatchKeyEvent', {type:'keyDown', key:'Escape', code:'Escape', windowsVirtualKeyCode:27});
      assert.ok(await evaluate(`${panel}.querySelector('.md-messages-overflow').hidden && document.activeElement===${panel}.querySelector('.md-messages-more')`));
      await browser.send('Emulation.setDeviceMetricsOverride', {width:320,height:660,deviceScaleFactor:1,mobile:false});
      await wait('innerWidth===320');
      const readingLabels = await evaluate(`[...${panel}.querySelectorAll('.md-messages-strip button[data-filter=reading]')].map(button=>button.textContent)`);
      assert.deepEqual(readingLabels, ['全部状态','未读','已读']);
      await evaluate(`${panel}.querySelector('[data-action=clear]').click();${panel}.querySelector('[data-action=undo]').click()`);
      await tag('level', 'all');
      assert.ok(await evaluate(`${panel}.textContent.includes('保存失败。')`), 'clear can be undone');
      const baseTime = Date.now();
      await evaluate(`
        for (let index=0;index<4;index++) {
          for (const [step,text] of ['等待排版测试','开始排版测试','加载分页测试','完成排版测试'].entries()) {
            mdMessages.publish({category:'preview',level:'info',text,key:'stage',run:'run-fixture-'+index}, ${baseTime}+index*1000+step);
          }
        }
        mdMessages.publish({category:'preview',level:'error',text:'配置故障测试',key:'related',run:'old'});
        mdMessages.publish({category:'preview',level:'error',text:'配置故障测试',key:'related',run:'current'});
        mdMessages.resolve('preview','related','current');`);
      assert.equal(await evaluate(`${panel}.querySelectorAll('.md-messages-item[data-unread=true]').length`), 2);
      assert.ok(await evaluate(`${panel}.querySelector('.md-messages-item small').textContent === '已恢复'`));
      const row = `[...${panel}.querySelectorAll('.md-messages-item')].filter(node=>node.textContent.includes('完成排版测试'))`;
      assert.equal(await evaluate(`(${row}).length`),1);
      assert.ok(await evaluate(`(${row})[0].querySelector('.md-messages-count').textContent==='×4' && !${panel}.textContent.includes('等待排版测试')`));
      const badge = `(${row})[0].querySelector('.md-messages-count')`;
      const badgePosition = await evaluate(`(() => {
        const {left, top, width, height} = ${badge}.getBoundingClientRect();
        return {x:left + width / 2, y:top + height / 2};
      })()`);
      await browser.send('Input.dispatchMouseEvent', {type:'mouseMoved', ...badgePosition});
      assert.ok(await evaluate(`(() => {
        const style = getComputedStyle(${badge});
        return ${badge}.matches(':hover') && style.textDecorationLine === 'none' && style.backgroundColor === 'rgb(225, 236, 247)';
      })()`));
      await browser.send('DOM.enable');
      await browser.send('CSS.enable');
      await browser.send('DOM.getDocument');
      const remoteBadge = await browser.send('Runtime.evaluate', {expression:badge});
      const {nodeId} = await browser.send('DOM.requestNode', {objectId:remoteBadge.result.objectId});
      await browser.send('CSS.forcePseudoState', {nodeId, forcedPseudoClasses:['focus-visible']});
      assert.equal(await evaluate(`getComputedStyle(${badge}).outlineWidth`), '1px');
      await browser.send('CSS.forcePseudoState', {nodeId, forcedPseudoClasses:[]});
      await browser.send('Emulation.setDeviceMetricsOverride', {width:240,height:660,deviceScaleFactor:1,mobile:false});
      await wait('innerWidth===240');
      await evaluate(`(${row})[0].querySelector('.md-messages-summary').click()`);
      assert.ok(await evaluate(`(${row})[0].querySelector('.md-messages-count').tagName==='BUTTON' && !document.querySelector('.md-status-details[open]')`));
      await evaluate(`(${row})[0].querySelector('.md-messages-count').click()`);
      await wait(`document.querySelectorAll('.md-messages-times time').length===4`);
      const frame = await evaluate(`(() => {
        const viewport=getComputedStyle(document.querySelector('.md-messages-timeline'));
        const sides=['Top','Right','Bottom','Left'].map(side=>viewport['border'+side+'Width']);
        const rows=[...document.querySelectorAll('.md-messages-times li')].map(row=>getComputedStyle(row).borderBottomWidth);
        return {sides,rows};
      })()`);
      assert.deepEqual(frame,{sides:['1px','1px','1px','1px'],rows:['1px','1px','1px','0px']});
      assert.ok(await evaluate(`document.querySelector('.md-messages-time-dialog[open] .template-confirm-cancel').getBoundingClientRect().height <= 30`));
      const expected = [3,2,1,0].map(index=>baseTime+index*1000+3);
      assert.deepEqual(await evaluate(`[...document.querySelectorAll('.md-messages-times time')].map(node=>Date.parse(node.dateTime))`),expected);
      const clock = new Intl.DateTimeFormat('zh-CN',{timeZone:'Asia/Shanghai',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23'});
      assert.deepEqual(await evaluate(`[...document.querySelectorAll('.md-messages-times time')].map(node=>node.textContent.split(' ').at(-1))`),expected.map(time=>clock.format(new Date(time))));
      assert.deepEqual(await evaluate(`[...document.querySelectorAll('.md-messages-time-number')].map(node=>node.textContent)`),['1','2','3','4']);
      assert.ok(await evaluate(`[...document.querySelectorAll('.md-messages-time-zone')].every(node=>node.textContent==='UTC+8')`));
      const timelineGeometry = await evaluate(`[...document.querySelectorAll('.md-messages-times time')].map(clock=>({
        text:clock.textContent, needed:clock.scrollWidth, width:clock.clientWidth,
        right:clock.getBoundingClientRect().right, zoneLeft:clock.nextElementSibling.getBoundingClientRect().left
      }))`);
      assert.ok(timelineGeometry.every(clock=>clock.needed<=clock.width && clock.right<clock.zoneLeft),JSON.stringify(timelineGeometry));
      await evaluate(`document.querySelector('.md-status-details[open] button').click()`);

      await browser.send('Emulation.setDeviceMetricsOverride', {width:320,height:660,deviceScaleFactor:1,mobile:false});
      await wait('innerWidth===320');
      await evaluate(`(${row})[0].querySelector('.md-messages-remove').click()`);
      assert.ok(await evaluate(`(${row}).length===0 && !${panel}.textContent.includes('等待排版测试') && !${panel}.textContent.includes('加载分页测试')`));
      await evaluate(`${panel}.querySelector('[data-action=undo]').click()`);
      await wait(`(${row})[0]?.querySelector('.md-messages-count').textContent==='×4'`);
      const fontText = JSON.stringify('字体警告分组测试');
      await evaluate(`
        const font={category:'preview',level:'warning',text:${fontText},key:'preview:fonts'};
        mdMessages.publish({...font,run:'font-first'});
        mdMessages.resolve('preview','preview:fonts','font-first');
        mdMessages.publish({...font,run:'font-second'});
        mdMessages.publish({...font,run:'font-third'});
      `);
      const fontRows = `[...${panel}.querySelectorAll('.md-messages-item')].filter(row=>row.textContent.includes(${fontText}))`;
      assert.equal(await evaluate(`(${fontRows}).length`),1);
      assert.equal(await evaluate(`(${fontRows})[0].querySelector('.md-messages-count').textContent`),'×3');
      await evaluate(`(${fontRows})[0].querySelector('.md-messages-summary').click()`);
      assert.ok(await evaluate(`!document.querySelector('.md-status-details[open] h2') &&
        !document.querySelector('.md-status-details[open]').textContent.includes(${fontText}) &&
        !document.querySelector('.md-status-details[open] .md-messages-times')`));
      await evaluate(`document.querySelector('.md-status-details[open] button').click()`);
      await evaluate(`(${fontRows})[0].querySelector('.md-messages-count').click()`);

      await wait(`document.querySelectorAll('.md-messages-times time').length===3`);
      assert.ok(await evaluate(`document.querySelectorAll('.md-messages-times [aria-label="已恢复"]').length===1 &&
        !document.querySelector('.md-status-details[open]').textContent.includes('处理策略') &&
        (${fontRows})[0].dataset.unread==='false'`));
      await evaluate(`document.querySelector('.md-status-details[open] button').click()`);

      await tag('source', 'system');
      await tag('level', 'info');
      await evaluate(`mdMessages.publish({category:'system',level:'info',text:'简短',key:'plain'});
        mdMessages.publish({category:'system',level:'success',text:'旧成功分类测试',key:'success-type'});
        mdMessages.publish({category:'system',level:'info',text:'截断后展开'.repeat(16),key:'clipped'});`);
      assert.ok(await evaluate(`[...${panel}.querySelectorAll('.md-messages-item')].find(row=>row.textContent.includes('旧成功分类测试')).querySelector('.md-messages-level').textContent==='信息' &&
        !${panel}.querySelector('button[data-filter=level][data-value=success]') &&
        ${panel}.querySelector('button[data-filter=level][data-value=all]').textContent==='全部类别' &&
        ${panel}.querySelector('[data-sort=level]').textContent==='类别'`));
      assert.ok(await evaluate(`[...${panel}.querySelectorAll('span.md-messages-summary')].some(node=>node.textContent==='简短。')`));
      await evaluate(`${panel}.querySelector('[data-expand]').click()`);
      assert.ok(await evaluate(`${panel}.querySelector('.md-messages-expanded').textContent.length >= 80 && !document.querySelector('.md-status-details[open]')`));
      await evaluate(`${panel}.querySelector('[data-expand][aria-expanded=true]').click()`);
      assert.equal(await evaluate(`!!${panel}.querySelector('.md-messages-expanded')`),false);
      assert.ok(await evaluate(`${panel}.querySelector('button[data-filter=reading][data-value=unread]').textContent==='未读' &&
        ${panel}.querySelector('[data-action=read]').textContent==='已读全部' &&
        ${panel}.querySelector('[data-action=clear]').textContent==='清空消息'`));
      await tag('level', 'warning');
      await evaluate(`for(let index=0;index<180;index++) mdMessages.publish({category:'system',level:'warning',text:'系统通知 '+index,key:'fixture-'+index});
        mdMessages.publish({category:'system',level:'warning',text:'系统通知 179',key:'fixture-179'});`);
      await evaluate(`${panel}.querySelector('.md-messages-count').click()`);
      await wait(`document.querySelectorAll('.md-messages-times time').length === 2`);
      assert.ok(await evaluate(`[...document.querySelectorAll('.md-messages-times time')].every(node=>node.dateTime && node.nextElementSibling.textContent==='UTC+8')`));
      await evaluate(`document.querySelector('.md-status-details[open] button').click()`);
      const scroll = `${panel}.querySelector('.md-messages-viewport')`;
      assert.ok(await evaluate(`${panel}.textContent.includes('×2')`));
      assert.ok(await evaluate(`${panel}.querySelectorAll('.md-messages-item').length < 40 && ${scroll}.scrollHeight > ${scroll}.clientHeight * 4`));
      await evaluate(`${scroll}.scrollTop = ${scroll}.scrollHeight`);
      await wait(`[...${panel}.querySelectorAll('.md-messages-summary')].some(node=>node.textContent==='系统通知 0。')`);
      await evaluate(`${panel}.querySelector('[data-sort=text]').click()`);
      assert.equal(await evaluate(`${panel}.querySelector('[data-sort=text]').parentElement.getAttribute('aria-sort')`), 'ascending');
      await wait(`${panel}.querySelector('.md-messages-text button').textContent === '系统通知 0。'`);
      await evaluate(`${panel}.querySelector('[data-sort=text]').click()`);
      await wait(`${panel}.querySelector('.md-messages-text button').textContent === '系统通知 179。'`);
      for (const column of ['source', 'level', 'time']) {
        await evaluate(`${panel}.querySelector('[data-sort=${column}]').click()`);
        assert.notEqual(await evaluate(`${panel}.querySelector('[data-sort=${column}]').parentElement.getAttribute('aria-sort')`), 'none');
      }
      await wait(`new Promise(resolve => { const r=indexedDB.open('md2pdf-messages'); r.onsuccess=()=>{const q=r.result.transaction('records').objectStore('records').getAll();q.onsuccess=()=>resolve(q.result?.length >= 180 && q.result.some(item=>item.text==='系统通知 179。' && item.count===2));}; })`);
      await evaluate(`window.__messageTestBeforeReload = true`);
      await browser.send('Page.reload');
      await wait(`!window.__messageTestBeforeReload && window.mdMessages && window.mdCreateFromTemplate`);
      await evaluate(`mdMessages.ready`);
      await wait(`${panel}.hidden === false && ${panel}.textContent.includes('系统通知 179') && ${panel}.textContent.includes('×2')`);
      await evaluate(`document.querySelector('#examples-link-top').click()`);
      await wait(`document.querySelector('.template-library-page')?.hidden === false`);
      await evaluate(`${trigger}.click()`);
      await wait(`${panel}?.hidden === false`);
      assert.ok(await evaluate(`${panel}.textContent.includes('系统通知 179')`), 'template view shares the current history');
      await evaluate(`new Promise(resolve => {
        const opening=indexedDB.open('md2pdf-messages');
        opening.onsuccess=()=>{const tx=opening.result.transaction('records','readwrite');
          tx.objectStore('records').put({id:'old-format',source:'system',category:'system',level:'warning',text:'旧记录升级',key:'old-format',count:4,time:Date.now()-60000,unread:true});
          tx.oncomplete=()=>{opening.result.close();resolve()};
        };
      })`);
      await evaluate('window.__messageTestBeforeReload = true');
      await browser.send('Page.reload');
      await wait(`!window.__messageTestBeforeReload && window.mdMessages?.ready && !${panel}.hidden`);
      await evaluate(`mdMessages.ready`);
      await evaluate(`mdMessages.publish({category:'system',level:'warning',text:'旧记录升级',key:'old-format'});`);
      await evaluate(`[...${panel}.querySelectorAll('.md-messages-item')].find(row=>row.textContent.includes('旧记录升级')).querySelector('.md-messages-count').click()`);
      await wait(`document.querySelectorAll('.md-messages-times time').length===2 && document.querySelector('.md-status-details[open]').textContent.includes('UTC+8')`);
      assert.ok(await evaluate(`document.querySelector('.md-status-details[open]').querySelectorAll('p').length===0 &&
        [...${panel}.querySelectorAll('.md-messages-item')].find(row=>row.textContent.includes('旧记录升级')).querySelector('.md-messages-count').textContent === '×2'`));
      await evaluate(`document.querySelector('.md-status-details[open] button').click()`);
      const {targetId} = await browser.send('Target.createTarget', {url});
      const {sessionId} = await browser.send('Target.attachToTarget', {targetId, flatten:true});
      const evaluatePeer = expression => new Promise((resolve, reject) => {
        const id = ++browser.id;
        const timer = setTimeout(() => { browser.pending.delete(id); reject(new Error('Peer evaluation timed out')); }, 15000);
        browser.pending.set(id, {
          resolve(message) {
            clearTimeout(timer);
            const error = message.error || message.result.exceptionDetails;
            if (error) reject(new Error(JSON.stringify(error)));
            else resolve(message.result.result.value);
          },
          reject(error) { clearTimeout(timer); reject(error); }
        });
        browser.ws.send(JSON.stringify({id, method:'Runtime.evaluate', sessionId,
          params:{expression, returnByValue:true, awaitPromise:true}}));
      });
      await condition(evaluatePeer, '!!window.mdMessages?.ready');
      await evaluatePeer('mdMessages.ready');
      const fixture = JSON.stringify({category:'system',level:'warning',text:'两个标签页同时记录',key:'peer'});
      const seed = Date.now();
      await Promise.all([
        evaluate(`mdMessages.publish(${fixture}, ${seed})`),
        evaluatePeer(`mdMessages.publish(${fixture}, ${seed + 333})`)
      ]);
      await wait(`[...${panel}.querySelectorAll('.md-messages-item')].some(row=>row.textContent.includes('两个标签页同时记录') && row.querySelector('.md-messages-count')?.textContent === '×2')`);
      await browser.send('Target.closeTarget', {targetId});
      await evaluate(`[...${panel}.querySelectorAll('.md-messages-item')].find(row=>row.textContent.includes('两个标签页同时记录')).querySelector('.md-messages-count').click()`);
      await wait(`[...document.querySelectorAll('.md-messages-times time')].map(node=>Date.parse(node.dateTime)).join(',') === '${seed + 333},${seed}'`);
      await evaluate(`document.querySelector('.md-status-details[open] button').click()`);
      await evaluate(`for(let index=0;index<100;index++) mdMessages.publish({category:'system',level:'warning',text:'长时间明细测试',key:'long-timeline'}, ${seed}+index*1000)`);
      await evaluate(`[...${panel}.querySelectorAll('.md-messages-item')].find(row=>row.textContent.includes('长时间明细测试')).querySelector('.md-messages-count').click()`);
      await wait(`document.querySelector('.md-messages-times li')?.getAttribute('aria-setsize')==='100'`);
      assert.ok(await evaluate(`document.querySelectorAll('.md-messages-times li').length < 30`));
      assert.equal(await evaluate(`getComputedStyle(document.querySelector('.md-messages-times li:last-child')).borderBottomWidth`),'1px');
      await evaluate(`document.querySelector('.md-messages-timeline').scrollTop=99999`);
      await wait(`[...document.querySelectorAll('.md-messages-time-number')].some(node=>node.textContent==='100')`);
      assert.deepEqual(await evaluate(`['99','100'].map(position=>getComputedStyle(document.querySelector('.md-messages-times [aria-posinset="'+position+'"]')).borderBottomWidth)`),['1px','0px']);
      await evaluate(`document.querySelector('.md-status-details[open] button').click()`);
      await browser.send('Emulation.setDeviceMetricsOverride', {width:360,height:660,deviceScaleFactor:1,mobile:false});
      const visibleFooter = '[...document.querySelectorAll(".app-bottom-center:not([hidden])")]';
      await evaluate(`mdFooterStatus.set('footer-test','retry',()=>{});
        mdStatus.set('templates','footer-test','模板库专属提示。',{level:'error'});`);
      assert.equal(await evaluate(`${visibleFooter}.length`), 0, 'message page has no other page status');
      await evaluate(`document.querySelector('#examples-link-top').click()`);
      await wait(`document.querySelector('[data-id="jjf"] h3') && ${visibleFooter}[0]?.dataset.footerView === 'templates'`);
      assert.equal(await evaluate(`document.querySelector('[data-id="jjf"] h3').textContent`),
        '教学用数字电压指示器校准规范（国家规范样例）');
      assert.equal(await evaluate(`document.querySelector('[data-id="jjf"] .example-card-copy p').textContent`),
        '基于国家标准模板的派生模板。');
      assert.ok(await evaluate(`(() => {
        const title = document.querySelector('[data-id="jjf"] h3');
        return title.scrollHeight <= title.clientHeight + 1;
      })()`), 'JJF title fits on a narrow screen');
      assert.equal(await evaluate(`${visibleFooter}[0].querySelector('button').textContent`), '模板库专属提示。');
      assert.ok(await evaluate(`(() => {
        const footer = document.querySelector('.app-bottom');
        const library = document.querySelector('.template-library-page');
        library.scrollTop = library.scrollHeight;
        return library.scrollTop > 0 && Math.abs(footer.getBoundingClientRect().bottom - innerHeight) <= 1;
      })()`), 'template status footer stays at the bottom while scrolling');
      await evaluate(`document.querySelector('#editor-link-top').click()`);
      await wait(`${visibleFooter}[0]?.dataset.footerView === 'editor'`);
      assert.ok(await evaluate(`${visibleFooter}[0].textContent.includes('离线资源获取失败。') &&
        !${visibleFooter}[0].textContent.includes('模板库专属提示。')`));
      await evaluate(`document.querySelector('#examples-link-top').click()`);
      await wait(`${visibleFooter}[0]?.dataset.footerView === 'templates'`);
      await evaluate(`for (const toggle of document.querySelectorAll('.template-preview-toggle input:checked')) toggle.click();
        mdStatus.set('templates','footer-test','');`);
      await wait(`document.querySelector('#app-template-status').textContent === '' && document.querySelector('#list-status').checkVisibility()`);
      assert.equal(await evaluate(`document.querySelector('#list-status').textContent`), '5 个模板');
      await evaluate(`document.querySelector('#editor-link-top').click();
        mdFooterStatus.set('footer-test','updateRequest',()=>{});
        mdFooterStatus.set('footer-test','updateQueryTimeout',()=>{window.updateRetries=(window.updateRetries || 0)+1;},
          {stage:'request',resource:'/example.js',reason:'503'});`);
      const updateDialog = "document.querySelector('.md-status-details[open]')";
      await evaluate(`document.querySelector('#app-resource-status button').click()`);
      const footerDetail = await evaluate(`${updateDialog}.textContent`);
      assert.match(footerDetail, /请求资源失败，\/example.js，HTTP 503。等待更新组件响应后，重试检查更新。.*重试检查/);
      await evaluate(`${updateDialog}.querySelector('.template-confirm-cancel').click();${trigger}.click()`);
      await wait(`!${panel}.hidden`);
      await evaluate(`${panel}.querySelector('.md-messages-viewport').scrollTop=0`);
      const summary = text => `[...${panel}.querySelectorAll('.md-messages-summary')].find(node=>node.textContent===${JSON.stringify(text)})`;
      await wait(`!!(${summary('获取版本状态超时。')})`);
      assert.ok(await evaluate(`!!(${summary('更新请求失败。')})`));
      await evaluate(`${summary('获取版本状态超时。')}.click()`);
      assert.equal(await evaluate(`${updateDialog}.textContent`),footerDetail);
      await evaluate(`${updateDialog}.querySelector('.primary').click()`);
      assert.equal(await evaluate('window.updateRetries'),1);
      const viewport = `${panel}.querySelector('.md-messages-viewport')`;
      await evaluate('window.beforeMessageReload = true');
      await browser.send('Page.reload');
      await wait(`!window.beforeMessageReload && document.title === '消息中心 · md2pdf' && ${panel}?.hidden === false`);
      await evaluate('mdMessages.ready');
      assert.equal(await evaluate(`document.activeElement === ${viewport}`), false, 'restoring the message center does not steal focus');
      assert.equal(await evaluate(`getComputedStyle(${viewport}).outlineStyle`), 'none');
      await evaluate(`[...${panel}.querySelectorAll('.md-messages-columns button')].at(-1).focus({preventScroll:true})`);
      await browser.send('Input.dispatchKeyEvent', {type:'keyDown',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
      await browser.send('Input.dispatchKeyEvent', {type:'keyUp',key:'Tab',code:'Tab',windowsVirtualKeyCode:9});
      assert.deepEqual(await evaluate(`(() => {
        const list = ${viewport};
        const style = getComputedStyle(list);
        return [document.activeElement === list, style.outlineStyle, style.outlineOffset, style.boxShadow];
      })()`), [true, 'solid', '-2px', 'none'], 'Tab shows one inset focus indicator');
      console.log('PASS message center, template copy and page-specific status footer:', name);
    } finally { await browser.stop(); }
  }
} finally {
  await app.close();
  if (staticServer) await new Promise(resolve => staticServer.close(resolve));
  await rm(temp, { recursive:true, force:true });
}
