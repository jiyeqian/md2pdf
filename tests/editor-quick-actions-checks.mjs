import test from 'node:test';
import assert from 'node:assert/strict';
import {selectionActions,transformSelection,isProtected,slashActions} from '../web/editor-quick-actions.mjs';
function edit(text,from,to,action) {const c=transformSelection(text,from,to,action);return {text:text.slice(0,c.from)+c.text+text.slice(c.to),from:c.anchor,to:c.head};}
test('single source line offers character actions, newline offers blocks',()=>{assert.deepEqual(selectionActions('a b',0,3),['link','bold','italic','strike']);assert.deepEqual(selectionActions('a\nb',0,3),['ul','ol','task-list','quote']);});
test('character actions retain original selection and toggle surrounding markers',()=>{for(const a of ['bold','italic','strike','link']){const first=edit('one two',0,3,a);assert.equal(first.text.slice(first.from,first.to),'one');assert.equal(edit(first.text,first.from,first.to,a).text,'one two');}});
test('block conversion preserves indentation and does not stack list markers',()=>{const input='  - a\n  - b';const out=edit(input,4,input.length,'ol');assert.equal(out.text,'  1. a\n  2. b');assert.equal(out.text.slice(out.from,out.to),'a\n  2. b');assert.equal(edit(out.text,out.from,out.to,'ol').text,'  a\n  b');});
test('selection ending at next line start excludes that line',()=>{const out=edit('a\nb\nc',0,4,'ul');assert.equal(out.text,'- a\n- b\nc');assert.equal(out.text.slice(out.from,out.to),'a\n- b\n');});
test('mixed blocks are normalized and one-line source does not offer block edits',()=>{assert.equal(edit('- a\nb',0,5,'ul').text,'- a\n- b');assert.equal(transformSelection('a',0,1,'ul'),null);});
test('protected regions suppress actions, including crossed and unclosed fences',()=>{for(const input of ['---\ntitle: a\n---\nx','```js\nx\n```\ny','$$\nx\n$$\ny','~~~\nx']){assert.equal(isProtected(input,1),true);assert.deepEqual(selectionActions(input,0,input.length),[]);}assert.equal(isProtected('x\n```\na\n```\ny',0),false);});

test('slash commands use scoped triggers and exact replacement spans',()=>{
  for(const text of ['/r','  /r']) assert.deepEqual(slashActions(text,text.length),{from:text.length-2,actions:['table','image','image-link','figure']});
  for(const text of ['/b','正文/b','正文/b后续']) {const pos=text.indexOf('/b')+2;assert.deepEqual(slashActions(text,pos),{from:pos-2,actions:['footnote','bibliography','doi']});}
  for(const text of ['正文/r','/m','/more','/book','```\n/b','---\n/b\n---','$$\n/m\n$$']) assert.equal(slashActions(text,text.includes('\n')?text.indexOf('/')+2:text.length),null);
});

test('symmetric icon commands distinguish insertions and existing-target references',()=>{
 for(const [text,actions] of [['/',['codeblock']],['/e',['formula']],['\\r',['ref']],['正文\\e',['eqref']],['正文\\b',['noteref']]]) assert.deepEqual(slashActions(text,text.length)?.actions,actions);
 for(const text of ['正文/e','正文/','\\book','\\ref{','---\n\\b\n---','---\n\\b','```\n\\r']) assert.equal(slashActions(text,text.includes('\n')?text.indexOf('\\')+2:text.length),null);
});


