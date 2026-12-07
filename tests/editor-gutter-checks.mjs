import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import vm from 'node:vm';
const source = readFileSync(new URL('../web/editor-gutter.js', import.meta.url), 'utf8');
const context = vm.createContext({});
vm.runInContext(source, context);
const { resolveVisible } = context.mdEditorGutterHelpers;
test('gutter stays hidden until the user chooses to show it', () => {
  assert.equal(resolveVisible(null), false);
  assert.equal(resolveVisible('invalid'), false);
  assert.equal(resolveVisible('hidden'), false);
  assert.equal(resolveVisible('shown'), true);
});

test('footer toggle updates accessibility and saves the chosen visibility', () => {
  let click, hidden = false, saved;
  const attributes = {};
  const button = {append(){},setAttribute(key,value){attributes[key]=value;},addEventListener(type,handler){if(type==='click')click=handler;}};
  const panel = {querySelector:() => ({prepend(){}}),classList:{toggle:(name,value)=>hidden=value}};
  const context = vm.createContext({
    mdUi:{icon:()=>({})},
    document:{querySelector:()=>panel,createElement:()=>button,addEventListener(){}},
    localStorage:{getItem:()=>null,setItem:(key,value)=>saved=value},
  });
  vm.runInContext(source, context);
  assert.equal(hidden, true);
  assert.equal(attributes['aria-label'],'显示行号');
  click();
  assert.equal(hidden, false);
  assert.equal(attributes['aria-pressed'],'true');
  assert.equal(attributes['aria-label'],'隐藏行号');
  assert.equal(saved,'shown');
  click();
  assert.equal(hidden, true);
  assert.equal(attributes['aria-pressed'],'false');
  assert.equal(saved,'hidden');
});
