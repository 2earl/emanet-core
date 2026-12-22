-- An active agent's IBAN and way of being paid change only when staff approve it
-- (src/payout-changes.ts, docs/DESIGN.md §22). Until then the agents row keeps what was checked,
-- and payments go on to it. A part the agent doesn't change is NULL here.
CREATE TABLE agent_payout_changes (
  id TEXT PRIMARY KEY,
  agent_id TEXT NOT NULL REFERENCES agents (user_id),
  iban TEXT,                       -- the new IBAN, or NULL when it stays
  tax_profile TEXT CHECK (tax_profile IS NULL OR tax_profile IN ('individual', 'sole_trader', 'company')),
  tax_regime TEXT CHECK (tax_regime IS NULL OR tax_regime IN ('non_taxpayer', 'esnaf_exempt', 'commercial', 'professional')),
  vkn TEXT,                        -- with tax_profile only
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'rejected', 'withdrawn')),
  note TEXT,                       -- why staff refused it, in words the agent reads
  created_at INTEGER NOT NULL,
  decided_at INTEGER,
  decided_by TEXT,
  CHECK (iban IS NOT NULL OR tax_profile IS NOT NULL)
) STRICT;
-- One change waits at a time; a newer one takes its place.
CREATE UNIQUE INDEX agent_payout_changes_pending ON agent_payout_changes (agent_id) WHERE status = 'pending';
CREATE INDEX agent_payout_changes_agent ON agent_payout_changes (agent_id, created_at);
