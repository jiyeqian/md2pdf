// Two tabs inheriting one reserved snapshot must not fork it on replay.
import assert from 'node:assert/strict';
import { mkdtemp,rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createApp } from '../src/server.mjs';
import { buildStatic } from '../src/static-build.mjs';
import { startStaticServer } from '../src/static-server.mjs';
import { Chrome, findChrome } from '../src/chrome.mjs';
const temp=await mkdtemp(path.join(os.tmpdir(),'md2pdf-m13-replay-chrome-'));
const app=createApp();
let staticServer;
const errors=[];
async function check(kind,port){
  const chrome=new Chrome(findChrome(),temp);
  await chrome.start();
  const url='http://127.0.0.1:'+port+'/icons/app-180.png';
  const evalIn=async(expression,userGesture=false)=>{
    const x=await chrome.send('Runtime.evaluate',{expression:'(async()=>('+expression+'))()',awaitPromise:true,returnByValue:true,userGesture});
    assert.ok(!x.exceptionDetails,x.exceptionDetails?.exception?.description);
    return x.result.value;
  };
  async function wait(exp){ for(let i=0;i<120;i++){if(await evalIn(exp))return; await new Promise(r=>setTimeout(r,30));}throw Error(exp);}
  try {
    await chrome.send('Page.navigate',{url});
    await wait('location.href==='+JSON.stringify(url));
    async function seed(){
      const {openDraftStore}=await import('/draft-store.mjs');
      window.db=await openDraftStore();
      window.row={id:'m13-same-replay',version:0,filename:'replay.md',md:'# XYZ',opts:{},templateId:'',previewType:''};
      await db.save(row,{activate:false,reserveFresh:true,reservationStamp:'initial'});
      sessionStorage.setItem('proof',JSON.stringify({...row,id:undefined,version:undefined,md:'# XYZ MID',detached:true,dirty:true,fresh:true,recoveryId:row.id,reservationBase:'initial',reservationStamp:'shared-mid'}));
      window.releases=[]; window.hits=0;
    }
    await evalIn('('+seed+')()');
    assert.ok(await evalIn('!!(window.first=open("about:blank","_blank"))',true));
    assert.ok(await evalIn('!!(window.second=open("about:blank","_blank"))',true));
    await evalIn('void(first.location.href=second.location.href=location.href)');
    await wait('first.location.href===location.href && second.location.href===location.href && first.document.readyState==="complete" && second.document.readyState==="complete"');
    async function launch(){
      const txs=new WeakSet(), desc=Object.getOwnPropertyDescriptor(IDBTransaction.prototype,'oncomplete');
      const get=IDBObjectStore.prototype.get;
      IDBObjectStore.prototype.get=function(key){if(this.name==='drafts'&&key===opener.row.id&&this.transaction.mode==='readonly')txs.add(this.transaction);return get.call(this,key);};
      Object.defineProperty(IDBTransaction.prototype,'oncomplete',{...desc,set(handler){
        desc.set.call(this,function(event){
          if(!txs.has(this))return handler.call(this,event);
          opener.hits++;opener.releases.push(()=>handler.call(this,event));
        });
      }});
      const {initializeLocalDrafts}=await import('/local-drafts.mjs');
      const legacy=JSON.parse(sessionStorage.getItem('proof'));
      window.work=initializeLocalDrafts({capture:()=>legacy,apply:()=>{},mirror:()=>true,legacy,report:()=>{},newReservationStamp:()=>Math.random().toString()}).finally(()=>window.finished=true);
    }
    await evalIn('(()=>{for(const win of [first,second]) { const script=win.document.createElement("script");script.textContent='+JSON.stringify('('+launch+')()')+';win.document.body.append(script);} })()');
    await wait('hits===2');
    const before=await evalIn('db.list()');assert.equal(before.length,1);assert.equal(before[0].version,1);
    await evalIn('void(releases.splice(0).forEach(f=>f()))');
    await wait('releases.length>0 || (first.finished && second.finished)');
    await evalIn('void(releases.splice(0).forEach(f=>f()))');
    const actual=await evalIn('Promise.all([first.work,second.work]).then(async ([a,b])=>({ids:[a.restored.id,b.restored.id],rows:(await db.list()).map(r=>[r.id,r.md,r.version])}))');
    console.log(kind,JSON.stringify(actual));
    assert.deepEqual(actual,{ids:['m13-same-replay','m13-same-replay'],rows:[['m13-same-replay','# XYZ MID',2]]});
  } finally {await chrome.stop();}
}
try{
  await new Promise(r=>app.server.listen(0,'127.0.0.1',r));
  staticServer=await startStaticServer({directory:(await buildStatic()).directory,port:0});
  for (const [kind,port] of [['server',app.server.address().port],['static',staticServer.address().port]]){
    try{await check(kind,port);}catch(e){errors.push(kind);console.error(kind,e.stack);}
  }
  assert.deepEqual(errors,[]);
}finally{
  await app.close();if(staticServer)await new Promise(r=>staticServer.close(r));await rm(temp,{recursive:true,force:true});
}
