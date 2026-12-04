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

export function bindManualUpdate({ getRegistration, statusType, applyUpdate,
  window: win = window, document: doc = document, queryStatus = workerStatus, activation = false }) {
  const footer = win.mdFooterStatus;
  let busy = false, noticeTimer;
  async function check() {
    if (busy) return;
    busy = true;
    clearTimeout(noticeTimer);
    footer.set('manual', 'checking');
    let phase = 'updateUnavailable';
    try {
      if (!win.navigator.onLine) throw new UpdateCheckError('updateOffline');
      if (win.isSecureContext === false || !('serviceWorker' in win.navigator)) throw new UpdateCheckError('updateUnsupported');
      const registration = await getRegistration();
      if (!registration) throw new UpdateCheckError('updateUnavailable');
      phase = 'updateRequest';
      await registration.update();
      phase = 'updateInstall';
      await waitForInstallation(registration.installing || registration.waiting || registration.active, 120000, activation);
      const worker = registration.waiting || registration.active;
      if (!worker) throw new UpdateCheckError('updateNotReady');
      phase = 'updateState';
      const data = await queryStatus(worker, statusType);
      const current = data?.current ?? data?.cache;
      if (typeof data?.ready !== 'boolean' || typeof current !== 'string' || !current
        || typeof data.pinned !== 'string' || !data.pinned) throw new UpdateCheckError('updateState');
      if (!data.ready) throw new UpdateCheckError('updateNotReady');
      footer.clear('check');
      if (registration.waiting || current !== data.pinned) {
        footer.clear('manual');
        phase = 'updateSwitch';
        await applyUpdate();
      } else {
        footer.set('manual', 'latest');
        noticeTimer = setTimeout(() => footer.clear('manual'), 3000);
      }
    } catch (error) {
      const reason = error instanceof UpdateCheckError ? error.reason : phase;
      footer.set('manual', reason, reason === 'updateSwitch' ? applyUpdate : check);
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
