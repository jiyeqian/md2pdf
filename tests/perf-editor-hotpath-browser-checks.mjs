import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {Chrome,findChrome} from '../src/chrome.mjs';

for(const url of process.argv.slice(2)){
 const tmp=await mkdtemp(path.join(os.tmpdir(),'md2pdf-hotpath-'));
 const b=new Chrome(findChrome(),tmp);
 try {
  await b.start();
  await b.send('Page.navigate',{url});
  const evaluate=async expression=>{const r=await b.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});assert.equal(r.exceptionDetails,undefined,r.exceptionDetails?.exception?.description);return r.result.value;};
  for(let n=0;n<300&&!await evaluate('Boolean(window.mdEditor&&window.__MD2PDF_APP_READY__)');n++)await new Promise(r=>setTimeout(r,50));
  assert.ok(await evaluate('Boolean(window.mdEditor&&window.__MD2PDF_APP_READY__)'));
  const results=await evaluate(String.raw`(async()=>{
   const md='# 记录\n\n'+('ordinary content for an offline local draft.\n'.repeat(14500));
   mdEditor.setValue(md);
   await window.mdDrafts.flush();
   const original=JSON.stringify, measurements=[];
   let signature=0, mirror=0;
   JSON.stringify=function(value,...rest){
    if(Array.isArray(value) && typeof value[0]==='string' && value[0].length>500000) signature++;
    if(value && typeof value.md==='string' && value.md.length>500000 && Object.hasOwn(value,'dirty')) mirror++;
    return original.call(this,value,...rest);
   };
   try{
    for(let sample=0;sample<5;sample++){
      signature=mirror=0;const t=performance.now();
      for(let i=0;i<20;i++){
        const at=mdEditor.getValue().length;
        mdEditor.applyEdit(at,at,'x',at+1);
      }
      measurements.push({syncMs:performance.now()-t,signature,mirror});
      await window.mdDrafts.flush();
    }
   }finally{JSON.stringify=original;}
   return {chars:md.length,actual:mdEditor.getValue().length,measurements};
  })()`);
  assert.equal(results.actual,results.chars+100);
  console.log(JSON.stringify({url,...results}));
 } finally {await b.stop();await rm(tmp,{recursive:true,force:true});}
}
