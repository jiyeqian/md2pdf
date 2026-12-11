CREATE TABLE IF NOT EXISTS test_browser_registration_grants (
  digest TEXT PRIMARY KEY,
  site TEXT NOT NULL CHECK (site IN ('official-static', 'official-server', 'local')),
  expires_at INTEGER NOT NULL
) WITHOUT ROWID;
