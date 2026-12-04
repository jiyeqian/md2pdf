const base = new URL('./', self.location.href);
const prefix = 'md2pdf-static-' + base.pathname + '-';
const current = prefix + VERSION;
const metadata = 'md2pdf-static-versions@' + base.pathname;
const clientKey = id => new URL('.__client-version/' + id, base);
const inScope = client => client.url.startsWith(base.href);
async function pinned(id) {
  const response = id && await (await caches.open(metadata)).match(clientKey(id));
  return response ? response.text() : null;
}
async function pin(id, name = current) {
  if (id) await (await caches.open(metadata)).put(clientKey(id), new Response(name));
}
async function status(client, reply = client) {
  const name = await pinned(client.id) || current;
  await pin(client.id, name);
  const currentReady = Boolean(await caches.match(new URL('.__ready', base), {cacheName:current}));
  const pinnedReady = name === current ? currentReady : Boolean(await caches.match(base, {cacheName:name}));
  reply.postMessage({type:'APP_CACHE_STATUS', version:VERSION, current, pinned:name, currentReady, pinnedReady, ready:pinnedReady});
}
const marker = new URL('.__ready', base);
const prepare = createOfflineResourcePreparation({
  name:current, version:VERSION, entries:FILES, base, marker,
  navigation:{url:base, entry:new URL('index.html', base)},
});
self.addEventListener('install', event => event.waitUntil((async () => {
  // Windows from the old controller keep their original resources until navigation.
  const legacy = (await caches.keys()).find(name => name.startsWith(prefix) && name !== current && !name.endsWith('-download'));
  await installOfflineResources(prepare,inScope);
  for (const client of await self.clients.matchAll({type:'window', includeUncontrolled:true})) {
    if (inScope(client) && !await pinned(client.id)) await pin(client.id, legacy || current);
  }
  await self.skipWaiting();
})()));
self.addEventListener('activate', event => event.waitUntil((async () => {
  const clients = (await self.clients.matchAll({ type:'window', includeUncontrolled:true })).filter(inScope);
  const live = new Set(clients.map(client => client.id)), keep = new Set([current]);
  const meta = await caches.open(metadata);
  for (const request of await meta.keys()) {
    const id = new URL(request.url).pathname.split('/').pop();
    if (live.has(id)) keep.add(await (await meta.match(request)).text());
    else await meta.delete(request);
  }
  for (const name of await caches.keys()) if (name.startsWith(prefix) && !keep.has(name)) await caches.delete(name);
  await self.clients.claim();
  for (const client of clients) await status(client);
})()));
self.addEventListener('message', event => {
  if (!event.source?.url || !inScope(event.source)) return;
  const reply = event.ports?.[0] || event.source;
  if (event.data?.type === 'APP_CACHE_STATUS') event.waitUntil(status(event.source, reply));
  if (event.data?.type === 'APP_PREPARE') event.waitUntil((async () => {
    try { await prepare(); }
    catch (error) { reply.postMessage({type:'APP_ERROR', issue:error.issue}); return; }
    await status(event.source, reply);
  })());
});
self.addEventListener('fetch', event => {
  const url = new URL(event.request.url);
  if (event.request.method !== 'GET' || url.origin !== base.origin || !url.pathname.startsWith(base.pathname)) return;
  event.respondWith((async () => {
    const navigation = event.request.mode === 'navigate';
    const name = navigation ? current : await pinned(event.clientId) || current;
    const cached = await (await caches.open(name)).match(event.request, { ignoreSearch:navigation });
    if (cached) {
      if (navigation) await pin(event.resultingClientId);
      return cached;
    }
    return fetch(event.request);
  })());
});
