import test from 'node:test';
import assert from 'node:assert/strict';
import { pageCsp } from '../src/page-csp.mjs';
import { createApp } from '../src/server.mjs';
import { prepareWebDocument } from '../src/web-document.mjs';

const directive = (policy, name) => policy.split(';').map(s => s.trim().split(/\s+/)).find(([key]) => key === name)?.slice(1);
const noGeneralEval = policy => assert.ok(!directive(policy, 'script-src')?.includes("'unsafe-eval'"));

test('only the actual editor shell permits local Blob workers and WASM compilation', async t => {
  for (const policy of [pageCsp(), pageCsp(undefined, {callback:true})]) {
    assert.equal(directive(policy, 'worker-src'), undefined);
    assert.ok(!directive(policy, 'script-src').includes("'wasm-unsafe-eval'"));
    noGeneralEval(policy);
  }
  const app = createApp();
  await new Promise((resolve, reject) => app.server.once('error', reject).listen(0, '127.0.0.1', resolve));
  t.after(() => app.close());
  const base = 'http://127.0.0.1:' + app.server.address().port;
  const response = await fetch(base);
  assert.ok(response.ok);
  const shell = response.headers.get('content-security-policy');
  assert.deepEqual(directive(shell, 'worker-src'), ["'self'", 'blob:']);
  assert.deepEqual(directive(shell, 'script-src'), ["'self'", "'unsafe-inline'", "'wasm-unsafe-eval'", 'data:']);
  noGeneralEval(shell);
  const index = await response.text();
  assert.match(index, /<iframe\b[^>]*\bid="preview"[^>]*\bsandbox="allow-scripts"[^>]*>/);

  const callback = await fetch(base + '/onedrive-callback.html');
  assert.ok(callback.ok);
  const callbackPolicy = callback.headers.get('content-security-policy');
  assert.equal(directive(callbackPolicy, 'worker-src'), undefined);
  assert.ok(!directive(callbackPolicy, 'script-src').includes("'wasm-unsafe-eval'"));
  noGeneralEval(callbackPolicy);
  await callback.text();
});

test('sandboxed document CSP permits no network and grants Worker/WASM only to DOT documents', () => {
  const document = '<!doctype html><html><head><meta charset="utf-8"></head><body>';
  const local = 'file:///example/vendor/graphviz/graphviz-worker.min.js';
  const csp = html => prepareWebDocument(html, {scripts:[[local,'data:text/javascript;base64,']]})
    .match(/http-equiv="Content-Security-Policy" content="([^"]+)"/)[1];
  const plain = csp(document + '<p>Example</p></body></html>');
  const dot = csp(document + '<script src="' + local + '"></script></body></html>');
  for (const policy of [plain, dot]) {
    assert.deepEqual(directive(policy, 'connect-src'), ["'none'"]);
    assert.deepEqual(directive(policy, 'default-src'), ["'none'"]);
    noGeneralEval(policy);
  }
  assert.equal(directive(plain, 'worker-src'), undefined);
  assert.deepEqual(directive(dot, 'worker-src'), ['blob:']);
  assert.deepEqual(directive(plain, 'script-src'), ["'unsafe-inline'", 'data:']);
  assert.deepEqual(directive(dot, 'script-src'), ["'unsafe-inline'", "'wasm-unsafe-eval'", 'data:']);
});
