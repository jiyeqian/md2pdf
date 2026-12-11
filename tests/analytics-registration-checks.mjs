import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import worker from '../integrations/analytics-worker/worker.mjs';
import { takeRegistrationToken } from '../web/analytics-registration.mjs';

const endpoint = 'https://receiver.example/test-browser-registration';
const origin = 'https://md2pdf.qianjiye.de';
const key = 'a'.repeat(64);
const dashboard = 'https://stats.qianjiye.de';
const profile = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const visitorId = 'aaaaaaaa-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const secondId = 'bbbbbbbb-bbbb-4bbb-bbbb-bbbbbbbbbbbb';

function setup(t) {
  const sqlite = new DatabaseSync(':memory:');
  t.after(() => sqlite.close());
  for (const migration of ['0001_events.sql','0002_visitors.sql','0003_test_browsers.sql','0004_registration_grants.sql','0005_dashboard.sql']) {
    sqlite.exec(readFileSync(new URL('../integrations/analytics-worker/migrations/' + migration, import.meta.url), 'utf8'));
  }
  const env = {
    ANALYTICS_DASHBOARD_ENROLLMENT_KEY: key,
    EVENT_LIMITER: { async limit() { return { success: true }; } },
    DB: {
      prepare(sql) {
        const statement = sqlite.prepare(sql);
        return { bind(...args) { this.args = args; return this; }, run() { return { meta: statement.run(...(this.args || [])) }; }, first() { return statement.get(...(this.args || [])); }, all() { return { results: statement.all(...(this.args || [])) }; } };
      },
      async batch(statements) {
        sqlite.exec('BEGIN');
        try {
          const results = statements.map(statement => statement.run());
          sqlite.exec('COMMIT');
          return results;
        } catch (error) { sqlite.exec('ROLLBACK'); throw error; }
      },
    },
  };
  sqlite.prepare("INSERT INTO dashboard_sessions VALUES (?,unixepoch()+3600)").run(createHash('sha256').update(key).digest('hex'));
  sqlite.prepare('INSERT INTO test_browser_profiles VALUES (?,?)').run(profile, '本机');
  const admin = (path, body, headers = {}) => worker.fetch(new Request(dashboard + '/api/' + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: { 'Content-Type': 'application/json', Cookie: '__Host-md-stats=' + key, Origin: dashboard, ...headers },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  }), env);
  const issue = (site = 'official-static', headers = {}) => admin('registration', { application: 'md2pdf', profile, site }, headers);
  const redeem = (token, id = visitorId, source = origin) => worker.fetch(new Request(endpoint, {
    method: 'POST', headers: { 'Content-Type': 'application/json', Origin: source },
    body: JSON.stringify({ token, visitorId: id }),
  }), env);
  return { sqlite, env, admin, issue, redeem };
}
const fragmentToken = async response => {
  assert.equal(response.status, 201);
  assert.equal(response.headers.get('Cache-Control'), 'no-store');
  const url = new URL((await response.json()).link);
  assert.equal(url.origin, origin);
  assert.equal(url.search, '');
  return url.hash.split('=')[1];
};

test('dashboard rejects unauthenticated report traffic and cross-origin link issuance', async t => {
  const { admin, issue, sqlite } = setup(t);
  assert.equal((await admin('report?application=md2pdf&days=7', undefined, { Cookie: '' })).status, 401);
  assert.equal((await issue('official-static', { Cookie: '' })).status, 401);
  assert.equal((await issue('official-static', { Origin: origin })).status, 403);
  assert.equal((await issue('constructor')).status, 400);
  assert.equal(sqlite.prepare('SELECT count(*) AS count FROM test_browser_registration_grants').get().count, 0);
});

