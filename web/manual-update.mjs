import { createCacheReadinessGate } from './cache-readiness.mjs';

class UpdateCheckError extends Error {
  constructor(reason, message) {
    super(message);
    this.reason = reason;
  }
}

// A manual update must wait for the complete, hash-checked worker installation.
export function waitForInstallation(worker, timeout = 120000, activation = false) {
  const ready = () => worker?.state === 'activated' || (!activation && worker?.state === 'installed');
  if (!worker || ready()) return Promise.resolve();
  return new Promise((resolve, reject) => {
    const finish = error => {
      clearTimeout(timer);
      worker.removeEventListener('statechange', changed);
      error ? reject(error) : resolve();
    };
    const changed = () => {
      if (worker.state === 'redundant') finish(new UpdateCheckError('updateInstall', '新版资源安装失败'));
      else if (ready()) finish();
    };
    const timer = setTimeout(() => finish(new UpdateCheckError('updateInstallTimeout', '新版资源安装超时')), timeout);
    worker.addEventListener('statechange', changed);
    changed();
  });
}

function waitForCandidate(registration, timeout = 3000) {
  const candidate = () => registration.installing || registration.waiting || registration.active;
  const worker = candidate();
  if (worker) return Promise.resolve(worker);
  return new Promise((resolve, reject) => {
    function finish(error, worker) {
      clearTimeout(timer);
      registration.removeEventListener('updatefound', changed);
      if (error) reject(error);
      else resolve(worker);
    }
    function changed() {
      const worker = candidate();
      if (worker) finish(null, worker);
    }
    const timer = setTimeout(() => finish(new UpdateCheckError('updateUnavailable')), timeout);
    registration.addEventListener('updatefound', changed);
    changed();
  });
}

export function workerStatus(worker, type, timeout = 10000) {
  return new Promise((resolve, reject) => {
    const channel = new MessageChannel();
    const finish = (error, value) => {
      clearTimeout(timer);
      channel.port1.close(); channel.port2.close();
      error ? reject(error) : resolve(value);
    };
    const timer = setTimeout(() => finish(new UpdateCheckError('updateQueryTimeout', '版本状态获取超时')), timeout);
    channel.port1.onmessage = event => finish(null, event.data);
    try { worker.postMessage({type}, [channel.port2]); }
    catch (error) { finish(error); }
  });
}

export function activateUpdateWorker(workers, worker, timeout = 10000) {
  if (workers.controller === worker) return Promise.resolve();
  return new Promise((resolve, reject) => {
    function finish(error) {
      clearTimeout(timer);
      workers.removeEventListener('controllerchange', changed);
      if (error) reject(error);
      else resolve();
    }
    function changed() {
      if (workers.controller === worker) finish();
    }
    const timer = setTimeout(() => finish(new Error('等待新版接管超时')), timeout);
    workers.addEventListener('controllerchange', changed);
    try { worker.postMessage({type:'APP_ACTIVATE'}); }
    catch (error) { finish(error); }
  });
}

export function versionStatus(data) {
  const current = data?.current ?? data?.cache;
  const pinned = data?.pinned;
  const pinnedReady = data?.pinnedReady ?? data?.ready;
  if (typeof pinnedReady !== 'boolean' || typeof current !== 'string' || !current
    || typeof pinned !== 'string' || !pinned) throw new UpdateCheckError('updateState');
  // A supported older worker could only report the tab's pinned version.
  const currentReady = data.currentReady ?? (current === pinned && pinnedReady);
  if (typeof currentReady !== 'boolean') throw new UpdateCheckError('updateState');
  return {current, pinned, pinnedReady, currentReady, version:data.version};
}

export function bindManualUpdate({ getRegistration, statusType, applyUpdate, updateRegistration = registration => registration.update(),
  repair, installationIssue, onStatus, probeCurrent,
  window: win = window, document: doc = document, queryStatus = workerStatus, activation = false }) {
  const footer = win.mdFooterStatus;
  let busy = false, noticeTimer;
  async function check() {
    if (busy) return;
    busy = true;
    clearTimeout(noticeTimer);
    footer.set('manual', 'checking');
    let phase = 'updateUnavailable', candidate;
    try {
      if (!win.navigator.onLine) throw new UpdateCheckError('updateOffline');
      if (win.isSecureContext === false || !('serviceWorker' in win.navigator)) throw new UpdateCheckError('updateUnsupported');
      const registration = await getRegistration();
      if (!registration) throw new UpdateCheckError('updateUnavailable');
      phase = 'updateRequest';
      const probe = await probeCurrent?.(registration);
      let status = probe?.status;
      if (probe) candidate = probe.worker;
      else {
        await updateRegistration(registration);
        phase = 'updateInstall';
        candidate = await waitForCandidate(registration);
        await waitForInstallation(candidate, 120000, activation || (!registration.active && !registration.waiting));
        phase = 'updateState';
        status = versionStatus(await queryStatus(candidate, statusType));
      }
      if (!status.currentReady && repair) status = await repair(candidate);
      if (!status.currentReady) throw new UpdateCheckError('updateNotReady');
      onStatus?.(status);
      footer.clear('check');
      if (registration.waiting || status.current !== status.pinned) {
        footer.clear('manual');
        phase = 'updateSwitch';
        await applyUpdate();
      } else {
        footer.set('manual', 'latest');
        noticeTimer = setTimeout(() => footer.clear('manual'), 3000);
      }
    } catch (error) {
      const reason = error instanceof UpdateCheckError ? error.reason : phase;
      footer.set('manual', reason, reason === 'updateSwitch' ? applyUpdate : check, error.issue ?? installationIssue?.(candidate));
    }
    finally { busy = false; }
  }
  const control = doc.querySelector('#app-version');
  if (control) {
    control.disabled = false;
    control.title = '检查并更新';
    control.addEventListener('click', check);
  }
  return check;
}


