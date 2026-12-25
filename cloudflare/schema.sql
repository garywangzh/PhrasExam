CREATE TABLE IF NOT EXISTS shared_examples (
  id TEXT PRIMARY KEY,
  expression TEXT NOT NULL,
  meaning TEXT NOT NULL DEFAULT '',
  sentence TEXT NOT NULL,
  edit_token_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_shared_examples_updated ON shared_examples(updated_at DESC);

CREATE TABLE IF NOT EXISTS rate_events (
  ip_hash TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_rate_events_lookup ON rate_events(ip_hash, created_at);
