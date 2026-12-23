// Functional allowlist checks with inert data: no executable payload, real external URL or private file.
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {Chrome,findChrome} from '../src/chrome.mjs';
import {validateDotSource,sanitizeDotSvg} from '../src/dot-diagrams.mjs';
const noFiles='DOT 不支持读取图片或外部文件。';
for(const value of ['image="synthetic-missing.png"','imagepath="/nonexistent-fixture"','shapefile="missing.shape"','fontpath="/synthetic-no-fonts"','label=<<TABLE><TR><TD><IMG SRC="absent.png"/></TD></TR></TABLE>>'])
 assert.equal(validateDotSource('digraph { A ['+value+']; }'),noFiles);
assert.equal(validateDotSource('digraph { A [label="image is a word"]; A -> B; }'),null);
assert.ok(validateDotSource(' '.repeat(32*1024+1)));assert.ok(validateDotSource('digraph { A [label="'+'汉'.repeat(11000)+'"]; }')?.includes('32 KiB'));assert.ok(validateDotSource('digraph { '+'A -> B; '.repeat(501)+'}'));
const src='<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100"><defs><linearGradient id="shade"><stop offset="0" stop-color="red"/></linearGradient></defs><g class="node extra"><title>A</title><rect width="40" height="20" fill="url(#shade)" onclick="" data-unrecognized="1"/><a href="https://example.invalid/guide"><text x="2" y="16">安全文字</text></a><image/><foreignObject/><script type="application/json">{"inert":true}</script></g></svg>';
const tmp=await mkdtemp(join(tmpdir(),'md2pdf-dot-safe-svg-')),c=new Chrome(findChrome(),tmp);
try{
 await c.start();const p=await c.send('Runtime.evaluate',{returnByValue:true,expression:'('+function(sanitize,src){
   const a=sanitize(src,1),b=sanitize(src,2),bad=sanitize('<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 0 0"/>',3);
   function check(svg){const rect=svg.querySelector('rect'),id=svg.querySelector('linearGradient').id;return {id,paint:rect.getAttribute('fill'),unknown:rect.hasAttribute('data-unrecognized'),extraClass:svg.querySelector('g').getAttribute('class'),risky:svg.querySelectorAll('script,foreignObject,image,a,[onclick]').length,text:svg.querySelector('text').textContent};}
   return {one:check(a),two:check(b),bad:bad===null};
 }.toString()+')('+sanitizeDotSvg.toString()+','+JSON.stringify(src)+')'});
 assert.equal(p.exceptionDetails,undefined,p.exceptionDetails?.exception?.description);const {one,two,bad}=p.result.value;
 for(const g of [one,two]){assert.equal(g.risky,0);assert.equal(g.unknown,false);assert.equal(g.extraClass,'node');assert.equal(g.text,'安全文字');assert.equal(g.paint,'url(#'+g.id+')');}
 assert.notEqual(one.id,two.id);assert.ok(bad);console.log('PASS: blocked file/image declarations and size limits; rebuilt inert SVG by allowlist; preserved geometry, text and isolated fragment refs');
}finally{await c.stop();await rm(tmp,{recursive:true,force:true});}
