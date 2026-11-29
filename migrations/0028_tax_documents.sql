-- What tax law wants for each payment to an agent, and the VAT a bank withholds on our invoices
-- (docs/DESIGN.md §7, docs/ACCOUNTING.md). Rates live in settings; the accountant confirms them.

-- Within a tax profile, the agent's regime: decides the document and the withholding.
--   individual  → non_taxpayer (gider pusulası, GVK 94/2-b) | esnaf_exempt (gider pusulası, GVK 94/13-d)
--   sole_trader → commercial (e-Fatura/e-Arşiv, no withholding) | professional (e-SMM, GVK 94/2-b)
--   company     → NULL (e-Fatura, no withholding)
ALTER TABLE agents ADD COLUMN tax_regime TEXT
  CHECK (tax_regime IS NULL OR tax_regime IN ('non_taxpayer', 'esnaf_exempt', 'commercial', 'professional'));

-- Fixed on the payout when the fee is booked, so a later change of profile changes nothing paid.
ALTER TABLE payouts ADD COLUMN tax_class TEXT;
ALTER TABLE payouts ADD COLUMN document_kind TEXT
  CHECK (document_kind IS NULL OR document_kind IN ('gider_pusulasi', 'e_smm', 'e_fatura'));
ALTER TABLE payouts ADD COLUMN withholding_bp INTEGER NOT NULL DEFAULT 0;
ALTER TABLE payouts ADD COLUMN withholding_basis TEXT;
-- VAT on the agent's own invoice or e-SMM, deductible once the document is in (account 191).
ALTER TABLE payouts ADD COLUMN kdv_kurus INTEGER NOT NULL DEFAULT 0;
-- The agent's e-Fatura/e-SMM number, or the number of the gider pusulası we issue on payment.
ALTER TABLE payouts ADD COLUMN document_no TEXT;
ALTER TABLE payouts ADD COLUMN document_at INTEGER;
ALTER TABLE payouts ADD COLUMN document_by TEXT;
CREATE UNIQUE INDEX payouts_document ON payouts (document_kind, document_no) WHERE document_no IS NOT NULL;

-- KDV tevkifatı by the buyer, in tenths (5 = 5/10). Banks are "belirlenmiş alıcılar" and withhold
-- 5/10 of the VAT on services not listed elsewhere (KDV GUT I/C-2.1.3.1/b, 2.1.3.4.1).
ALTER TABLE partners ADD COLUMN kdv_withholding_tenths INTEGER NOT NULL DEFAULT 0
  CHECK (kdv_withholding_tenths BETWEEN 0 AND 10);
UPDATE partners SET kdv_withholding_tenths = 5 WHERE kind = 'bank';
ALTER TABLE invoices ADD COLUMN kdv_withholding_tenths INTEGER NOT NULL DEFAULT 0;
-- The part of kdv_kurus the buyer pays to the tax office itself; total_kurus is what the buyer pays us.
ALTER TABLE invoices ADD COLUMN kdv_withheld_kurus INTEGER NOT NULL DEFAULT 0;
