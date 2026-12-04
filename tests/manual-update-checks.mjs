import test from 'node:test';
import assert from 'node:assert/strict';
import { activateUpdateWorker, bindManualUpdate, waitForInstallation, workerStatus } from '../web/manual-update.mjs';

function fixture({ online = true, status = {ready:true,current:'new',pinned:'old'}, update = async()=>{}, supported = true, available = true, queryStatus = async()=>status } = {}) {
  const states = new Map(); let applied = 0, clicked;
  const registration = {update, active:{state:'activated'}};
  const check = bindManualUpdate({
    window:{navigator:{onLine:online,...(supported ? {serviceWorker:{}} : {})},mdFooterStatus:{set:(key,state)=>states.set(key,state),clear:key=>states.delete(key)}},
    document:{querySelector:()=>({addEventListener:(_,handler)=>{clicked=handler;}})},
    getRegistration:async()=>available ? registration : null, queryStatus,
    applyUpdate:async()=>{applied++;},
  });
  return {check,states,get applied(){return applied;},get clicked(){return clicked;}};
}
test('manual update applies a ready newer release once despite repeated clicks', async()=>{
  let release;
  const f=fixture({update:()=>new Promise(resolve=>{release=resolve;})});
  const first=f.check();
  await Promise.resolve();
  await f.check();
  assert.equal(f.states.get('manual'),'checking');
  release(); await first;
  assert.equal(f.applied,1);
});
test('failed checks preserve the page and identify the failed stage', async()=>{
  const cases = [
    [{online:false}, 'updateOffline'],
    [{supported:false}, 'updateUnsupported'],
    [{available:false}, 'updateUnavailable'],
    [{update:async()=>{ throw Error('request rejected'); }}, 'updateRequest'],
    [{status:{ready:false,current:'new',pinned:'old'}}, 'updateNotReady'],
    [{status:{ready:true}}, 'updateState'],
    [{queryStatus:()=>workerStatus({postMessage(){}}, 'APP_STATUS', 5)}, 'updateQueryTimeout'],
  ];
  for (const [options, reason] of cases) {
    const f=fixture(options);
    await f.check();
    assert.equal(f.applied,0);
    assert.equal(f.states.get('manual'),reason);
  }
});
test('installation waits for complete assets and rejects a failed or timed-out worker',async()=>{
  const worker=new EventTarget();worker.state='installing';
  let finished=false;
  const pending=waitForInstallation(worker).then(()=>{finished=true;});
  await Promise.resolve();assert.equal(finished,false);
  worker.state='installed';worker.dispatchEvent(new Event('statechange'));
  await pending;assert.equal(finished,true);
  worker.state='redundant';await assert.rejects(waitForInstallation(worker),/失败/);
  worker.state='installing';await assert.rejects(waitForInstallation(worker,5),/超时/);
});
test('activation waits for the new controller and reports timeout', async()=>{
  const workers=new EventTarget();
  const worker={postMessage:message=>assert.deepEqual(message,{type:'APP_ACTIVATE'})};
  const activation=activateUpdateWorker(workers,worker);
  workers.controller={};
  workers.dispatchEvent(new Event('controllerchange'));
  let switched=false;
  activation.then(()=>{switched=true;});
  await Promise.resolve();
  assert.equal(switched,false);
  workers.controller=worker;
  workers.dispatchEvent(new Event('controllerchange'));
  await activation;
  assert.equal(switched,true);
  await assert.rejects(activateUpdateWorker(workers,{postMessage(){}},5),/超时/);
});
