import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { upsertCase } from '../src/cases';
import { addEvidence, claimVehicle, recordSighting } from '../src/claims';
import type { ControlApi } from '../src/index';
import { confirmDelivery, markPayoutSent, orderPayout } from '../src/ledger';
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
const control = () => exports.ControlApi as unknown as ControlApi;
const hash = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

/** A delivered, invoiced vehicle whose agent waits for the bank's payment. */
async function invoicedDelivery() {
  await payoutRule(5000);
  const partner = await activePartner({ default_kurus: 1_000_000, rules: [] });
  const agent = await activeAgent();
  const vin = randomVin();
  const plate = randomPlate();
  unwrap(await upsertCase(db(), partner, caseInput({ vin, plate }), 'partner:u1', T0));
  const vehicle = await db()
    .prepare('SELECT id FROM vehicles WHERE vin = ?')
    .bind(vin)
    .first<{ id: string }>();
  const claim = unwrap(await claimVehicle(db(), agent, vehicle?.id ?? '', T0 + 10));
  const seen = T0 + HOUR;
  unwrap(await recordSighting(db(), agent, claim.id, { lat: 41, lng: 29, taken_at: seen }, seen));
  for (const kind of ['scene', 'yediemin_receipt'] as const) {
    const file = { kind, file_ref: `r2://${kind}`, sha256: hash() };
    unwrap(await addEvidence(db(), agent, claim.id, file, seen));
  }
  const delivery = unwrap(await confirmDelivery(db(), 'staff-1', claim.id, T0 + 2 * HOUR));
  const invoice = unwrap(await control().issueInvoice('staff-1', partner.id));
  return { partner, agent, plate, invoice, payoutId: delivery.payout.id };
}

const receive = (d: Awaited<ReturnType<typeof invoicedDelivery>>) =>
  control().recordReceipt('staff-2', {
    partnerId: d.partner.id,
    invoiceId: d.invoice.id,
    amountKurus: d.invoice.total_kurus,
    valueDate: '2026-12-23',
    bankRef: `EFT-${d.invoice.id}`,
    source: 'manual',
  });

const payout = (id: string) =>
  db()
    .prepare('SELECT status, document_no, document_at FROM payouts WHERE id = ?')
    .bind(id)
    .first<{ status: string; document_no: string | null; document_at: number | null }>();

// Through ControlApi, as Merkez calls it: its own queries and emails run too, not only ledger.ts.
describe('from the bank’s payment to the agent’s, through ControlApi', () => {
  it('records the payment of an invoice and readies the payout', async () => {
    const d = await invoicedDelivery();
    expect(unwrap(await receive(d)).invoice_paid).toBe(true);
    expect((await payout(d.payoutId))?.status).toBe('ready');
  });

  it('asks an agent with a tax registration for their document once the invoice is paid', async () => {
    const d = await invoicedDelivery();
    await db()
      .prepare(
        `UPDATE payouts SET document_kind = 'e_smm', tax_class = 'professional' WHERE id = ?`,
      )
      .bind(d.payoutId)
      .run();
    expect(unwrap(await receive(d)).invoice_paid).toBe(true);
    expect((await payout(d.payoutId))?.status).toBe('ready');
  });

  it('numbers the gider pusulası once: sent again or paid, it keeps its number and date', async () => {
    const d = await invoicedDelivery();
    unwrap(await receive(d));
    const first = unwrap(await control().sendGiderPusulasi('staff-1', d.payoutId));
    expect(first.document_no).toMatch(/^GP-\d{4}-\d{6}$/);
    const prepared = await payout(d.payoutId);
    expect(prepared?.document_no).toBe(first.document_no);

    const again = unwrap(await control().sendGiderPusulasi('staff-1', d.payoutId));
    expect(again.document_no).toBe(first.document_no);

    const later = (prepared?.document_at ?? 0) + 24 * HOUR;
    unwrap(await orderPayout(db(), 'staff-2', d.payoutId, later));
    unwrap(await markPayoutSent(db(), 'staff-2', d.payoutId, `PAY-${d.payoutId}`, later));
    expect(await payout(d.payoutId)).toEqual({
      status: 'sent',
      document_no: first.document_no,
      document_at: prepared?.document_at,
    });
  });
});