// Both deployments use the same registration, checking and cache-repair flow.
export function bindAppUpdates({ script, scope, statusType, activation }) {
  const footer = window.mdFooterStatus;
  const workers = navigator.serviceWorker;
  const issues = new WeakMap();
  const repairs = new WeakMap();
  let registration, registering, checking, preparing, observing;
  const retryPrepare = () => prepare(true);
  const applyUpdate = () => footer.saveAndUpdate(async () => {
    if (registration.waiting) await activateUpdateWorker(workers, registration.waiting);
    location.reload();
  });

  function report(status) {
    window.dispatchEvent(new CustomEvent('md2pdf-offline-ready', {detail:{ready:status.pinnedReady}}));
    if (status.currentReady && (registration?.waiting || status.current !== status.pinned)) {
      footer.set('update','update',applyUpdate);
    } else {
      footer.clear('update');
    }
    if (status.pinnedReady || status.currentReady) footer.clear('cache');
  }

  function repair(worker) {
    if (!repairs.has(worker)) {
      repairs.set(worker, workerStatus(worker, 'APP_PREPARE', 120000).then(data => {
        if (data?.type === 'APP_ERROR') {
          const error = new UpdateCheckError('updateInstall');
          error.issue = data.issue;
          throw error;
        }
        return versionStatus(data);
      }).finally(() => repairs.delete(worker)));
    }
    return repairs.get(worker);
  }

  async function observe() {
    if (!workers.controller) return;
    observing ??= (async () => {
      const worker = workers.controller;
      let status = versionStatus(await workerStatus(worker, statusType));
      if (!status.currentReady) status = await repair(worker);
      if (workers.controller !== worker) return;
      report(status);
      if (!status.currentReady && !status.pinnedReady) footer.set('cache','retry',retryPrepare);
    })().catch(error => footer.set('cache','retry',retryPrepare,error.issue))
      .finally(() => { observing = null; });
    return observing;
  }

  function watch(worker) {
    if (!worker) return;
    function changed() {
      if (worker.state === 'installed' && registration.waiting) footer.set('update','update',applyUpdate);
      if (worker.state === 'activated' || worker.state === 'redundant') worker.removeEventListener('statechange', changed);
      if (worker.state === 'activated') observe();
      if (worker.state === 'redundant') footer.set('cache','retry',retryPrepare,issues.get(worker));
    }
    worker.addEventListener('statechange', changed);
    changed();
  }

  function getRegistration() {
    if (registration) return Promise.resolve(registration);
    registering ??= workers.register(script, {scope,updateViaCache:'none'}).then(value => {
      registration = value;
      registration.addEventListener('updatefound', () => watch(registration.installing));
      watch(registration.installing);
      if (registration.waiting) footer.set('update','update',applyUpdate);
      return value;
    }).finally(() => { registering = null; });
    return registering;
  }

  function updateRegistration(value) {
    if (checking) return checking;
    if (value.installing) return Promise.resolve();
    checking = value.update().finally(() => { checking = null; });
    return checking;
  }

  async function probeCurrent(value) {
    const worker = value.active;
    if (!worker || workers.controller !== worker || value.waiting || value.installing) return null;
    try {
      // Compare the built worker fingerprint, which also changes for same-version asset edits.
      const [data, source] = await Promise.all([
        workerStatus(worker, statusType, 800),
        fetch(script, {cache:'no-store', redirect:'error', signal:AbortSignal.timeout(800)}).then(response =>
          response.ok ? response.text() : ''),
      ]);
      const status = versionStatus(data);
      const version = source.match(/^const (?:APP_)?VERSION="([0-9a-f]{20})";/m)?.[1];
      if (version && version === status.version && value.active === worker && !value.waiting && !value.installing) {
        return {worker,status};
      }
    } catch { /* Let the browser perform its normal update check if the probe cannot verify the version. */ }
    return null;
  }

  function prepare(retry = false) {
    if (!window.isSecureContext || !workers) {
      footer.set('cache','unsupported');
      return;
    }
    preparing ??= (async () => {
      footer.set('cache','preparing');
      const value = await getRegistration();
      if (retry || (!value.installing && !value.waiting && !value.active)) await updateRegistration(value);
      await observe();
    })().catch(error => footer.set('cache','retry',retryPrepare,error.issue))
      .finally(() => { preparing = null; });
    return preparing;
  }

  async function checkBackground() {
    if (!navigator.onLine || !registration) return;
    try {
      await updateRegistration(registration);
      footer.clear('check');
      await observe();
    } catch { footer.set('check','updateRequest',checkBackground); }
  }

  workers?.addEventListener('message', event => {
    if (event.data?.type === 'APP_ERROR' && event.source) issues.set(event.source,event.data.issue);
  });
  workers?.addEventListener('controllerchange', async () => {
    await observing;
    await observe();
  });
  window.addEventListener('online', checkBackground);
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'visible') checkBackground();
  });
  createCacheReadinessGate({window,document,start:prepare});
  bindManualUpdate({
    getRegistration, statusType, applyUpdate, updateRegistration, repair, activation, probeCurrent,
    installationIssue:worker => issues.get(worker), onStatus:report,
  });
}
