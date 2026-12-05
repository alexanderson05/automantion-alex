CREATE TABLE business_connections (
  connection_id TEXT PRIMARY KEY,
  owner_id INTEGER NOT NULL,
  owner_username TEXT NOT NULL,
  is_enabled INTEGER NOT NULL CHECK (is_enabled IN (0, 1)),
  can_reply INTEGER NOT NULL CHECK (can_reply IN (0, 1)),
  connected_at_ms INTEGER NOT NULL,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  event_update_id INTEGER,
  event_seen_at_ms INTEGER
);

CREATE TABLE chat_state (
  owner_id INTEGER NOT NULL,
  chat_id INTEGER NOT NULL,
  connection_id TEXT NOT NULL REFERENCES business_connections(connection_id),
  first_contact_at_ms INTEGER NOT NULL,
  last_intro_at_ms INTEGER,
  last_faq_at_ms INTEGER,
  faq_sent_at_ms TEXT NOT NULL DEFAULT '{}',
  last_fallback_at_ms INTEGER,
  last_media_at_ms INTEGER,
  lease_token TEXT,
  lease_until_ms INTEGER NOT NULL DEFAULT 0,
  created_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (owner_id, chat_id)
);

CREATE TABLE processed_updates (
  update_id INTEGER PRIMARY KEY,
  status TEXT NOT NULL CHECK (
    status IN ('processing', 'sending', 'retry', 'done', 'ignored', 'failed', 'uncertain')
  ),
  lease_token TEXT,
  available_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  error_code TEXT
);
CREATE INDEX processed_updates_expiry ON processed_updates(updated_at_ms);

CREATE TABLE telegram_cooldown (
  singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
  retry_at_ms INTEGER NOT NULL
);
INSERT INTO telegram_cooldown (singleton, retry_at_ms) VALUES (1, 0);
