-- Tamper evidence for the audit log: once a day ends, its events are hashed in order, chained to
-- the day before. A changed, added or removed event breaks the chain from that day on.
CREATE TABLE audit_seals (
  day       TEXT PRIMARY KEY,   -- YYYY-MM-DD, UTC
  events    INTEGER NOT NULL,
  prev_hash TEXT NOT NULL,      -- the day before's hash; 64 zeros for the first day
  hash      TEXT NOT NULL,
  sealed_at INTEGER NOT NULL
) STRICT;
CREATE TRIGGER audit_seals_immutable BEFORE UPDATE ON audit_seals
BEGIN SELECT RAISE(ABORT, 'audit seals are immutable'); END;
CREATE TRIGGER audit_seals_undeletable BEFORE DELETE ON audit_seals
BEGIN SELECT RAISE(ABORT, 'audit seals are immutable'); END;
