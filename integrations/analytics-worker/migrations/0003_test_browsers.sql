CREATE TABLE IF NOT EXISTS test_browsers (
  site TEXT NOT NULL CHECK (site IN ('official-static','official-server','local','self-hosted')),
  visitor_id TEXT NOT NULL CHECK (
    length(visitor_id) = 36
    AND visitor_id = lower(visitor_id)
    AND visitor_id NOT GLOB '*[^0-9a-f-]*'
    AND substr(visitor_id,9,1) = '-'
    AND substr(visitor_id,14,1) = '-'
    AND substr(visitor_id,19,1) = '-'
    AND substr(visitor_id,24,1) = '-'
    AND substr(visitor_id,15,1) = '4'
    AND substr(visitor_id,20,1) GLOB '[89ab]'
    AND length(replace(visitor_id,'-','')) = 32
  ),
  label TEXT NOT NULL DEFAULT '' CHECK (length(label) <= 50),
  PRIMARY KEY (site, visitor_id)
) WITHOUT ROWID;
