CREATE TABLE IF NOT EXISTS dashboard_credentials (
  id TEXT PRIMARY KEY,
  public_key TEXT NOT NULL,
  counter INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS dashboard_challenges (
  digest TEXT PRIMARY KEY,
  challenge TEXT NOT NULL,
  action TEXT NOT NULL CHECK (action IN ('register','login')),
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS dashboard_sessions (
  digest TEXT PRIMARY KEY,
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS analytics_snapshots (
  application TEXT NOT NULL,
  days INTEGER NOT NULL,
  payload TEXT,
  saved_at INTEGER NOT NULL DEFAULT 0,
  lease TEXT,
  lease_until INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (application, days)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS test_browser_profiles (
  id TEXT PRIMARY KEY,
  label TEXT NOT NULL CHECK (length(label) BETWEEN 1 AND 50)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS test_browser_profile_links (
  application TEXT NOT NULL,
  site TEXT NOT NULL,
  visitor_id TEXT NOT NULL,
  profile_id TEXT NOT NULL REFERENCES test_browser_profiles(id),
  PRIMARY KEY (application, site, visitor_id)
) WITHOUT ROWID;

ALTER TABLE test_browser_registration_grants ADD COLUMN profile_id TEXT REFERENCES test_browser_profiles(id);
