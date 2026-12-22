import { describe, expect, it } from 'vitest';
import { upsertCase } from '../src/cases';
import { addEvidence, claimVehicle, recordSighting } from '../src/claims';
import { confirmDelivery, issueInvoice, notifyInvoicePayment, recordReceipt } from '../src/ledger';
import { invoices as partnerInvoices, partnerUninvoiced } from '../src/partner-views';
import {
  activeAgent,
  activePartner,
  caseInput,
  db,
  payoutRule,
  randomPlate,
  randomVin,
  T0,
  unwrap,
} from './helpers';

const HOUR = 3600;
const hash = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

describe('partner invoice creation and payment notice flow', () => {
  it('lets a partner create an invoice with e-Fatura number, submit a payment notice without marking paid, and only Merkez marks paid', async () => {
    await payoutRule(5000);
    const partner = await activePartner({ default_kurus: 1_000_000, rules: [] });
    const agent = await activeAgent();
    const vin = randomVin();
    const plate = randomPlate();
    const added = unwrap(
      await upsertCase(db(), partner, caseInput({ vin, plate }), 'partner:u1', T0),
    );
    const vehicle = await db()
      .prepare('SELECT id FROM vehicles WHERE vin = ?')
      .bind(vin)
      .first<{ id: string }>();
    expect(vehicle).toBeTruthy();
    const vehicleId = vehicle?.id ?? '';

    const claim = unwrap(await claimVehicle(db(), agent, vehicleId, T0 + 10));
    unwrap(
      await recordSighting(
        db(),
        agent,
        claim.id,
        { lat: 41, lng: 29, taken_at: T0 + HOUR },
        T0 + HOUR,
      ),
    );
    unwrap(
      await addEvidence(
        db(),
        agent,
        claim.id,
        { kind: 'scene', file_ref: 'r2://1', sha256: hash() },
        T0 + HOUR,
      ),
    );
    unwrap(
      await addEvidence(
        db(),
        agent,
        claim.id,
        { kind: 'yediemin_receipt', file_ref: 'r2://2', sha256: hash() },
        T0 + 2 * HOUR,
      ),
    );
    unwrap(await confirmDelivery(db(), 'staff-1', claim.id, T0 + 3 * HOUR));

    // 1. Partner sees delivered vehicle as uninvoiced.
    const uninv = unwrap(await partnerUninvoiced(db(), partner));
    expect(uninv.count).toBe(1);
    expect(uninv.cases[0]?.case_id).toBe(added.id);

    // 2. Partner creates invoice directly with an e-Fatura number.
    const created = unwrap(
      await issueInvoice(db(), 'user:p1', partner.id, T0 + 4 * HOUR, {
        number: 'EAR2026000000777',
        actorKind: 'partner',
      }),
    );
    expect(created.number).toBe('EAR2026000000777');
    expect(created.cases).toEqual([added.id]);

    // 3. Unpaid invoices list returns it.
    const unpaid = unwrap(await partnerInvoices(db(), partner, 'unpaid'));
    expect(unpaid.some((i) => i.id === created.id && i.status === 'issued')).toBe(true);

    // 4. Partner informs Emanet that the invoice has been paid (status MUST remain 'issued').
    const noticed = unwrap(
      await notifyInvoicePayment(
        db(),
        partner.id,
        'service_account:sa-1',
        created.id,
        {
          bank_ref: 'EFT-2026-889911',
          value_date: '2026-12-23',
          note: 'Havale gönderildi',
        },
        T0 + 5 * HOUR,
      ),
    );
    expect(noticed.status).toBe('issued');
    expect(noticed.payment_notice_ref).toBe('EFT-2026-889911');
    expect(noticed.payment_notice_amount_kurus).toBe(created.total_kurus);

    const stillUnpaid = unwrap(await partnerInvoices(db(), partner, 'unpaid'));
    const row = stillUnpaid.find((i) => i.id === created.id);
    expect(row?.status).toBe('issued');
    expect(row?.payment_notice_ref).toBe('EFT-2026-889911');

    // 5. Only Merkez marks it paid via recordReceipt.
    const receipt = unwrap(
      await recordReceipt(
        db(),
        'staff-2',
        {
          partnerId: partner.id,
          invoiceId: created.id,
          amountKurus: created.total_kurus,
          valueDate: '2026-12-23',
          bankRef: 'EFT-2026-889911',
          source: 'manual',
        },
        T0 + 6 * HOUR,
      ),
    );
    expect(receipt.invoice_paid).toBe(true);

    // 6. Paid invoice rejects further payment notices.
    const afterPaid = await notifyInvoicePayment(
      db(),
      partner.id,
      'service_account:sa-1',
      created.id,
      { bank_ref: 'EFT-2026-999999' },
      T0 + 7 * HOUR,
    );
    expect(afterPaid).toMatchObject({ ok: false, error: 'invoice_already_paid' });
  });
});
