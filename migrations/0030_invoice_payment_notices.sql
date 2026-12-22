-- Partner payment notices on unpaid invoices: companies can inform Emanet (via Kurumsal UI or
-- /api/v1) that an invoice for delivered vehicles has been paid. Only Merkez can verify the bank
-- statement and mark the invoice as paid (recordReceipt).

ALTER TABLE invoices ADD COLUMN payment_notice_at INTEGER;
ALTER TABLE invoices ADD COLUMN payment_notice_ref TEXT;
ALTER TABLE invoices ADD COLUMN payment_notice_amount_kurus INTEGER;
ALTER TABLE invoices ADD COLUMN payment_notice_value_date TEXT;
ALTER TABLE invoices ADD COLUMN payment_notice_note TEXT;
ALTER TABLE invoices ADD COLUMN payment_notice_by TEXT;
