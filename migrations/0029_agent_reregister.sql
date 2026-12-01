-- Distinguish staff bans (permanent) from KVKK data-removal erasures so erased agents who were
-- not banned can register again with a fresh application.
ALTER TABLE agents ADD COLUMN banned_at INTEGER;

UPDATE agents
SET banned_at = updated_at
WHERE status = 'banned' AND erased_at IS NULL AND banned_at IS NULL;
