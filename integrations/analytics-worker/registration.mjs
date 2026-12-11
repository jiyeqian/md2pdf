import { validateVisitorId } from '../../web/analytics-schema.mjs';
import { registrationFragment, registrationPath, registrationSites, registrationToken } from '../../web/analytics-registration.mjs';

const encoder = new TextEncoder();
const sitesByOrigin = new Map(Object.entries(registrationSites).map(([site, url]) => [new URL(url).origin, site]));
const digest = value => crypto.subtle.digest('SHA-256', encoder.encode(value));
const hex = bytes => Array.from(new Uint8Array(bytes), byte => byte.toString(16).padStart(2, '0')).join('');

export async function issueRegistration(db, site, profileId) {
  if (typeof site !== 'string' || !Object.hasOwn(registrationSites, site)) return null;
  const token = hex(crypto.getRandomValues(new Uint8Array(32)));
  const [, inserted] = await db.batch([
    db.prepare('DELETE FROM test_browser_registration_grants WHERE expires_at <= unixepoch()'),
    db.prepare(`INSERT INTO test_browser_registration_grants (digest,site,expires_at,profile_id)
      SELECT ?,?,unixepoch()+300,? WHERE (SELECT count(*) FROM test_browser_registration_grants)<200`)
      .bind(hex(await digest(token)), site, profileId),
  ]);
  if (!inserted.meta?.changes) return null;
  const link = new URL(registrationSites[site]);
  link.hash = registrationFragment + token;
  return link.href;
}

export async function testBrowserRegistration(request, env, readBounded, response) {
  const origin = request.headers.get('Origin');
  const site = sitesByOrigin.get(origin);
  const reply = (status, body) => response(status, site ? origin : null, body);
  if (!site) return reply(403);
  if (request.method === 'OPTIONS') {
    if (request.headers.get('Access-Control-Request-Method') !== 'POST' ||
        !/^(content-type)?$/i.test(request.headers.get('Access-Control-Request-Headers') ?? '')) return reply(403);
    return reply(204);
  }
  if (request.method !== 'POST') return reply(405);
  if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.headers.get('Content-Type') ?? '')) return reply(415);
  try {
    if (!env.DB || !env.EVENT_LIMITER) return reply(503);
    const limit = await env.EVENT_LIMITER.limit({ key: 'registration:' + (request.headers.get('CF-Connecting-IP') || 'unknown') });
    if (!limit.success) return reply(429);
    let input;
    try { input = await readBounded(request); }
    catch (error) { return reply(error.message === 'size' ? 413 : 400); }
    const visitor = validateVisitorId(input?.visitorId);
    if (!visitor || typeof input.token !== 'string' || !registrationToken.test(input.token) || Object.keys(input).length !== 2) return reply(400);
    const grant = hex(await digest(input.token));
    const now = Math.floor(Date.now() / 1000);
    // D1 batches run atomically. A full list leaves the grant intact, and a
    // previously registered browser consumes the grant without changing its label.
    const [, , , consumed] = await env.DB.batch([
      env.DB.prepare(`INSERT INTO test_browsers (site,visitor_id)
        SELECT site,? FROM test_browser_registration_grants
        WHERE digest=? AND site=? AND expires_at>?
          AND (SELECT count(*) FROM test_browsers)<200
        ON CONFLICT (site,visitor_id) DO NOTHING`).bind(visitor, grant, site, now),
      env.DB.prepare(`INSERT INTO test_browser_profile_links (application,site,visitor_id,profile_id)
        SELECT 'md2pdf',site,?,profile_id FROM test_browser_registration_grants
        WHERE digest=? AND site=? AND expires_at>? AND profile_id IS NOT NULL
          AND EXISTS (SELECT 1 FROM test_browsers WHERE site=? AND visitor_id=?)
        ON CONFLICT (application,site,visitor_id) DO UPDATE SET profile_id=excluded.profile_id`)
        .bind(visitor, grant, site, now, site, visitor),
      env.DB.prepare(`UPDATE analytics_snapshots SET payload=NULL,saved_at=0,lease=NULL,lease_until=0
        WHERE application='md2pdf'
          AND EXISTS (SELECT 1 FROM test_browser_registration_grants WHERE digest=? AND site=? AND expires_at>?)
          AND EXISTS (SELECT 1 FROM test_browsers WHERE site=? AND visitor_id=?)`)
        .bind(grant, site, now, site, visitor),
      env.DB.prepare(`DELETE FROM test_browser_registration_grants
        WHERE digest=? AND site=? AND expires_at>?
          AND EXISTS (SELECT 1 FROM test_browsers WHERE site=? AND visitor_id=?)`).bind(grant, site, now, site, visitor),
    ]);
    return reply(consumed.meta?.changes ? 204 : 409);
  } catch {
    return reply(503);
  }
}
