// Embedded in both service workers so cache preparation and diagnostics stay in sync.
function createOfflineResourcePreparation({name, version, entries, base, marker, navigation}) {
  let preparing;
  return function prepare() {
    if (preparing) return preparing;
    preparing = (async () => {
      const staging = name + '-download';
      let stage = 'storage', resource = '', reason = '';
      try {
        await caches.delete(staging);
        const cache = await caches.open(staging);
        for (const entry of entries) {
          const url = new URL(entry.url, base);
          resource = url.pathname;
          stage = 'request';
          reason = '';
          const response = await fetch(url, {cache:'reload', credentials:'same-origin'});
          if (!response.ok || response.redirected) {
            reason = response.redirected ? 'redirect' : String(response.status);
            throw new Error('资源请求失败');
          }
          const bytes = await response.clone().arrayBuffer();
          stage = 'integrity';
          const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2,'0')).join('');
          if (hash !== entry.hash) {
            reason = 'mismatch';
            throw new Error('资源校验失败');
          }
          stage = 'storage';
          await cache.put(url, response);
        }
        stage = 'storage';
        resource = '';
        const target = await caches.open(name);
        await target.delete(marker);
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
        error.issue = {stage, resource, reason:reason || (error.name === 'QuotaExceededError' ? 'quota' : '')};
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
