import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse, verifyRegistrationResponse } from '@simplewebauthn/server';

const cookieName = '__Host-md-stats';
const tokenPattern = /^[a-f0-9]{64}$/;
const encoder = new TextEncoder();
const userID = encoder.encode('qianjiye-stats-maintainer');
const hex = value => Array.from(new Uint8Array(value), byte => byte.toString(16).padStart(2, '0')).join('');
const digest = async value => hex(await crypto.subtle.digest('SHA-256', encoder.encode(value)));
const token = () => hex(crypto.getRandomValues(new Uint8Array(32)));
const now = () => Math.floor(Date.now() / 1000);
const duration = 12 * 3600;
const cookie = (value, age) => `${cookieName}=${value}; Path=/; HttpOnly; Secure; SameSite=Strict; Max-Age=${age}`;
const sessionToken = request => request.headers.get('Cookie')?.split(';').map(entry => entry.trim()).find(entry => entry.startsWith(cookieName + '='))?.slice(cookieName.length + 1);
const decode = value => Uint8Array.from(atob(value), char => char.charCodeAt(0));
const encode = value => btoa(String.fromCharCode(...value));

export async function hasDashboardSession(request, db) {
  const value = sessionToken(request);
  return tokenPattern.test(value ?? '') && !!await db.prepare(
    'SELECT 1 FROM dashboard_sessions WHERE digest=? AND expires_at>?'
  ).bind(await digest(value), now()).first();
}

async function hasEnrollmentKey(input, key) {
  if (!tokenPattern.test(key ?? '') || typeof input !== 'string' || !tokenPattern.test(input)) return false;
  const [left, right] = await Promise.all([digest(input), digest(key)]);
  let different = 0;
  for (let index = 0; index < left.length; index++) different |= left.charCodeAt(index) ^ right.charCodeAt(index);
  return different === 0;
}

export async function dashboardAuth(request, env, path, input, reply) {
  const url = new URL(request.url);
  const db = env.DB;
  if (path === 'logout') {
    const value = sessionToken(request);
    if (tokenPattern.test(value ?? '')) await db.prepare('DELETE FROM dashboard_sessions WHERE digest=?').bind(await digest(value)).run();
    return reply(200, { ok: true }, { 'Set-Cookie': cookie('', 0) });
  }
  const action = path.startsWith('register/') ? 'register' : 'login';
  if (action === 'register' && !await hasEnrollmentKey(input?.enrollmentKey, env.ANALYTICS_DASHBOARD_ENROLLMENT_KEY)) {
    return reply(403, { error: 'enrollment-denied' });
  }
  if (path.endsWith('/options')) {
    const { results } = await db.prepare('SELECT id FROM dashboard_credentials ORDER BY id LIMIT 16').all();
    if (action === 'register' && results.length >= 16) return reply(409, { error: 'credential-limit' });
    if (action === 'login' && !results.length) return reply(409, { error: 'enrollment-required' });
    const credentials = results.map(({ id }) => ({ id }));
    const options = action === 'register' ? await generateRegistrationOptions({
      rpName: '使用统计', rpID: url.hostname, userID, userName: 'maintainer', attestationType: 'none',
      supportedAlgorithmIDs: [-7, -257], excludeCredentials: credentials,
      authenticatorSelection: { residentKey: 'required', userVerification: 'required' }, timeout: 120000,
    }) : await generateAuthenticationOptions({
      rpID: url.hostname, allowCredentials: credentials, userVerification: 'required', timeout: 120000,
    });
    const attempt = token();
    await db.batch([
      db.prepare('DELETE FROM dashboard_challenges WHERE expires_at<=?').bind(now()),
      db.prepare(`INSERT INTO dashboard_challenges (digest,challenge,action,expires_at)
        SELECT ?,?,?,? WHERE (SELECT count(*) FROM dashboard_challenges)<200`)
        .bind(await digest(attempt), options.challenge, action, now() + 180),
    ]).then(([, inserted]) => {
      if (!inserted.meta?.changes) throw new Error('challenge-capacity');
    });
    return reply(200, { options, attempt });
  }
  if (!tokenPattern.test(input?.attempt ?? '') || typeof input?.credential?.id !== 'string') return reply(400, { error: 'request' });
  const challenge = await db.prepare('DELETE FROM dashboard_challenges WHERE digest=? AND action=? AND expires_at>? RETURNING challenge')
    .bind(await digest(input.attempt), action, now()).first();
  if (!challenge) return reply(403, { error: 'challenge-expired' });
  const verification = {
    response: input.credential, expectedChallenge: challenge.challenge,
    expectedOrigin: url.origin, expectedRPID: url.hostname, requireUserVerification: true,
  };
  if (action === 'register') {
    const result = await verifyRegistrationResponse(verification).catch(() => null);
    if (!result?.verified) return reply(403, { error: 'credential-rejected' });
    const { id, publicKey, counter } = result.registrationInfo.credential;
    const inserted = await db.prepare(`INSERT INTO dashboard_credentials (id,public_key,counter)
      SELECT ?,?,? WHERE (SELECT count(*) FROM dashboard_credentials)<16 ON CONFLICT(id) DO NOTHING`)
      .bind(id, encode(publicKey), counter).run();
    if (!inserted.meta?.changes) return reply(409, { error: 'credential-limit' });
  } else {
    const stored = await db.prepare('SELECT public_key,counter FROM dashboard_credentials WHERE id=?').bind(input.credential.id).first();
    if (!stored) return reply(403, { error: 'credential-rejected' });
    const result = await verifyAuthenticationResponse({
      ...verification, credential: { id: input.credential.id, counter: stored.counter, publicKey: decode(stored.public_key) },
    }).catch(() => null);
    if (!result?.verified) return reply(403, { error: 'credential-rejected' });
    const { newCounter } = result.authenticationInfo;
    const updated = await db.prepare('UPDATE dashboard_credentials SET counter=? WHERE id=? AND counter=?')
      .bind(newCounter, input.credential.id, stored.counter).run();
    if (!updated.meta?.changes) return reply(403, { error: 'credential-rejected' });
  }
  const session = token();
  const [, created] = await db.batch([
    db.prepare('DELETE FROM dashboard_sessions WHERE expires_at<=?').bind(now()),
    db.prepare(`INSERT INTO dashboard_sessions (digest,expires_at)
      SELECT ?,? WHERE (SELECT count(*) FROM dashboard_sessions)<200`).bind(await digest(session), now() + duration),
  ]);
  if (!created.meta?.changes) return reply(429, { error: 'session-capacity' });
  return reply(200, { ok: true }, { 'Set-Cookie': cookie(session, duration) });
}
