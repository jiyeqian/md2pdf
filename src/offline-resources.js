// Embedded in both service workers so cache preparation and diagnostics stay in sync.
function createOfflineResourcePreparation({name, version, entries, base, marker, navigation}) {
  let preparing;
  async function previousCache() {
    // Match the exact deployment (including a static site's subpath), not metadata,
    // interrupted downloads, or another app's caches on the same origin.
    const prefix = name.slice(0, -version.length);
    for (const candidate of (await caches.keys()).reverse()) {
      const revision = candidate.slice(prefix.length);
      if (candidate === name || !candidate.startsWith(prefix) || !/^[a-f0-9]{20}$/.test(revision)) continue;
      const ready = await caches.match(marker, {cacheName:candidate});
      if (ready && await ready.text() === revision) return caches.open(candidate);
    }
    return null;
  }
  async function verified(response, expected) {
    const bytes = await response.clone().arrayBuffer();
    const digest = await crypto.subtle.digest('SHA-256', bytes);
    return Array.from(new Uint8Array(digest), n => n.toString(16).padStart(2,'0')).join('') === expected;
  }
  async function reuse(previous, url, expected) {
    // Document and worker CSP may change independently of the body digest.
    if (!previous || /(?:\/|\.html?|worker\.[cm]?js)$/i.test(url.pathname)) return null;
    const response = await previous.match(url);
    if (!response || response.type !== 'basic' || response.status !== 200 ||
        response.redirected || response.url !== url.href) return null;
    return await verified(response, expected) ? response : null;
  }
  return function prepare() {
    if (preparing) return preparing;
    preparing = (async () => {
      const staging = name + '-download';
      let resource = '', publishing = false;
      try {
        await caches.delete(staging);
        const cache = await caches.open(staging);
        const previous = await previousCache().catch(() => null);
        const controller = new AbortController();
        let next = 0, failure;
        async function download() {
          while (!failure && next < entries.length) {
            const entry = entries[next++];
            const url = new URL(entry.url, base);
            let stage = 'request', reason = '';
            try {
              let response = await reuse(previous, url, entry.hash).catch(() => null);
              if (failure) return;
              if (!response) {
                response = await fetch(url, {cache:'reload', credentials:'same-origin', signal:controller.signal});
                if (!response.ok || response.redirected) {
                  reason = response.redirected ? 'redirect' : String(response.status);
                  throw new Error('资源请求失败');
                }
                stage = 'integrity';
                if (!await verified(response, entry.hash)) {
                  reason = 'mismatch';
                  throw new Error('资源校验失败');
                }
              }
              stage = 'storage';
              await cache.put(url, response);
            } catch (error) {
              if (failure) return;
              failure = error;
              error.issue = {stage, resource:url.pathname, reason:reason || (error.name === 'QuotaExceededError' ? 'quota' : '')};
              controller.abort();
            }
          }
        }
        // Drain in-flight puts before deleting staging, including on cancellation.
        await Promise.all(Array.from({length:Math.min(3, entries.length)}, download));
        if (failure) throw failure;

        // New versions remain invisible to clients until install resolves. A manual
        // repair of the same version must not erase its already published cache.
        const target = await caches.open(name);
        const ready = await target.match(marker);
        publishing = !ready || await ready.text() !== version;
        if (publishing) await target.delete(marker);
        for (const request of await cache.keys()) {
          resource = new URL(request.url).pathname;
          await target.put(request, await cache.match(request));
        }
        if (navigation) {
          resource = new URL(navigation.entry, base).pathname;
          await target.put(navigation.url, await target.match(navigation.entry));
        }
        resource = '';
        await target.put(marker, new Response(version));
      } catch (error) {
        if (publishing) await caches.delete(name).catch(() => {});
        error.issue ??= {stage:'storage', resource, reason:error.name === 'QuotaExceededError' ? 'quota' : ''};
        throw error;
      } finally { await caches.delete(staging).catch(() => {}); }
    })().finally(() => { preparing = null; });
    return preparing;
  };
}

async function installOfflineResources(prepare, inScope) {
  try { await prepare(); }
  catch (error) {
    const clients = await self.clients.matchAll({type:'window', includeUncontrolled:true});
    for (const client of clients) if (inScope(client)) client.postMessage({type:'APP_ERROR', issue:error.issue});
    throw error;
  }
}
