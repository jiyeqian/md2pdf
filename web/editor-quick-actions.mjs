/** Context-sensitive editor actions. Transformations retain the selected source text. */
export function protectedRanges(text) {
  const ranges = [];
  const fm = /^(?:\uFEFF)?---\r?\n[\s\S]*?\r?\n---(?:\r?\n|$)/.exec(text);
  if (fm) ranges.push([0, fm[0].endsWith("\n") ? fm[0].length-1 : fm[0].length]);
  else if (/^(?:\uFEFF)?---(?:\r?\n|$)/.test(text)) ranges.push([0,text.length]);
  const lines = text.split('\n'); let offset = 0, open = null;
  for (const line of lines) {
    if (!open) {
      const fence = /^\s{0,3}(`{3,}|~{3,})/.exec(line);
      if (fence) open = { start: offset, char: fence[1][0], length: fence[1].length };
      else if (/^\s*\$\$\s*\r?$/.test(line)) open = { start: offset, math: true };
      else if (/^\s*\$\$[\s\S]+\$\$\s*\r?$/.test(line)) ranges.push([offset,offset+line.length]);
    } else if (open.math ? /^\s*\$\$\s*\r?$/.test(line) : new RegExp('^\\s{0,3}' + open.char + '{' + open.length + ',}\\s*\\r?$').test(line)) {
      ranges.push([open.start, offset + line.length]); open = null;
    }
    offset += line.length + 1;
  }
  if (open) ranges.push([open.start, text.length]);
  return ranges;
}
export function isProtected(text, from, to = from) {
  return protectedRanges(text).some(([a,b]) => from === to ? from >= a && from <= b : from < b && to > a);
}
export function selectionActions(text, from, to) {
  if (from === to || isProtected(text, from, to)) return [];
  // An image destination is edited as a URL, not formatted as a word.
  const lineStart = text.lastIndexOf('\n', from - 1) + 1;
  if (text[to] === ')' && /!\[(?:\\.|[^\]\\])*\]\($/.test(text.slice(lineStart,from)) &&
      /^https?:\/\/[^\s]+$/i.test(text.slice(from,to))) return [];
  return text.slice(from,to).includes('\n') ? ['ul','ol','task-list','quote'] : ['link','bold','italic','strike'];
}
// Rebuild simple preview-generated HTML without changing nested inline styles.
function toggleHtmlSelection(text, from, to, action) {
  const start = text.lastIndexOf('\n', from - 1) + 1;
  const next = text.indexOf('\n', to), end = next < 0 ? text.length : next;
  const raw = text.slice(start, end), names = { strong:'bold', em:'italic', del:'strike' };
  if (!new RegExp('</?' + { bold:'strong',italic:'em',strike:'del' }[action] + '>').test(raw)) return undefined;
  const stack = [], chars = []; let i = 0;
  while (i < raw.length) {
    if (raw[i] === '<') {
      const match = /^<(\/?)(strong|em|del)>/.exec(raw.slice(i));
      if (!match) return null;
      const style = names[match[2]];
      if (match[1]) { if (stack.pop() !== style) return null; }
      else { if (stack.includes(style)) return null; stack.push(style); }
      i += match[0].length;
    } else {
      // Other inline syntax requires a Markdown parser to preserve its meaning.
      if (/[&\\`$*_~\[\]!]/.test(raw[i])) return null;
      chars.push({ char:raw[i], pos:start+i, styles:[...stack] }); i++;
    }
  }
  if (stack.length) return null;
  const chosen = chars.filter(c => c.pos >= from && c.pos < to);
  if (!chosen.length) return null;
  const add = !chosen.every(c => c.styles.includes(action));
  if (chosen.every(c => !c.styles.includes(action))) return undefined;
  for (const c of chosen) {
    c.styles = c.styles.filter(style => style !== action);
    if (add) c.styles.push(action);
  }
  const tags = { bold:'strong', italic:'em', strike:'del' }, order = ['bold','italic','strike'];
  let result = '', active = [], anchor, head;
  for (const c of chars) {
    const styles = order.filter(style => c.styles.includes(style));
    let common = 0;
    while (common < active.length && active[common] === styles[common]) common++;
    for (let j = active.length - 1; j >= common; j--) result += '</'+tags[active[j]]+'>';
    for (let j = common; j < styles.length; j++) result += '<'+tags[styles[j]]+'>';
    active = styles;
    if (c === chosen[0]) anchor = start + result.length;
    result += c.char;
    if (c === chosen.at(-1)) head = start + result.length;
  }
  for (let j = active.length - 1; j >= 0; j--) result += '</'+tags[active[j]]+'>';
  return { from:start,to:end,text:result,anchor,head };
}
export function transformSelection(text, from, to, action) {
  if (!selectionActions(text,from,to).includes(action)) return null;
  if (['link','bold','italic','strike'].includes(action)) {
    const selected = text.slice(from,to);
    if (action === 'link') {
      const existing = /^\[([\s\S]*)\]\([^\n]*\)$/.exec(selected);
      if (existing) return { from,to,text:existing[1],anchor:from,head:from+existing[1].length };
      const suffix = /^\]\([^\n]*\)/.exec(text.slice(to));
      if (text[from-1] === '[' && suffix) return { from:from-1,to:to+suffix[0].length,text:selected,anchor:from-1,head:to-1 };
      return { from,to,text:'['+selected+'](https://)',anchor:from+1,head:to+1 };
    }
    const tag = { bold:'strong',italic:'em',strike:'del' }[action];
    const open = '<'+tag+'>', close = '</'+tag+'>';
    if (selected.startsWith(open) && selected.endsWith(close)) {
      const value = selected.slice(open.length,-close.length);
      return { from,to,text:value,anchor:from,head:from+value.length };
    }
    if (text.slice(from-open.length,from) === open && text.slice(to,to+close.length) === close) {
      return { from:from-open.length,to:to+close.length,text:selected,anchor:from-open.length,head:to-open.length };
    }
    const html = toggleHtmlSelection(text, from, to, action);
    if (html !== undefined) return html;
    const mark = { bold:'**',italic:'*',strike:'~~' }[action];
    if (selected.startsWith(mark) && selected.endsWith(mark) && selected.length >= mark.length*2) {
      const value = selected.slice(mark.length,-mark.length);
      return { from,to,text:value,anchor:from,head:from+value.length };
    }
    if (text.slice(from-mark.length,from) === mark && text.slice(to,to+mark.length) === mark && (action !== 'italic' || (text[from-2] !== '*' && text[to+1] !== '*'))) {
      return { from:from-mark.length,to:to+mark.length,text:selected,anchor:from-mark.length,head:to-mark.length };
    }
    return { from,to,text:mark+selected+mark,anchor:from+mark.length,head:to+mark.length };
  }
  const start = text.lastIndexOf('\n',from-1)+1;
  const last = to > from && text[to-1] === '\n' ? to-1 : to;
  const next = text.indexOf('\n',last); const end = next < 0 ? text.length : next;
  const lines = text.slice(start,end).split('\n');
  const parsed = lines.map(line => { const m = /^([ \t]*)(?:(?:[-+*]|\d+[.)])[ \t]+(?:\[[ xX]\](?:[ \t]+|$))?|>[ \t]?)/.exec(line); const indent = /^[ \t]*/.exec(line)[0]; return {line,indent,old:m ? m[0].length-indent.length : 0}; });
  const same = parsed.every(p => action === 'quote' ? /^>\s?/.test(p.line.slice(p.indent.length)) : action === 'task-list' ? /^(?:[-+*]|\d+[.)])[ \t]+\[[ xX]\](?:[ \t]+|$)/.test(p.line.slice(p.indent.length)) : action === 'ol' ? /^\d+[.)][ \t]+(?![ \t]*\[[ xX]\](?:[ \t]|$))/.test(p.line.slice(p.indent.length)) : /^[-+*][ \t]+(?![ \t]*\[[ xX]\](?:[ \t]|$))/.test(p.line.slice(p.indent.length)));
  let oldOffset=start,newOffset=start;
  const original = [from,to], mapped = [from,to];
  const values = parsed.map((p,index) => {
    const prefix = same ? '' : action === 'ul' ? '- ' : action === 'ol' ? (index+1)+'. ' : action === 'task-list' ? '- [ ] ' : '> ';
    const oldPrefix=p.indent.length+p.old, newPrefix=p.indent.length+prefix.length;
    for (let i=0;i<2;i++) if (original[i] >= oldOffset && original[i] <= oldOffset+p.line.length) mapped[i]=newOffset+Math.max(newPrefix,original[i]-oldOffset-oldPrefix+newPrefix);
    const value=p.indent+prefix+p.line.slice(oldPrefix);
    oldOffset+=p.line.length+1;newOffset+=value.length+1; return value;
  });
  if (to > end) mapped[1]=newOffset;
  return {from:start,to:end,text:values.join('\n'),anchor:mapped[0],head:mapped[1]};
}
const labels = {link:'链接',bold:'粗体',italic:'斜体',strike:'删除线',ul:'无序列表',ol:'有序列表','task-list':'任务列表',quote:'引用块',image:'本地图片','image-link':'图片链接',table:'表格',codeblock:'代码块',formula:'公式块',figure:'Mermaid 图表',footnote:'参考文献',bibliography:'BibTeX参考文献',doi:'DOI参考文献',ref:'图表引用',eqref:'公式引用',noteref:'文献引用'};
const paths = {link:'M10 8l4-4a4 4 0 015 5l-4 4M14 16l-4 4a4 4 0 01-5-5l4-4M8 16l8-8',bold:'M7 4h6a4 4 0 010 8H7zm0 8h7a4 4 0 010 8H7z',italic:'M10 4h8M6 20h8M15 4L9 20',strike:'M5 12h14M17 6c-6-5-14 4-6 6 8 2 4 11-3 6',ul:'M8 6h12M8 12h12M8 18h12M3 6h1M3 12h1M3 18h1',ol:'M9 6h11M9 12h11M9 18h11M3 4h1v4M3 11h2l-2 3h2M3 17h2v3H3','task-list':'M9 6h11M9 12h11M9 18h11M3 5l1 1 2-2M3 11h3v3H3zM3 17h3v3H3z',quote:'M4 5h6v7H7l-3 6M14 5h6v7h-3l-3 6',image:'M3 4h18v16H3zM3 17l6-6 4 4 3-3 5 5M7 8h1',table:'M3 4h18v16H3zM3 10h18M10 4v16',codeblock:'M8 6l-5 6 5 6M16 6l5 6-5 6M14 3l-4 18',formula:'M5 2h10M5 18h10M6 5h8l-4.5 5 4.5 5H6'};
export function slashActions(text, pos) {
  if (isProtected(text,pos)) return null;
  const before=text.slice(0,pos), line=before.slice(before.lastIndexOf('\n')+1);
  const reference=/\\([reb])$/.exec(before);
  if(reference) return {from:pos-2,actions:[{r:'ref',e:'eqref',b:'noteref'}[reference[1]]]};
  const tail=text.slice(pos,text.indexOf('\n',pos)<0?text.length:text.indexOf('\n',pos));
  if (before.endsWith('/b')) return {from:pos-2,actions:['footnote','bibliography','doi']};
  if (!/^[ \t\r]*$/.test(tail)) return null;
  if (/^[ \t]*\/r$/.test(line)) return {from:pos-2,actions:['table','image','image-link','figure']};
  if (/^[ \t]*\/e$/.test(line)) return {from:pos-2,actions:['formula']};
  if (/^[ \t]*\/$/.test(line)) return {from:pos-1,actions:['codeblock']};
  return null;
}
export function installQuickActions(editor) {
  const doc = document;
  const hosts = window.mdWorkspaceHosts;
  const on = hosts ? hosts.on : doc.addEventListener.bind(doc);
  const owner = () => editor.getDocumentRoot?.() || hosts?.activeDocument() || doc;
  const menu = doc.createElement('div');menu.className='md-quick-actions';menu.setAttribute('role','toolbar');menu.hidden=true;doc.body.append(menu);
  let mode=null,range=null,index=-1,dismissed=null;
  const place=sel=>{
    const current = owner(), win = current.defaultView || window;
    if (menu.ownerDocument !== current) current.body.append(menu);
    let coords;
    try { coords=editor.coordsAtPos(sel.from); } catch { coords=null; }
    menu.style.visibility='hidden';
    // A hidden menu at its old position must not expand a resized viewport.
    menu.style.left='0px'; menu.style.top='0px';
    if(!coords)return;
    const viewport=win.visualViewport;
    let left=viewport?viewport.offsetLeft:0,top=viewport?viewport.offsetTop:0;
    let right=left+(viewport?viewport.width:win.innerWidth),bottom=top+(viewport?viewport.height:win.innerHeight);
    const scroller=owner().querySelector('.cm-scroller');
    if(scroller){
      const rect=scroller.getBoundingClientRect();
      left=Math.max(left,rect.left);right=Math.min(right,rect.right);
      top=Math.max(top,rect.top);bottom=Math.min(bottom,rect.bottom);
    }
    // 光标不可见时隐藏，避免将浮层夹到远离输入处的位置。
    if(coords.bottom<top||coords.top>bottom||coords.left<left||coords.left>right)return;
    const width=menu.offsetWidth,height=menu.offsetHeight;
    if(right-left<width+8)return;
    const x=Math.max(left+4,Math.min(coords.left,right-width-4));
    const above=coords.top-height-8;
    const y=above>=top+4?above:coords.bottom+8;
    if(y+height>bottom-4)return;
    // 页面定位与光标采用相同坐标，避免 iOS 键盘期间 fixed 图层额外偏移。
    menu.style.left=(x+win.scrollX)+'px';menu.style.top=(y+win.scrollY)+'px';
    menu.style.visibility='visible';
  };
  const close=()=>{menu.hidden=true;mode=null;range=null;};
  const show=(kind,sel,actions)=>{
    const key=kind+':'+sel.from+':'+sel.to+':'+editor.getValue(); if (dismissed===key) return;
    const same=mode===kind && range?.from===sel.from && range?.to===sel.to && menu.dataset.key===key;
    if (same) { reposition(); return; }
    mode=kind;range={...sel};index=-1;menu.dataset.key=key;menu.replaceChildren();
    for (const action of actions) {
      const chart = window.mdChartTools?.item(action);
      const label = chart?.label || labels[action];
      const button=doc.createElement('button');button.type='button';button.dataset.action=action;button.title=label;button.setAttribute('aria-label',label);
      if (chart) button.append(window.mdChartTools.icon(chart.icon));
      else {
        const source=Array.from(owner().querySelectorAll('button[aria-label]')).find(b=>!menu.contains(b)&&b.getAttribute('aria-label')===label)?.querySelector('svg,img');
        if (source) button.append(source.cloneNode(true));
        else if (paths[action]) {
          const svg=doc.createElementNS('http://www.w3.org/2000/svg','svg');
          svg.setAttribute('viewBox',action==='formula'?'0 0 20 20':'0 0 24 24');
          svg.setAttribute('aria-hidden','true');
          const path=doc.createElementNS(svg.namespaceURI,'path');path.setAttribute('d',paths[action]);svg.append(path);
          button.append(svg);
        }
      }
      button.addEventListener('mousedown',e=>e.preventDefault());button.addEventListener('click',()=>activate(action));menu.append(button);
    }
    menu.hidden=false; menu.style.visibility='hidden'; reposition();
    mark();
  };
  const mark=()=>Array.from(menu.children).forEach((b,i)=>b.classList.toggle('is-active',i===index));
  const activate=action=>{
    const saved=range,kind=mode;close();if(!saved)return;
    const text=editor.getValue();
    if(kind==='selection') {const change=transformSelection(text,saved.from,saved.to,action);if(change)editor.applyEdit(change.from,change.to,change.text,change.anchor,change.head);}
    else {
      const start=saved.triggerFrom;
      if (action==='image-link') window.mdEditorTools?.insert(action,{from:start,to:saved.from});
      else {
        editor.applyEdit(start,saved.from,'',start,start);
        editor.focus();
        if(action==='doi')doc.dispatchEvent(new CustomEvent('md-doi-open'));
        else window.mdEditorTools?.insert(action);
      }
    }
    if(kind==='selection')editor.focus();
  };
  const update=()=>{
    const sel=editor.getSelection(),text=editor.getValue();const actions=selectionActions(text,sel.from,sel.to);
    if(actions.length){show('selection',sel,actions);return;}
    const slash=sel.from===sel.to?slashActions(text,sel.from):null;
    if(slash){show('slash',{...sel,triggerFrom:slash.from},slash.actions);return;}
    close();dismissed=null;
  };
  doc.addEventListener('md-panel-host-change', close);
  for(const event of ['md-editor-selection','md-editor-change','md-editor-reset'])doc.addEventListener(event,update);
  on('keydown',event=>{
    if(menu.hidden||menu.style.visibility==='hidden')return;
    if(event.key==='Escape'){dismissed=menu.dataset.key;close();event.preventDefault();return;}
    if(mode==='slash' && ['ArrowLeft','ArrowRight','Enter'].includes(event.key)) {
      if (event.key==='Enter' && index<0) return;
      event.preventDefault(); event.stopPropagation();
      if(event.key==='Enter') activate(menu.children[index].dataset.action);
      else { index=index<0 ? (event.key==='ArrowRight'?0:menu.children.length-1) : (index+(event.key==='ArrowRight'?1:-1)+menu.children.length)%menu.children.length; mark(); }
    }
  },true);
  on('pointerdown',event=>{if(!menu.hidden&&!menu.contains(event.target)){dismissed=menu.dataset.key;close();}});
  let repositionFrame=0,settleFrames=0;
  const measure=()=>{
    repositionFrame=0;
    if(menu.hidden||!range)return;
    place(range);
    if(--settleFrames>0)repositionFrame=(owner().defaultView || window).requestAnimationFrame(measure);
  };
  const reposition=()=>{
    if(menu.hidden)return;
    settleFrames=6;
    if(!repositionFrame)repositionFrame=(owner().defaultView || window).requestAnimationFrame(measure);
  };
  if(hosts){on('scroll',reposition,true);on('resize',reposition);}else{window.addEventListener('scroll',reposition,true);window.addEventListener('resize',reposition);}
  window.visualViewport?.addEventListener('scroll',reposition);window.visualViewport?.addEventListener('resize',reposition);
  if(window.ResizeObserver){
    const scroller=owner().querySelector('.cm-scroller');
    if(scroller)new ResizeObserver(reposition).observe(scroller);
  }
  return {close,update};
}
