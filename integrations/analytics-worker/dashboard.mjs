import { changeBrowserProfile, profileLabel } from './browser-profiles.mjs';
import { dashboardAuth, hasDashboardSession } from './dashboard-auth.mjs';
import { applications, loadApplicationReport } from './sources.mjs';
import { reportSnapshot } from './snapshots.mjs';
import { issueRegistration } from './registration.mjs';
import { registrationSites } from '../../web/analytics-registration.mjs';

const mount = '/api/';
const authPaths = new Set(['login/options', 'login/verify', 'register/options', 'register/verify', 'logout']);
const profileActions = new Set(['profiles/rename', 'profiles/unlink', 'profiles/delete']);
const periods = new Set([7, 30, 90]);
const files = new Set(['/', '/dashboard.mjs', '/dashboard.css']);
const headers = {
  'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff',
  'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; form-action 'none'; base-uri 'none'",
};
const reply = (status, body, extra) => Response.json(body, { status, headers: { ...headers, ...extra } });

async function assets(request, env) {
  if (!env.ASSETS) return reply(404, { error: 'not-found' });
  const asset = await env.ASSETS.fetch(request);
  const outputHeaders = new Headers(asset.headers);
  for (const [name, value] of Object.entries(headers)) outputHeaders.set(name, value);
  return new Response(asset.body, { status: asset.status, headers: outputHeaders });
}

export async function dashboard(request, env, readBounded) {
  const url = new URL(request.url);
  if ((env.ANALYTICS_DASHBOARD_ORIGIN || 'https://stats.qianjiye.de') !== url.origin) return null;
  if (!url.pathname.startsWith(mount)) {
    if (['GET', 'HEAD'].includes(request.method) && files.has(url.pathname)) return assets(request, env);
    return reply(404, { error: 'not-found' });
  }
  if (!env.DB || !env.EVENT_LIMITER) return reply(503, { error: 'unavailable' });
  const path = url.pathname.slice(mount.length);
  try {
    if (request.method === 'POST') {
      if (request.headers.get('Origin') !== url.origin) return reply(403, { error: 'origin' });
      if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('Content-Type') || '')) return reply(415, { error: 'request' });
      const limit = await env.EVENT_LIMITER.limit({ key: 'dashboard:' + (request.headers.get('CF-Connecting-IP') || 'unknown') });
      if (!limit.success) return reply(429, { error: 'rate-limit' });
      let input;
      try { input = await readBounded(request, 16384); }
      catch (error) { return reply(error.message === 'size' ? 413 : 400, { error: 'request' }); }
      if (authPaths.has(path)) return await dashboardAuth(request, env, path, input, reply);
      if (!await hasDashboardSession(request, env.DB)) return reply(401, { error: 'login-required' });
      if (path === 'profiles') {
        const label = profileLabel(input?.label);
        if (!label) return reply(400, { error: 'profile-name' });
        const id = crypto.randomUUID();
        const result = await env.DB.prepare(`INSERT INTO test_browser_profiles (id,label)
          SELECT ?,? WHERE (SELECT count(*) FROM test_browser_profiles)<200`).bind(id, label).run();
        if (!result.meta?.changes) return reply(409, { error: 'profile-limit' });
        return reply(201, { id, label });
      }
      if (profileActions.has(path)) {
        const { status, error } = await changeBrowserProfile(env.DB, path.slice('profiles/'.length), input);
        return reply(status, error ? { error } : { ok: true });
      }
      if (path === 'registration') {
        const application = applications.find(app => app.id === input?.application);
        if (application?.id !== 'md2pdf' || typeof input.profile !== 'string' || input.profile.length !== 36) return reply(400, { error: 'registration' });
        const profile = await env.DB.prepare('SELECT id FROM test_browser_profiles WHERE id=?').bind(input.profile).first();
        if (!profile || typeof input.site !== 'string' || !Object.hasOwn(registrationSites, input.site)) return reply(400, { error: 'registration' });
        const link = await issueRegistration(env.DB, input.site, profile.id);
        return link ? reply(201, { link }) : reply(429, { error: 'registration-limit' });
      }
      return reply(404, { error: 'not-found' });
    }
    if (request.method !== 'GET') return reply(405, { error: 'method' });
    if (!await hasDashboardSession(request, env.DB)) return reply(401, { error: 'login-required' });
    if (path === 'applications') return reply(200, { applications: applications.map(({ id, name, capabilities }) => ({ id, name, capabilities })) });
    if (path === 'profiles') {
      const { results } = await env.DB.prepare(`SELECT p.id,p.label,l.application,l.site
        FROM test_browser_profiles p LEFT JOIN test_browser_profile_links l ON l.profile_id=p.id
        GROUP BY p.id,l.application,l.site ORDER BY p.label,p.id,l.application,l.site LIMIT 600`).all();
      return reply(200, { profiles: results, sites: Object.keys(registrationSites) });
    }
    if (path !== 'report') return reply(404, { error: 'not-found' });
    const application = applications.find(app => app.id === url.searchParams.get('application'));
    const days = Number(url.searchParams.get('days'));
    if (!application || !periods.has(days)) return reply(400, { error: 'request' });
    const snapshot = await reportSnapshot(env.DB, application.id, days, generatedAt =>
      loadApplicationReport(application, { env, days, generatedAt }));
    return snapshot ? reply(200, snapshot) : reply(202, { pending: true }, { 'Retry-After': '3' });
  } catch {
    return reply(503, { error: 'unavailable' });
  }
}
