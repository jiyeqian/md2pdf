import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, rm } from 'node:fs/promises';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { serviceWorkerSource } from '../src/app-cache.mjs';
import { Chrome, findChrome } from '../src/chrome.mjs';

const digest = data => createHash('sha256').update(data).digest('hex');
for (const mode of ['node', 'static']) {
  const isStatic = mode === 'static', base = isStatic ? '/md2pdf/' : '/';
  const worker = await serviceWorkerSource(fileURLToPath(new URL('..',import.meta.url)),
    isStatic ? 'web/platform-static/cache.js' : 'web/app-worker.js');
  const profile = await mkdtemp('/tmp/md2pdf-incremental-');
  const browser = new Chrome(findChrome(), profile);
  const large = Buffer.alloc(2 * 1024 * 1024, 123);
  const files = new Map([
    [isStatic ? 'index.html' : '', '<!doctype html><title>cached page</title>'],
    ['style.css', 'body{color:red}'], ['font.bin', large], ['renderer.bin', large],
    ['extra.js', '/* fixture */']
  ]);
  let broken = '', transfers = 0, active = 0, peak = 0;
  const server = http.createServer((request, response) => {
    const file = request.url.slice(base.length);
    response.setHeader('Cache-Control', 'no-store');
    if (file === 'service-worker.js') {
      const entries = JSON.stringify([...files].map(([key,body]) => ({url:isStatic ? key : '/' + key,hash:digest(body)})));
      const version = JSON.stringify(digest(entries).slice(0,20));
      response.setHeader('Content-Type','text/javascript');
      response.end((isStatic ? 'const VERSION='+version+', FILES=' : 'const APP_VERSION='+version+', APP_FILES=') + entries + ';\n' + worker);
      return;
    }
    const data = files.get(file || (isStatic ? 'index.html' : ''));
    if (!data) { response.writeHead(404); response.end(); return; }
    if (file.endsWith('.bin')) transfers += data.length;
    peak = Math.max(peak, ++active);
    setTimeout(() => {
      --active;
      if (broken === 'interrupt' && file === 'style.css') { response.destroy(); return; }
      response.setHeader('Content-Type', file.endsWith('.bin') ? 'application/octet-stream' :
        file.endsWith('.css') ? 'text/css' : file.endsWith('.js') ? 'text/javascript' : 'text/html');
      response.end(broken && broken === file ? 'corrupt' : data);
    }, 30);
  });
  async function evaluate(expression) {
    const result = await browser.send('Runtime.evaluate',{expression,awaitPromise:true,returnByValue:true});
    assert.equal(result.exceptionDetails,undefined,JSON.stringify(result.exceptionDetails));
    return result.result.value;
  }
  const update = () => evaluate(`(async () => {
    const registration = await navigator.serviceWorker.getRegistration();
    await registration.update();
    const sw = registration.installing || registration.waiting;
    if (!sw) return 'unchanged';
    return new Promise(resolve => {
      const changed = () => {
        if (sw.state === 'installed') sw.postMessage({type:'APP_ACTIVATE'});
        if (['activated','redundant'].includes(sw.state)) resolve(sw.state);
      };
      sw.onstatechange = changed;
      changed();
    });
  })()`);
  const status = () => evaluate(`new Promise(resolve => {
    const channel = new MessageChannel();
    channel.port1.onmessage = ({data}) => resolve(data);
    navigator.serviceWorker.controller.postMessage({type:'${isStatic ? 'APP_CACHE_STATUS' : 'APP_STATUS'}'},[channel.port2]);
  })`);
  const readCss = () => evaluate("fetch('./style.css').then(r=>r.text())");
  try {
    await new Promise(resolve => server.listen(0,'127.0.0.1',resolve));
    await browser.start();
    const url = 'http://127.0.0.1:' + server.address().port + base;
    await browser.send('Page.navigate',{url});
    await evaluate(`(async () => {
      await navigator.serviceWorker.register('./service-worker.js',{scope:'./',updateViaCache:'none'});
      await navigator.serviceWorker.ready;
      if (!navigator.serviceWorker.controller) await new Promise(resolve=>navigator.serviceWorker.oncontrollerchange=resolve);
    })()`);
    const original = (await status()).pinned;
    assert.equal(transfers, 2 * large.length);
    assert.ok(peak > 1 && peak <= 3, 'cold downloads bounded by three');
    transfers = 0;
    files.set('style.css', 'body{color:blue}');
    for (broken of ['interrupt','style.css']) {
      assert.equal(await update(),'redundant');
      assert.equal((await status()).pinned,original);
      assert.equal(await readCss(),'body{color:red}');
      assert.ok(!(await evaluate('caches.keys()')).some(name => name.endsWith('-download')));
    }
    broken = '';
    assert.equal(await update(),'activated');
    assert.equal(transfers,0,'CSS-only update must transfer neither binary');
    assert.equal(await update(),'unchanged');
    assert.equal(await readCss(),'body{color:red}','old client remains pinned');
    const current = await status();
    assert.notEqual(current.current || current.cache,original);
    assert.equal(current.currentReady,true);

    // Inject a damaged same-origin network response with its original URL intact.
    await browser.send('Network.enable');
    await browser.send('Network.setBypassServiceWorker',{bypass:true});
    broken = 'font.bin';
    await evaluate(`(async () => {
      const cache = await caches.open(${JSON.stringify(current.current || current.cache)});
      await cache.put('./font.bin',await fetch('./font.bin'));
    })()`);
    broken = '';
    await browser.send('Network.setBypassServiceWorker',{bypass:false});
    transfers = 0;
    files.set('style.css', 'body{color:green}');
    assert.equal(await update(),'activated');
    assert.equal(transfers,large.length,'only the damaged binary is fetched again');
    await browser.send('Network.emulateNetworkConditions',{offline:true,latency:0,downloadThroughput:0,uploadThroughput:0});
    const navigation = await browser.send('Page.navigate',{url});
    assert.equal(navigation.errorText,undefined);
    assert.equal(await evaluate('document.title'),'cached page');
    assert.equal(await readCss(),'body{color:green}');
    assert.equal(await evaluate("fetch('./font.bin').then(r=>r.arrayBuffer()).then(b=>b.byteLength)"),large.length);
    console.log('✓ '+mode+': cold 4 MiB, CSS update 0 B, damaged asset 2 MiB; peak '+peak+'; interruption, integrity, pinning and offline reopen passed');
  } finally {
    await browser.stop();
    await new Promise(resolve => server.close(resolve));
    await rm(profile,{recursive:true,force:true});
  }
}