test('snapshot is shared across sessions and cleared by test browser registration', async t => {
  const { admin, issue, redeem, sqlite } = setup(t);
  const reportPath = 'report?application=md2pdf&days=7';
  const first = await (await admin(reportPath)).json();
  assert.equal(first.cache, 'miss');
  const secondKey = 'b'.repeat(64);
  sqlite.prepare("INSERT INTO dashboard_sessions VALUES (?,unixepoch()+3600)").run(createHash('sha256').update(secondKey).digest('hex'));
  const second = await (await admin(reportPath, undefined, { Cookie: '__Host-md-stats=' + secondKey })).json();
  assert.equal(second.cache, 'hit');
  assert.deepEqual(first.report, second.report);
  const token = await fragmentToken(await issue());
  assert.equal((await redeem(token)).status, 204);
  const entry = sqlite.prepare('SELECT application,site,profile_id FROM test_browser_profile_links').get();
  assert.deepEqual({ ...entry }, { application: 'md2pdf', site: 'official-static', profile_id: profile });
  assert.equal(sqlite.prepare("SELECT payload FROM analytics_snapshots WHERE application='md2pdf'").get().payload, null);
  assert.equal((await (await admin(reportPath)).json()).cache, 'miss');
});

test('profile management requires a same-origin authenticated session and rename preserves links', async t => {
  const { admin, issue, redeem, sqlite } = setup(t);
  assert.equal((await admin('profiles/delete', { profile }, { Cookie: '' })).status, 401);
  assert.equal((await admin('profiles/unlink', { profile, application: 'md2pdf', site: 'official-static' }, { Origin: origin })).status, 403);
  assert.equal((await admin('profiles/rename', { profile, label: '  ' })).status, 400);
  const token = await fragmentToken(await issue());
  assert.equal((await redeem(token)).status, 204);
  const reportPath = 'report?application=md2pdf&days=7';
  assert.equal((await (await admin(reportPath)).json()).cache, 'miss');
  assert.equal((await admin('profiles/rename', { profile, label: '  我的 Chrome  ' })).status, 200);
  assert.equal(sqlite.prepare('SELECT label FROM test_browser_profiles WHERE id=?').get(profile).label, '我的 Chrome');
  assert.equal(sqlite.prepare('SELECT count(*) AS count FROM test_browser_profile_links WHERE profile_id=?').get(profile).count, 1);
  assert.equal(sqlite.prepare('SELECT count(*) AS count FROM test_browsers').get().count, 1);
  assert.equal((await (await admin(reportPath)).json()).cache, 'hit');
});

test('unlink and delete revoke grants and exclusions without removing visit history or other profiles', async t => {
  const { admin, issue, redeem, sqlite } = setup(t);
  const server = 'https://md2pdf.app.workbuddy.host';
  const serverLink = async () => new URL((await (await issue('official-server')).json()).link).hash.split('=')[1];
  assert.equal((await redeem(await fragmentToken(await issue()))).status, 204);
  assert.equal((await redeem(await serverLink(), visitorId, server)).status, 204);
  const pendingStatic = await fragmentToken(await issue());
  const pendingServer = await serverLink();
  sqlite.prepare("INSERT INTO test_browsers (site,visitor_id) VALUES ('official-static',?)").run(secondId);
  sqlite.prepare(`INSERT INTO events (minute,event,version,deployment,properties,country,site,visitor_id)
    VALUES (strftime('%Y-%m-%dT%H:%M:00Z','now'),'page_view','1.19.6','static','{}','XX','official-static',?)`).run(visitorId);

  const reportPath = 'report?application=md2pdf&days=7';
  const before = await (await admin(reportPath)).json();
  assert.equal(before.report.activeBrowsers.period.find(row => row.site === 'official-static').count, 1);
  assert.equal(before.report.ordinaryBrowsers.period.some(row => row.site === 'official-static'), false);

  const unlinked = await admin('profiles/unlink', { profile, application:'md2pdf', site:'official-static' });
  assert.equal(unlinked.status, 200);
  assert.equal((await redeem(pendingStatic)).status, 409);
  assert.deepEqual(sqlite.prepare('SELECT site FROM test_browser_profile_links ORDER BY site').all().map(row => row.site), ['official-server']);
  const after = await (await admin(reportPath)).json();
  assert.equal(after.cache, 'miss');
  assert.equal(after.report.ordinaryBrowsers.period.find(row => row.site === 'official-static').count, 1);

  assert.equal((await admin('profiles/delete', { profile })).status, 200);
  assert.equal((await redeem(pendingServer, visitorId, server)).status, 409);
  assert.equal(sqlite.prepare('SELECT count(*) AS count FROM test_browser_profiles WHERE id=?').get(profile).count, 0);
  assert.equal(sqlite.prepare('SELECT count(*) AS count FROM test_browser_profile_links').get().count, 0);
  assert.deepEqual(sqlite.prepare('SELECT visitor_id FROM test_browsers').all().map(row => row.visitor_id), [secondId]);
  assert.equal(sqlite.prepare('SELECT count(*) AS count FROM events').get().count, 1);
  assert.equal(sqlite.prepare("SELECT payload FROM analytics_snapshots WHERE application='md2pdf'").get().payload, null);
});