test('task lists normalize plain, unordered and ordered lines without duplicate markers',()=>{
  const input='  plain\n  - item\n\t2. numbered\n  - [x] completed';
  const out=edit(input,2,input.length,'task-list');
  assert.equal(out.text,'  - [ ] plain\n  - [ ] item\n\t- [ ] numbered\n  - [ ] completed');
  assert.equal(out.text.slice(out.from,out.to),'plain\n  - [ ] item\n\t- [ ] numbered\n  - [ ] completed');
  assert.equal(edit(out.text,out.from,out.to,'task-list').text,'  plain\n  item\n\tnumbered\n  completed');
});
test('existing task markers toggle off regardless of bullet or checked state',()=>{
  const input='  * [X] one\n\t+ [ ] two\n  3. [x] three';
  assert.equal(edit(input,8,input.length,'task-list').text,'  one\n\ttwo\n  three');
  assert.equal(transformSelection('one',0,3,'task-list'),null);
});
test('converting tasks to other lists removes the checkbox and retains selected content',()=>{
  for(const [action,expected] of [['ul','- one\n- two'],['ol','1. one\n2. two'],['quote','> one\n> two']]){
    const input='- [x] one\n- [ ] two';
    const out=edit(input,6,input.length,action);
    assert.equal(out.text,expected);
    assert.equal(out.text.slice(out.from,out.to),expected.slice(expected.indexOf('one')));
  }
});
test('task conversion excludes an unselected next line and maps trailing newline',()=>{
  const input='one\ntwo\nthree';
  const out=edit(input,0,8,'task-list');
  assert.equal(out.text,'- [ ] one\n- [ ] two\nthree');
  assert.equal(out.text.slice(out.from,out.to),'one\n- [ ] two\n');
});

test('spaced and empty task items are recognized when converting or toggling',()=>{
  const input='-   [x] one\n- [ ]';
  assert.equal(edit(input,0,input.length,'ul').text,'- one\n- ');
  assert.equal(edit(input,0,input.length,'task-list').text,'one\n');
});

test('preview-generated inline tags toggle off while new formatting remains Markdown',()=>{
  for (const [action,tag,mark] of [['bold','strong','**'],['italic','em','*'],['strike','del','~~']]) {
    const source=`before <${tag}>text</${tag}> after`;
    const start=source.indexOf('text'), end=start+4;
    const content=edit(source,start,end,action);
    assert.equal(content.text,'before text after');
    assert.equal(content.text.slice(content.from,content.to),'text');
    const all=edit(source,start-tag.length-2,end+tag.length+3,action);
    assert.equal(all.text,'before text after');
    assert.equal(all.text.slice(all.from,all.to),'text');
    assert.equal(edit('text',0,4,action).text,`${mark}text${mark}`);
    const attributed=`<${tag} class="x">text</${tag}>`;
    const pos=attributed.indexOf('text');
    assert.equal(transformSelection(attributed,pos,pos+4,action),null);
  }
});

test('partial and mixed preview tags toggle while preserving other inline styles',()=>{
  for (const [action,tag] of [['bold','strong'],['italic','em'],['strike','del']]) {
    const source=`<${tag}>abcde</${tag}>`, pos=source.indexOf('bcd');
    const out=edit(source,pos,pos+3,action);
    assert.equal(out.text,`<${tag}>a</${tag}>bcd<${tag}>e</${tag}>`);
    assert.equal(out.text.slice(out.from,out.to),'bcd');
    const mixed=`<${tag}>ab</${tag}>cd`, begin=mixed.indexOf('b'), end=mixed.lastIndexOf('d')+1;
    assert.equal(edit(mixed,begin,end,action).text,`<${tag}>abcd</${tag}>`);
  }
  const nested='<strong>a<em>bcd</em>e</strong>', pos=nested.indexOf('bcd');
  assert.equal(edit(nested,pos,pos+3,'bold').text,'<strong>a</strong><em>bcd</em><strong>e</strong>');
  const unsafe='<strong>a **b** c</strong>', at=unsafe.indexOf('b');
  assert.equal(transformSelection(unsafe,at,at+1,'bold'),null);
});

test('unformatted selection on a line with preview tags gets Markdown markers',()=>{
  for (const [action,tag,mark] of [['bold','strong','**'],['italic','em','*'],['strike','del','~~']]) {
    const source=`<${tag}>a</${tag}> xyz`, start=source.indexOf('xyz');
    const out=edit(source,start,start+3,action);
    assert.equal(out.text,`<${tag}>a</${tag}> ${mark}xyz${mark}`);
    assert.equal(out.text.slice(out.from,out.to),'xyz');
  }
});

test('selected image destinations suppress the formatting popup without changing ordinary links',()=>{
  for(const url of ['https://md2pdf.qianjiye.de/icons/app-180.png','https://example.org/other.png']) {
    const text='![网络图片 {#fig:image-1}]('+url+')', from=text.indexOf('https://');
    assert.deepEqual(selectionActions(text,from,text.length-1),[]);
    assert.equal(selectionActions(text.slice(1),from-1,text.length-2)[0],'link');
  }
});
