import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {createApp} from '../src/server.mjs';
import {Chrome,findChrome} from '../src/chrome.mjs';
const app=createApp(), temp=await mkdtemp(path.join(os.tmpdir(),'draft-meta-'));
const browser=new Chrome(findChrome(),temp);
try {
 await new Promise(r=>app.server.listen(0,'127.0.0.1',r));await browser.start();
 await browser.send('Page.navigate',{url:'http://127.0.0.1:'+app.server.address().port+'/'});
 const result=await browser.send('Runtime.evaluate',{awaitPromise:true,returnByValue:true,expression:`(async()=>{
 // Isolated real IndexedDB name, no user database access.
 const name='perf-drafts';const factory={open:(_,v)=>indexedDB.open(name,v)};
 const old=await new Promise((resolve,reject)=>{const r=indexedDB.open(name,1);r.onupgradeneeded=()=>{r.result.createObjectStore('drafts',{keyPath:'id'});r.result.createObjectStore('meta')};r.onsuccess=()=>resolve(r.result);r.onerror=()=>reject(r.error)});
 await new Promise((resolve,reject)=>{const t=old.transaction('drafts','readwrite');t.objectStore('drafts').put({id:'legacy',md:'# 旧标题',opts:{},savedAt:1,version:1});t.oncomplete=resolve;t.onabort=reject});old.close();
 const {openDraftStore,DraftConflict}=await import('/draft-store.mjs');const store=await openDraftStore(factory);
 const legacy=(await store.listMetadata())[0];if(legacy.title!=='旧标题'||'md' in legacy)throw Error('migration');
 const body='x'.repeat(20000);for(let i=0;i<1000;i++)await store.save({id:'d'+i,md:'# 文档'+i+'\\n'+body,opts:{}});
 const native=IDBObjectStore.prototype.getAll;let reads=[];IDBObjectStore.prototype.getAll=function(...args){reads.push(this.name);return native.apply(this,args)};
 const measurements=[];for(const count of [100,1000]){const start=performance.now();const all=await store.listMetadata();const records=all.slice(0,count);measurements.push({count,ms:performance.now()-start,serializedBytes:JSON.stringify(records).length,bodyBytes:records.reduce((n,r)=>n+r.bytes,0)});if(records.some(r=>'md'in r||'opts'in r))throw Error('metadata leaks body');}
 IDBObjectStore.prototype.getAll=native;
 const saved=await store.save({id:'legacy',version:1,md:'# 新标题',opts:{}});let conflict=false;
 try{await store.save({id:'legacy',version:1,md:'bad'})}catch(e){conflict=e instanceof DraftConflict}
 if(!conflict)throw Error('lost conflict');
 if((await store.listMetadata()).find(x=>x.id==='legacy').title!=='新标题')throw Error('index mismatch');
 if((await store.get('legacy')).md!=='# 新标题')throw Error('body lost');
 await store.remove([saved]);if((await store.listMetadata()).some(r=>r.id==='legacy'))throw Error('delete mismatch');store.close();
 return {reads,measurements,migration:true,conflict:true};})()`});
 assert.equal(result.exceptionDetails,undefined,result.exceptionDetails?.exception?.description);assert.deepEqual(result.result.value.reads,['summaries','summaries']);console.log(JSON.stringify(result.result.value));
} finally {await browser.stop();await app.close();await rm(temp,{recursive:true,force:true})}
