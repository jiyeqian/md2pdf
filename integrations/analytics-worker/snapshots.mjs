const lifetime = 300;
const currentTime = () => Math.floor(Date.now() / 1000);

export async function reportSnapshot(db, application, days, load) {
  const read = () => db.prepare('SELECT payload,saved_at FROM analytics_snapshots WHERE application=? AND days=?')
    .bind(application, days).first();
  const cached = await read();
  const now = currentTime();
  if (cached?.payload && now - cached.saved_at < lifetime) return { ...JSON.parse(cached.payload), cache: 'hit' };
  const lease = crypto.randomUUID();
  const acquired = await db.prepare(`INSERT INTO analytics_snapshots (application,days,lease,lease_until)
    VALUES (?,?,?,?) ON CONFLICT(application,days) DO UPDATE SET lease=excluded.lease,lease_until=excluded.lease_until
    WHERE analytics_snapshots.lease_until<=? AND analytics_snapshots.saved_at<=?`)
    .bind(application, days, lease, now + 90, now, now - lifetime).run();
  if (!acquired.meta?.changes) {
    const latest = await read();
    return latest?.payload ? { ...JSON.parse(latest.payload), cache: now - latest.saved_at < lifetime ? 'hit' : 'stale' } : null;
  }
  try {
    const snapshot = await load(new Date(now * 1000).toISOString());
    const published = await db.prepare(`UPDATE analytics_snapshots SET payload=?,saved_at=?,lease=NULL,lease_until=0
      WHERE application=? AND days=? AND lease=?`)
      .bind(JSON.stringify(snapshot), now, application, days, lease).run();
    return published.meta?.changes ? { ...snapshot, cache: 'miss' } : null;
  } catch (error) {
    // Retain the lease until it expires so repeated requests after a D1
    // quota or provider failure cannot retry an expensive report immediately.
    if (cached?.payload) {
      const latest = await read();
      if (latest?.payload) return { ...JSON.parse(latest.payload), cache: 'stale' };
    }
    throw error;
  }
}
