import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { extname, resolve, sep } from 'node:path';
import { Chrome, findChrome } from '../src/chrome.mjs';
import { buildStatic } from '../src/static-build.mjs';

const app = 'https://md2pdf.qianjiye.de';
const dashboard = 'https://stats.qianjiye.de';
const collector = 'https://metrics.example.com';
const token = 'a'.repeat(64);
const registration = app + '/#md2pdf-register=' + token;
const profile = { id: 'test-profile', label: 'My MBP13 Chrome' };
const staticBuild = await buildStatic();
const dashboardDirectory = new URL('../integrations/analytics-worker/dashboard/', import.meta.url).pathname;
const directory = await mkdtemp('/tmp/md2pdf-registration-browser.');
const browser = new Chrome(findChrome(), directory);
const requests = [];
const failures = [];
const mime = { '.html': 'text/html', '.mjs': 'text/javascript', '.js': 'text/javascript', '.css': 'text/css', '.json': 'application/json' };

try {
  await browser.start();
  await browser.send('Page.addScriptToEvaluateOnNewDocument', { source: `
    if (location.origin === ${JSON.stringify(app)}) {
      localStorage.setItem('md2pdf.analytics.consent', JSON.stringify({policy:2,basic:true,product:false,savedAt:Date.now()}));
    }
    if (location.origin === ${JSON.stringify(dashboard)}) {
      const tab = { opener: window, closed: false, location: {replace: url => { window.testOpened = url; } } };
      window.open = () => { window.testTab = tab; return tab; };
    }
  ` });
  browser.ws.addEventListener('message', async event => {
    const message = JSON.parse(event.data);
    if (message.method !== 'Fetch.requestPaused') return;
    const { requestId, request } = message.params;
    const url = new URL(request.url);
    const json = value => Response.json(value);
    let response;
    try {
      if (url.origin === collector) {
        if (request.method === 'POST') requests.push({ pathname: url.pathname, body: JSON.parse(request.postData) });
        response = new Response(null, { status: 204, headers: {
          'Access-Control-Allow-Origin': app, 'Access-Control-Allow-Headers': 'Content-Type', 'Access-Control-Allow-Methods': 'POST, OPTIONS',
        } });
      } else if (url.origin === dashboard && url.pathname.startsWith('/api/')) {
        const resource = url.pathname.slice('/api/'.length);
        if (request.method === 'POST') requests.push({ pathname: url.pathname, body: JSON.parse(request.postData) });
        const resources = {
          applications: { applications: [{ id: 'md2pdf', name: 'md2pdf' }] },
          profiles: { profiles: [profile], sites: ['official-static'] },
          report: { report: { metadata: { source: 'D1', startDay: '2026-12-11', endDay: '2026-12-11', generatedAt: '2026-12-11T00:00:00Z' }, dailyEvents: [] } },
          registration: { link: registration },
        };
        response = resources[resource] ? json(resources[resource]) : new Response(null, { status: 404 });
      } else if (url.origin === app && url.pathname === '/analytics-config.json') {
        // Ensure workspace navigation completes before analytics reads the incoming link.
        await new Promise(resolve => setTimeout(resolve, 250));
        response = json({ enabled: true, endpoint: collector + '/events' });
      } else {
        const root = resolve(url.origin === dashboard ? dashboardDirectory : staticBuild.directory);
        const filename = resolve(root, url.pathname.slice(1) || 'index.html');
        if (!filename.startsWith(root + sep)) throw Error('Invalid test asset');
        const contents = await readFile(filename).catch(error => {
          if (error.code !== 'ENOENT') throw error;
          return null;
        });
        response = contents ? new Response(contents, { headers: { 'Content-Type': mime[extname(filename)] || 'application/octet-stream' } })
          : new Response(null, { status: 404 });
      }
      await browser.send('Fetch.fulfillRequest', {
        requestId, responseCode: response.status,
        responseHeaders: [...response.headers].map(([name,value]) => ({name,value})),
        body: Buffer.from(await response.arrayBuffer()).toString('base64'),
      });
    } catch (error) {
      failures.push(error.message);
      await browser.send('Fetch.failRequest', { requestId, errorReason: 'Failed' }).catch(() => {});
    }
  });
  await browser.send('Fetch.enable', { patterns: [app,dashboard,collector].map(origin => ({urlPattern: origin + '/*'})) });
  const evaluate = async expression => {
    const result = await browser.send('Runtime.evaluate', { expression, returnByValue: true });
    if (result.exceptionDetails) throw new Error(result.exceptionDetails.exception?.description || result.exceptionDetails.text);
    return result.result.value;
  };
  const waitFor = async expression => {
    for(let attempt=0;attempt<160;attempt++) {
      try { if (await evaluate(`Boolean(${expression})`)) return; }
      catch (error) { if (!/Execution context was destroyed|Cannot find context/.test(error.message)) throw error; }
      await new Promise(resolve => setTimeout(resolve, 30));
    }
    assert.fail('Browser condition timed out: ' + expression);
  };
  const dialog = 'document.querySelector("dialog[aria-labelledby=analytics-registration-title]")';
  await browser.send('Page.navigate', { url: registration });
  await waitFor(dialog + '?.open && !location.hash');
  assert.equal(requests.filter(entry => entry.pathname === '/test-browser-registration').length, 0);
  await evaluate(dialog + '.querySelector("[data-register]").click()');
  await waitFor(dialog + '.textContent.includes("已登记")');
  assert.equal(requests.find(entry => entry.pathname === '/test-browser-registration')?.body.token, token);

  await evaluate('location.hash="#md2pdf-register="+"b".repeat(64)');
  await waitFor(dialog + '?.open && !location.hash && ' + dialog + '.querySelector("[data-register]").offsetWidth > 0');
  assert.equal(requests.filter(entry => entry.pathname === '/test-browser-registration').length, 1);

  await browser.send('Page.navigate', { url: dashboard });
  await waitFor('document.querySelector("#profiles .profile-row button")');
  await evaluate('document.querySelector("#profiles .profile-row button").click()');
  assert.equal(await evaluate('document.querySelector("#invite").elements.profile.value'), profile.id);
  await evaluate('document.querySelector("#invite button[value=open]").click()');
  await waitFor('window.testOpened');
  assert.equal(await evaluate('window.testOpened'), registration);
  assert.equal(await evaluate('window.testTab.opener'), null);
  assert.deepEqual(requests.find(entry => entry.pathname === '/api/registration')?.body, { application:'md2pdf', profile:profile.id, site:'official-static' });
  assert.deepEqual(failures, []);
  console.log('Registration opens on cold and warm navigation, requires confirmation, and opens directly from an existing dashboard profile.');
} finally {
  await browser.stop();
  await rm(directory, { recursive:true, force:true });
}
