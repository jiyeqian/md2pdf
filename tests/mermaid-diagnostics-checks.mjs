import test from 'node:test';
import assert from 'node:assert/strict';
import {renderMermaidDiagrams,normalizeMermaidSource} from '../src/mermaid-diagrams.mjs';

// Deliberately inject sensitive-looking source into every error. Diagnostics must
// stay app-owned; neither text nor stack from an untrusted renderer may leak.
const SECRET='TEST_PRIVATE_SOURCE_20261224';
async function exercise({mode,layout='elk',withGood=false}) {
 const blocks=[{textContent:SECRET,setAttribute(k,v){this[k]=v;}}];
 if(withGood)blocks.push({textContent:'GOOD',setAttribute(k,v){this[k]=v;}});
 const saved={window:globalThis.window,document:globalThis.document};
 let loader;
 const mermaid={
  initialize(){},
  async parse(text){if(mode==='parse'&&text===SECRET)throw Error(SECRET);return {config:{layout:text==='GOOD'?'dagre':layout}};},
  registerLayoutLoaders(list){loader=list[0].loader;},
  async render(_id,text){
   if(text==='GOOD')return {svg:'<svg></svg>'};
   if(layout==='elk'){const m=await loader();return m.render();}
   throw Error(SECRET);
  }
 };
 const elk={name:'elk',async loader(){if(mode==='loader')throw Error(SECRET);return {async render(){if(mode==='elk-render')throw Error(SECRET);return {svg:'<svg></svg>'};}};}};
 globalThis.window={mermaid:mode==='missing'?null:mermaid,md2pdfMermaidElk:[elk]};
 globalThis.document={querySelectorAll(){return blocks;},fonts:{ready:Promise.resolve()}};
 try {
  renderMermaidDiagrams({},0,0,false,normalizeMermaidSource);
  for(let i=0;i<100&&!window.__md2pdfMermaidReady;i++)await new Promise(r=>setTimeout(r,0));
  assert.equal(window.__md2pdfMermaidReady,true);
  return {failures:window.__md2pdfMermaidFailures,blocks};
 } finally {globalThis.window=saved.window;globalThis.document=saved.document;}
}
for(const [name,mode,layout,requested,match] of [
 ['syntax before layout','parse','elk',null,/源码解析失败.*尚未执行布局/],
 ['Mermaid resource unavailable','missing','elk',null,/无法加载本地 Mermaid 渲染资源/],
 ['ELK loader','loader','elk','elk',/无法加载 ELK 布局引擎/],
 ['ELK layout','elk-render','elk','elk',/ELK 无法完成此图的布局计算/],
 ['Dagre render','dagre-render','dagre','dagre',/Dagre.*渲染失败/],
]) test(name,async()=>{
 const {failures,blocks}=await exercise({mode,layout,withGood:mode!=='missing'});
 assert.equal(failures.length,1); assert.equal(failures[0].index,1);
 assert.equal(failures[0].requested,requested); assert.match(failures[0].message,match);
 assert.ok(!JSON.stringify(failures).includes(SECRET));
 if(mode==='parse')assert.doesNotMatch(failures[0].message,/Dagre|dagre|ELK|elk/);
 if(mode!=='missing')assert.equal(blocks[1].innerHTML,'<svg></svg>','later valid graph must continue');
});
