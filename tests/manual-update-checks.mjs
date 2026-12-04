import test from 'node:test';
import assert from 'node:assert/strict';
import { activateUpdateWorker, bindManualUpdate, waitForInstallation, workerStatus } from '../web/manual-update.mjs';

function fixture({ online = true, status = {ready:true,currentReady:true,current:'new',pinned:'old'}, update = async()=>{}, supported = true, available = true, queryStatus = async()=>status, repair, probeCurrent, registration = {update, active:{state:'activated'}} } = {}) {
  const states = new Map(); let applied = 0, clicked;
  const check = bindManualUpdate({
    window:{navigator:{onLine:online,...(supported ? {serviceWorker:{}} : {})},mdFooterStatus:{set:(key,state)=>states.set(key,state),clear:key=>states.delete(key)}},
    document:{querySelector:()=>({addEventListener:(_,handler)=>{clicked=handler;}})},
    getRegistration:async()=>available ? registration : null, queryStatus, repair, probeCurrent,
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
test('waits for the browser to expose the first worker', async()=>{
  const registration=new EventTarget();
  registration.update=async()=>{};
  const f=fixture({registration});
  const checking=f.check();
  await Promise.resolve();
  await Promise.resolve();
  assert.equal(f.states.get('manual'),'checking');
  registration.active={state:'activated'};
  registration.dispatchEvent(new Event('updatefound'));
  await checking;
  assert.equal(f.applied,1);
});

test('checks the candidate cache independently from the tab cache', async()=>{
  const status={pinnedReady:false,currentReady:true,current:'new',pinned:'old'};
  const healthy=fixture({status});
  await healthy.check();
  assert.equal(healthy.applied,1);
  const missing=fixture({status:{...status,pinnedReady:true,currentReady:false}});
  await missing.check();
  assert.equal(missing.applied,0);
  assert.equal(missing.states.get('manual'),'updateNotReady');
});

test('uses a verified active version without requesting another worker update', async()=>{
  const status={current:'current',pinned:'current',currentReady:true};
  const worker={state:'activated'};
  for (const current of [true,false]) {
    let updates=0;
    const f=fixture({
      update:async()=>{ updates++; }, status:{...status,pinnedReady:true},
      probeCurrent:async()=>current ? {worker,status} : null,
    });
    await f.check();
    assert.equal(updates,current ? 0 : 1);
    assert.equal(f.states.get('manual'),'latest');
  }
});

test('repairs a missing candidate within the same check', async()=>{
  const status={pinnedReady:true,currentReady:false,current:'new',pinned:'old'};
  let repairs=0;
  const recovered=fixture({status,repair:async()=>{
    repairs++;
    return {...status,currentReady:true};
  }});
  await recovered.check();
  assert.equal(repairs,1);
  assert.equal(recovered.applied,1);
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
