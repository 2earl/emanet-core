-- Emails that couldn't be sent, by address (Merkez → System): an address Cloudflare suppressed
-- after a bounce or a spam complaint, or any other refusal. The row goes when a later email to
-- the address is accepted, or 90 days after its last failure (src/mail.ts, retention).
CREATE TABLE mail_failures (
  address TEXT PRIMARY KEY,   -- lower-cased
  code TEXT NOT NULL,         -- the sending error's code, e.g. E_RECIPIENT_SUPPRESSED
  failures INTEGER NOT NULL,
  first_at INTEGER NOT NULL,
  last_at INTEGER NOT NULL
) STRICT;
