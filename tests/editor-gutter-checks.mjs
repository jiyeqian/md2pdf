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

test('footer toggle stays aligned with the open button across visibility changes', () => {
  let click, hidden = false, frame;
  const style = {};
  const button = {append(){},style:{setProperty:(key,value) => style[key] = value}, setAttribute(){}, addEventListener(type, handler){if(type === 'click') click = handler;}};
  const footer = {prepend(){}, getBoundingClientRect:() => ({left:10})};
  const openButton = {closest:() => null, getBoundingClientRect:() => ({left:20, width:28})};
  const panel = {querySelector:selector => selector === '.editor-footer' ? footer : selector.includes('打开 Markdown') ? openButton : null, classList:{toggle:(name,value) => hidden = value}};
  const context = vm.createContext({mdUi:{icon:()=>({})},document:{querySelector:() => panel, createElement:() => button, addEventListener(){}}, matchMedia:() => ({matches:false, addEventListener(){}}), localStorage:{getItem:() => null, setItem(){}}, ResizeObserver:class{observe(){} unobserve(){}}, MutationObserver:class{observe(){}}, requestAnimationFrame:callback => {frame = callback; return 1;}, addEventListener(){}});
  vm.runInContext(source, context);
  frame();
  assert.equal(style['--gutter-button-slot'], '48px');
  assert.equal(hidden, true);
  click(); frame();
  assert.equal(hidden, false);
  assert.equal(style['--gutter-button-slot'], '48px');
  frame();
  assert.equal(style['--gutter-button-slot'], '48px');
  click(); frame();
  assert.equal(hidden, true);
  assert.equal(style['--gutter-button-slot'], '48px');
  click(); frame();
  assert.equal(style['--gutter-button-slot'], '48px');
});