test('Passkey enrollment options require the enrollment key and verify is challenge-bound', async t => {
  const { admin } = setup(t);
  assert.equal((await admin('register/options', {})).status, 403);
  const created = await admin('register/options', { enrollmentKey: key });
  assert.equal(created.status, 200);
  const { attempt, options } = await created.json();
  assert.equal(options.rp.id, 'stats.qianjiye.de');
  assert.equal(options.authenticatorSelection.userVerification, 'required');
  assert.equal((await admin('register/verify', { enrollmentKey: key, attempt, credential: { id: 'invalid' } })).status, 403);
  const reused = await admin('register/verify', { enrollmentKey: key, attempt, credential: { id: 'invalid' } });
  assert.equal((await reused.json()).error, 'challenge-expired');
});

test('grant is scoped to the target site, consumed atomically, and never stored in plaintext', async t => {
  const { sqlite, issue, redeem } = setup(t);
  const token = await fragmentToken(await issue());
  assert.notEqual(sqlite.prepare('SELECT digest FROM test_browser_registration_grants').get().digest, token);
  assert.equal((await redeem(token, visitorId, 'https://example.com')).status, 403);
  assert.equal((await redeem(token, visitorId, 'https://md2pdf.app.workbuddy.host')).status, 409);
  const requests = await Promise.all([redeem(token), redeem(token, secondId)]);
  assert.deepEqual(requests.map(response => response.status).sort(), [204, 409]);
  assert.equal(requests[0].headers.get('Access-Control-Allow-Origin'), origin);
  assert.equal(sqlite.prepare('SELECT count(*) AS count FROM test_browsers').get().count, 1);
  assert.equal(sqlite.prepare('SELECT count(*) AS count FROM test_browser_registration_grants').get().count, 0);
});

test('expired grants fail and repeat registrations preserve the shared label', async t => {
  const { issue, redeem, sqlite } = setup(t);
  const expired = await fragmentToken(await issue());
  sqlite.exec('UPDATE test_browser_registration_grants SET expires_at = unixepoch()');
  assert.equal((await redeem(expired)).status, 409);
  sqlite.prepare("INSERT INTO test_browsers VALUES('official-static', ?, '验收')").run(visitorId);
  const fresh = await fragmentToken(await issue());
  assert.equal((await redeem(fresh)).status, 204);
  assert.equal(sqlite.prepare('SELECT label FROM test_browsers').get().label, '验收');
});

test('registration fragment is removed while navigation state and query stay intact', () => {
  const url = new URL(origin + '/?tab=edit#md2pdf-register=' + key);
  const state = {};
  const history = { state, replaceState(previous, title, href) {
    assert.equal(previous, state);
    assert.equal(href, origin + '/?tab=edit');
  } };
  assert.equal(takeRegistrationToken({ location: url, history }), key);
  assert.equal(takeRegistrationToken({ location: { hash: '#other=123' } }), null);
});
