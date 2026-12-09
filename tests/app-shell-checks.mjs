import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { createHash } from 'node:crypto';
import { createApp } from '../src/server.mjs';

test('LAN is opt-in and keeps exact Host and Origin checks', async () => {
  const app = createApp({ lanHost: '192.168.1.9' });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const port = app.server.address().port;
  const request = (host, origin, path = '/') => new Promise((resolve, reject) => {
    http.get({ hostname:'127.0.0.1', port, path, headers:{ Host:host, ...(origin ? { Origin:origin } : {}) } }, response => {
      let data = '';
      response.on('data', part => { data += part; });
      response.on('end', () => resolve({ status:response.statusCode, data }));
    }).on('error', reject);
  });
  try {
    assert.equal((await request(`192.168.1.9:${port}`, `http://192.168.1.9:${port}`)).status, 200);
    assert.equal((await request(`127.0.0.1:${port}`, `http://127.0.0.1:${port}`)).status, 200);
    assert.equal((await request(`192.168.1.10:${port}`)).status, 403);
    assert.equal((await request(`192.168.1.9:${port}`, 'https://evil.example')).status, 403);
    assert.equal((await request(`192.168.1.9:${port}`, `http://192.168.1.9:${port+1}`)).status, 403);
  } finally { await app.close(); }
  for (const lanHost of ['0.0.0.0','8.8.8.8','192.168.1.999','192.168.1.9:3116']) {
    assert.throws(() => createApp({ lanHost }), /私有 IPv4/);
  }
  assert.throws(() => createApp({ lanHost:'192.168.1.9', publicHost:'example.com' }), /同时启用/);
});

test('manifest and real PNG app icons are served without adding a caching worker', async () => {
  const app = createApp({ lanHost:'' });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${app.server.address().port}`;
  try {
    const response = await fetch(base+'/manifest.webmanifest');
    assert.match(response.headers.get('content-type'), /application\/manifest\+json/);
    const manifest = await response.json();
    assert.equal(manifest.display, 'standalone');
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.id, '/');
    for (const size of [180,192,512]) {
      const response = await fetch(base+`/icons/app-${size}.png`);
      assert.equal(response.headers.get('content-type'), 'image/png');
      const bytes = Buffer.from(await response.arrayBuffer());
      assert.equal(bytes.subarray(1,4).toString(), 'PNG');
      assert.equal(bytes.readUInt32BE(16),size);
      assert.equal(bytes.readUInt32BE(20),size);
    }
    const page = await (await fetch(base)).text();
    assert.match(page, /apple-touch-icon/);
    assert.match(page, /apple-mobile-web-app-capable/);
    const worker = await fetch(base+'/service-worker.js');
    assert.equal(worker.status,200);
    assert.match(await worker.text(), /APP_FILES/);
  } finally { await app.close(); }
});

test('opt-in public touch icon avoids the gateway without opening protected paths', async () => {
  const touchIcon = 'https://static.example/icons/app-180.png';
  const app = createApp({ publicHost: 'preview.example', lanHost: '', touchIconUrl: touchIcon, operationalMetrics: false });
  const gateway = http.createServer((req, res) => {
    if (req.headers.cookie !== 'share=allowed') {
      res.writeHead(403, { 'Content-Type': 'text/html' }).end('share required');
      return;
    }
    const upstream = http.get({ host: '127.0.0.1', port: app.server.address().port, path: req.url }, response => {
      res.writeHead(response.statusCode, response.headers);
      response.pipe(res);
    });
    upstream.on('error', () => res.writeHead(502).end());
  });
  await new Promise(resolve => app.server.listen(0, '127.0.0.1', resolve));
  await new Promise(resolve => gateway.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${gateway.address().port}`;
  const authorized = { headers: { Cookie: 'share=allowed' } };
  try {
    for (const path of ['/', '/examples/', '/manifest.webmanifest', '/icons/app-180.png', '/api/version']) {
      assert.equal((await fetch(base + path)).status, 403);
    }
    for (const path of ['/?source=test', '/examples/']) {
      const page = await fetch(base + path, authorized);
      assert.equal(page.status, 200);
      assert.ok((await page.text()).includes(`rel="apple-touch-icon" href="${touchIcon}"`));
      assert.ok(page.headers.get('content-security-policy').includes(`img-src 'self' data: ${touchIcon};`));
    }
    const manifestResponse = await fetch(base + '/manifest.webmanifest', authorized);
    assert.ok(!manifestResponse.headers.get('content-security-policy').includes(touchIcon));
    const manifest = await manifestResponse.json();
    assert.equal(manifest.start_url, '/');
    assert.equal(manifest.scope, '/');
    const worker = await (await fetch(base + '/service-worker.js', authorized)).text();
    const shellBytes = Buffer.from(await (await fetch(base + '/', authorized)).arrayBuffer());
    const entries = JSON.parse(worker.split('\n')[1].slice('const APP_FILES='.length, -1));
    assert.equal(entries.find(entry => entry.url === '/').hash, createHash('sha256').update(shellBytes).digest('hex'));
    const local = createApp({ publicHost: 'preview.example', lanHost: '', touchIconUrl: '', operationalMetrics: false });
    await new Promise(resolve => local.server.listen(0, '127.0.0.1', resolve));
    const localBase = `http://127.0.0.1:${local.server.address().port}`;
    try {
      const defaultPage = await fetch(localBase);
      assert.match(await defaultPage.text(), /rel="apple-touch-icon" href="\/icons\/app-180\.png"/);
      const defaultWorker = await (await fetch(localBase + '/service-worker.js')).text();
      assert.notEqual(worker.split('\n')[0], defaultWorker.split('\n')[0]);
    } finally { await local.close(); }
  } finally {
    await new Promise(resolve => gateway.close(resolve));
    await app.close();
  }
});

test('rejects unsafe or credential-bearing touch icon URLs', () => {
  for (const touchIconUrl of [
    'http://static.example/icons/app-180.png',
    'https://user:secret@static.example/icons/app-180.png',
    'https://static.example/icons/app-180.png?sharecode=secret',
    'https://static.example/icons/app-180.png#fragment',
    'https://static.example/icons/app-180.png;img-src',
    'data:image/png;base64,123',
  ]) assert.throws(() => createApp({ touchIconUrl }), /MD2PDF_TOUCH_ICON_URL/);
});
