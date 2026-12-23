-- Taxes staff have paid to the tax office (docs/ACCOUNTING.md, "What is owed"): one row per tax and
-- period, with what was really paid. Not a journal entry: the accountant's return decides the
-- amount and the accountant books it. A wrong mark is removed; the audit log keeps both.
CREATE TABLE tax_payments (
  tax TEXT NOT NULL CHECK (tax IN ('withholding', 'vat', 'provisional')),
  period TEXT NOT NULL, -- '2026-12', or '2026-Q4' for provisional corporate tax
  amount_kurus INTEGER NOT NULL CHECK (amount_kurus >= 0),
  paid_on TEXT NOT NULL,
  reference TEXT,
  recorded_by TEXT NOT NULL,
  recorded_at INTEGER NOT NULL,
  PRIMARY KEY (tax, period)
);
