ALTER TABLE chat_state ADD COLUMN last_playful_at_ms INTEGER;
ALTER TABLE chat_state ADD COLUMN last_playful_signal TEXT;
ALTER TABLE chat_state ADD COLUMN playful_variants TEXT NOT NULL DEFAULT '{}';
