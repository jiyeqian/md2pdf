import { validateVisitorId } from '../../web/analytics-schema.mjs';
import { registrationSites } from '../../web/analytics-registration.mjs';

export function profileLabel(value) {
  const label = typeof value === 'string' ? value.trim() : '';
  return label && [...label].length <= 50 && !label.includes('\0') ? label : null;
}

export async function changeBrowserProfile(db, action, input) {
  const profile = validateVisitorId(input?.profile);
  if (!profile) return { status: 400, error: 'profile-request' };
  if (action === 'rename') {
    const label = profileLabel(input.label);
    if (!label) return { status: 400, error: 'profile-name' };
    const result = await db.prepare('UPDATE test_browser_profiles SET label=? WHERE id=?').bind(label, profile).run();
    return result.meta?.changes ? { status: 200 } : { status: 404, error: 'profile-not-found' };
  }

  const unlink = action === 'unlink';
  if (unlink && (input.application !== 'md2pdf' || typeof input.site !== 'string' || !Object.hasOwn(registrationSites, input.site))) {
    return { status: 400, error: 'profile-request' };
  }
  const linkFilter = unlink ? 'profile_id=? AND application=? AND site=?' : 'profile_id=?';
  const linkArgs = unlink ? [profile, input.application, input.site] : [profile];
  const grants = unlink
    ? db.prepare('DELETE FROM test_browser_registration_grants WHERE profile_id=? AND site=?').bind(profile, input.site)
    : db.prepare('DELETE FROM test_browser_registration_grants WHERE profile_id=?').bind(profile);

  // Cancel any report refresh in progress and remove only exclusions owned by
  // these links, in the same transaction as revoking their outstanding grants.
  const statements = [
    db.prepare(`UPDATE analytics_snapshots SET payload=NULL,saved_at=0,lease=NULL,lease_until=0
      WHERE application IN (SELECT application FROM test_browser_profile_links WHERE ${linkFilter})`).bind(...linkArgs),
    db.prepare(`DELETE FROM test_browsers WHERE (site,visitor_id) IN (
      SELECT site,visitor_id FROM test_browser_profile_links WHERE application='md2pdf' AND ${linkFilter}
    )`).bind(...linkArgs),
    grants,
    db.prepare(`DELETE FROM test_browser_profile_links WHERE ${linkFilter}`).bind(...linkArgs),
  ];
  if (!unlink) statements.push(db.prepare('DELETE FROM test_browser_profiles WHERE id=?').bind(profile));
  await db.batch(statements);
  return { status: 200 };
}
