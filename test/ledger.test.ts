import { describe, expect, it } from 'vitest';
import { earnings } from '../src/agents';
import { listPayouts } from '../src/control';
import { getCase, upsertCase } from '../src/cases';
import { addEvidence, claimVehicle, recordSighting } from '../src/claims';
import {
  confirmDelivery,
  issueInvoice,
  journalStatements,
  markPayoutSent,
  orderPayout,
  payoutDocument,
  recordPayoutDocument,
  recordReceipt,
  trialBalance,
} from '../src/ledger';
import { writeSetting } from '../src/settings';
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

/** Two creditors on one vehicle; an agent finds it and gets it into custody. */
async function deliveredScenario() {
  await payoutRule(5000);
  const a = await activePartner({ default_kurus: 1_000_000, rules: [] });
  const b = await activePartner({ default_kurus: 1_500_000, rules: [] });
  const vin = randomVin();
  const plate = randomPlate();
  const caseA = unwrap(await upsertCase(db(), a, caseInput({ vin, plate }), 'u', T0));
  const caseB = unwrap(await upsertCase(db(), b, caseInput({ vin, plate }), 'u', T0));
  const vehicle = await db()
    .prepare('SELECT id FROM vehicles WHERE vin = ?')
    .bind(vin)
    .first<{ id: string }>();
  const agent = await activeAgent();
  const claim = unwrap(await claimVehicle(db(), agent, vehicle?.id ?? '', T0));
  unwrap(
    await recordSighting(
      db(),
      agent,
      claim.id,
      { lat: 41, lng: 29, taken_at: T0 + HOUR },
      T0 + HOUR,
    ),
  );
  return { a, b, caseA, caseB, agent, claim, vehicleId: vehicle?.id ?? '' };
}

async function addCustodyEvidence(agent: string, claimId: string) {
  unwrap(
    await addEvidence(
      db(),
      agent,
      claimId,
      { kind: 'scene', file_ref: 'r2://1', sha256: hash() },
      T0 + HOUR,
    ),
  );
  unwrap(
    await addEvidence(
      db(),
      agent,
      claimId,
      { kind: 'yediemin_receipt', file_ref: 'r2://2', sha256: hash() },
      T0 + 3 * HOUR,
    ),
  );
}

async function balanceOf(code: string): Promise<number> {
  const row = (await trialBalance(db())).find((r) => r.code === code);
  return row ? row.debit_kurus - row.credit_kurus : 0;
}

describe('journal', () => {
  it('refuses unbalanced or malformed entries', () => {
    const entry = (lines: { account: string; debit?: number; credit?: number }[]) => () =>
      journalStatements(db(), { kind: 't', memo: 't', createdBy: 's', lines }, T0);
    expect(
      entry([
        { account: '102', debit: 100 },
        { account: '600', credit: 99 },
      ]),
    ).toThrow(/unbalanced/);
    expect(
      entry([
        { account: '102', debit: 1.5 },
        { account: '600', credit: 1.5 },
      ]),
    ).toThrow(/whole/);
    expect(
      entry([
        { account: '102', debit: 1, credit: 1 },
        { account: '600', credit: 0 },
      ]),
    ).toThrow();
    expect(
      entry([
        { account: '999', debit: 1 },
        { account: '600', credit: 1 },
      ]),
    ).toThrow(/unknown account/);
  });

  it('can never be changed', async () => {
    await db().batch(
      journalStatements(
        db(),
        {
          kind: 't',
          memo: 't',
          createdBy: 's',
          lines: [
            { account: '102', debit: 5 },
            { account: '600', credit: 5 },
          ],
        },
        T0,
      ),
    );
    await expect(
      db().prepare(`UPDATE journal_lines SET debit_kurus = 6 WHERE debit_kurus = 5`).run(),
    ).rejects.toThrow(/immutable/);
    await expect(db().prepare(`DELETE FROM journal_entries`).run()).rejects.toThrow(/immutable/);
  });
});

describe('from delivery to payout', () => {
  it('needs the scene photo and the custody receipt', async () => {
    const { agent, claim } = await deliveredScenario();
    expect(await confirmDelivery(db(), 'staff-1', claim.id, T0 + 4 * HOUR)).toMatchObject({
      error: 'missing_evidence',
      detail: 'scene',
    });
    await addCustodyEvidence(agent, claim.id);
    unwrap(await confirmDelivery(db(), 'staff-1', claim.id, T0 + 4 * HOUR));
    expect(await confirmDelivery(db(), 'staff-1', claim.id, T0 + 4 * HOUR)).toMatchObject({
      error: 'not_found',
    });
  });

  it('delivers every case, pays the agent once on the highest fee, and balances', async () => {
    const { a, b, caseA, caseB, agent, claim, vehicleId } = await deliveredScenario();
    await addCustodyEvidence(agent, claim.id);
    const withheldBefore = await balanceOf('360');
    const delivery = unwrap(await confirmDelivery(db(), 'staff-3', claim.id, T0 + 4 * HOUR));
    expect(delivery.cases.sort()).toEqual([caseA.id, caseB.id].sort());
    // Not registered for tax: a gider pusulası and 20 % withheld (GVK 94/2-b), no VAT.
    expect(delivery.payout).toMatchObject({
      gross_kurus: 750_000,
      withholding_kurus: 150_000,
      kdv_kurus: 0,
      net_kurus: 600_000,
      tax_class: 'non_taxpayer',
      document_kind: 'gider_pusulasi',
    });
    expect(unwrap(await getCase(db(), a.id, caseA.id)).status).toBe('delivered');
    expect(unwrap(await getCase(db(), b.id, caseB.id)).delivered_at).toBe(T0 + 4 * HOUR);
    for (const partner of [a, b]) {
      const event = await db()
        .prepare(`SELECT type FROM outbox WHERE partner_id = ? AND type = 'case.delivered'`)
        .bind(partner.id)
        .first();
      expect(event).not.toBeNull();
    }
    // In custody: no longer a hunt.
    const vehicle = await db()
      .prepare('SELECT custody_since FROM vehicles WHERE id = ?')
      .bind(vehicleId)
      .first<{ custody_since: number }>();
    expect(vehicle?.custody_since).toBe(T0 + 4 * HOUR);
    expect(await balanceOf(`320.${agent}`)).toBe(-600_000);
    expect((await balanceOf('360')) - withheldBefore).toBe(-150_000);

    // Invoices with 20 % KDV.
    const invoiceA = unwrap(await issueInvoice(db(), 'staff-1', a.id, T0 + DAYS(1)));
    const invoiceB = unwrap(await issueInvoice(db(), 'staff-1', b.id, T0 + DAYS(1)));
    expect(invoiceB).toMatchObject({
      net_kurus: 1_500_000,
      kdv_kurus: 300_000,
      total_kurus: 1_800_000,
    });
    expect(await issueInvoice(db(), 'staff-1', b.id, T0 + DAYS(1))).toMatchObject({
      error: 'nothing_to_invoice',
    });
    expect(await balanceOf(`120.${b.id}`)).toBe(1_800_000);

    // A pays. The payout was priced on B's case, but A's paid fee (10,000 ₺) already covers the
    // agent's 7,500 ₺: the agent doesn't wait for B.
    unwrap(
      await recordReceipt(
        db(),
        'staff-1',
        {
          partnerId: a.id,
          invoiceId: invoiceA.id,
          amountKurus: 1_200_000,
          valueDate: '2027-01-10',
          bankRef: `A-${invoiceA.id}`,
          source: 'manual',
        },
        T0 + DAYS(5),
      ),
    );
    expect(
      await db()
        .prepare('SELECT status FROM payouts WHERE id = ?')
        .bind(delivery.payout.id)
        .first<{ status: string }>(),
    ).toEqual({ status: 'ready' });

    // B pays in two parts; the second completes the invoice and readies the payout.
    const part = unwrap(
      await recordReceipt(
        db(),
        'staff-1',
        {
          partnerId: b.id,
          invoiceId: invoiceB.id,
          amountKurus: 800_000,
          valueDate: '2027-01-11',
          bankRef: `B1-${invoiceB.id}`,
          source: 'statement',
        },
        T0 + DAYS(6),
      ),
    );
    expect(part.invoice_paid).toBe(false);
    expect(
      await recordReceipt(
        db(),
        'staff-1',
        {
          partnerId: b.id,
          invoiceId: invoiceB.id,
          amountKurus: 800_000,
          valueDate: '2027-01-11',
          bankRef: `B1-${invoiceB.id}`,
          source: 'statement',
        },
        T0 + DAYS(6),
      ),
    ).toMatchObject({ error: 'duplicate_bank_ref' });
    const rest = unwrap(
      await recordReceipt(
        db(),
        'staff-1',
        {
          partnerId: b.id,
          invoiceId: invoiceB.id,
          amountKurus: 1_000_000,
          valueDate: '2027-01-12',
          bankRef: `B2-${invoiceB.id}`,
          source: 'statement',
        },
        T0 + DAYS(7),
      ),
    );
    expect(rest.invoice_paid).toBe(true);
    expect(await balanceOf(`120.${b.id}`)).toBe(0);

    expect(unwrap(await orderPayout(db(), 'staff-1', delivery.payout.id, T0 + DAYS(7)))).toEqual({
      status: 'approved',
    });
    unwrap(
      await markPayoutSent(
        db(),
        'staff-1',
        delivery.payout.id,
        `PAY-${delivery.payout.id}`,
        T0 + DAYS(8),
      ),
    );
    expect(await balanceOf(`320.${agent}`)).toBe(0);
    // We issued the gider pusulası on the day of payment, numbered in this year's series.
    const sent = await db()
      .prepare('SELECT document_no, document_at FROM payouts WHERE id = ?')
      .bind(delivery.payout.id)
      .first<{ document_no: string; document_at: number }>();
    expect(sent?.document_no).toMatch(/^GP-\d{4}-\d{6}$/);
    expect(sent?.document_at).toBe(T0 + DAYS(8));
    // The agent's year, for their own return: earned, withheld, on a gider pusulası.
    const own = unwrap(await earnings(db(), agent));
    const year = own.years[0];
    expect(year).toMatchObject({ payouts: 1, gross_kurus: 750_000, withholding_kurus: 150_000 });
    expect(year?.unregistered_gross_kurus).toBe(750_000);
    // The agent sees the same bank reference as staff.
    expect(own.payouts[0]?.bank_ref).toBe(`PAY-${delivery.payout.id}`);
    const row = (await listPayouts(db(), null)).find(
      (p) => (p as { id: string }).id === delivery.payout.id,
    );
    expect(row).toMatchObject({ year_unregistered_gross_kurus: 750_000 });

    // The books balance.
    const rows = await trialBalance(db());
    const debit = rows.reduce((s, r) => s + r.debit_kurus, 0);
    const credit = rows.reduce((s, r) => s + r.credit_kurus, 0);
    expect(debit).toBe(credit);
  });

  it('needs a second admin for large payouts', async () => {
    const { b, agent, claim } = await deliveredScenario();
    await addCustodyEvidence(agent, claim.id);
    const delivery = unwrap(await confirmDelivery(db(), 'staff-3', claim.id, T0 + 4 * HOUR));
    const invoice = unwrap(await issueInvoice(db(), 'staff-1', b.id, T0 + DAYS(1)));
    unwrap(
      await recordReceipt(
        db(),
        'staff-1',
        {
          partnerId: b.id,
          invoiceId: invoice.id,
          amountKurus: invoice.total_kurus,
          valueDate: '2027-01-12',
          bankRef: `X-${invoice.id}`,
          source: 'manual',
        },
        T0 + DAYS(2),
      ),
    );
    await writeSetting(db(), 'dual_approval_kurus', 500_000, 'staff-1', T0).run();
    // Never to an IBAN nobody has checked.
    await db().prepare('UPDATE agents SET iban_verified_at = NULL').run();
    expect(await orderPayout(db(), 'staff-1', delivery.payout.id, T0 + DAYS(2))).toMatchObject({
      error: 'iban_not_verified',
    });
    await db().prepare('UPDATE agents SET iban_verified_at = ?').bind(T0).run();
    try {
      expect(unwrap(await orderPayout(db(), 'staff-1', delivery.payout.id, T0 + DAYS(2)))).toEqual({
        status: 'ready',
      });
      expect(await orderPayout(db(), 'staff-1', delivery.payout.id, T0 + DAYS(2))).toMatchObject({
        error: 'second_approver_required',
      });
      expect(
        await markPayoutSent(db(), 'staff-1', delivery.payout.id, 'R', T0 + DAYS(2)),
      ).toMatchObject({ error: 'payout_not_approved' });
      expect(unwrap(await orderPayout(db(), 'staff-2', delivery.payout.id, T0 + DAYS(2)))).toEqual({
        status: 'approved',
      });
    } finally {
      await writeSetting(db(), 'dual_approval_kurus', 2_500_000, 'staff-1', T0).run();
    }
  });

  it('lets one admin order and approve a large payout in development mode only', async () => {
    const paid = async () => {
      const { b, agent, claim } = await deliveredScenario();
      await addCustodyEvidence(agent, claim.id);
      const { payout } = unwrap(await confirmDelivery(db(), 'staff-1', claim.id, T0 + 4 * HOUR));
      const invoice = unwrap(await issueInvoice(db(), 'staff-1', b.id, T0 + DAYS(1)));
      unwrap(
        await recordReceipt(
          db(),
          'staff-1',
          {
            partnerId: b.id,
            invoiceId: invoice.id,
            amountKurus: invoice.total_kurus,
            valueDate: '2027-01-12',
            bankRef: `D-${invoice.id}`,
            source: 'manual',
          },
          T0 + DAYS(2),
        ),
      );
      return payout.id;
    };
    const order = (staff: string, id: string) => orderPayout(db(), staff, id, T0 + DAYS(2));
    const now = Math.floor(Date.now() / 1000);
    const waiting = await paid();
    const fresh = await paid();
    const after = await paid();
    await writeSetting(db(), 'dual_approval_kurus', 500_000, 'staff-1', T0).run();
    try {
      expect(await order('staff-1', fresh)).toMatchObject({ error: 'same_staff' });
      expect(unwrap(await order('staff-2', waiting))).toEqual({ status: 'ready' });
      expect(await order('staff-2', waiting)).toMatchObject({ error: 'second_approver_required' });

      await writeSetting(db(), 'dev_mode', 1, 'staff-1', now).run();
      // One ordered before the switch, and one whose delivery the same admin confirmed.
      expect(unwrap(await order('staff-2', waiting))).toEqual({ status: 'approved' });
      expect(unwrap(await order('staff-1', fresh))).toEqual({ status: 'approved' });
      expect(
        await db()
          .prepare('SELECT ordered_by, approved_by FROM payouts WHERE id = ?')
          .bind(waiting)
          .first(),
      ).toEqual({ ordered_by: 'staff-2', approved_by: 'staff-2' });

      // Twelve hours on it has ended by itself, and two people are needed again.
      await writeSetting(db(), 'dev_mode', 1, 'staff-1', now - 13 * HOUR).run();
      expect(await order('staff-1', after)).toMatchObject({ error: 'same_staff' });
      expect(unwrap(await order('staff-2', after))).toEqual({ status: 'ready' });
      expect(await order('staff-2', after)).toMatchObject({ error: 'second_approver_required' });
    } finally {
      await writeSetting(db(), 'dual_approval_kurus', 2_500_000, 'staff-1', T0).run();
      await db().prepare(`DELETE FROM settings WHERE key = 'dev_mode'`).run();
    }
  });

  it('sends only to the IBAN fixed when ordered, and not by whoever confirmed the delivery', async () => {
    const { b, agent, claim } = await deliveredScenario();
    await addCustodyEvidence(agent, claim.id);
    const delivery = unwrap(await confirmDelivery(db(), 'staff-3', claim.id, T0 + 4 * HOUR));
    const invoice = unwrap(await issueInvoice(db(), 'staff-1', b.id, T0 + DAYS(1)));
    unwrap(
      await recordReceipt(
        db(),
        'staff-1',
        {
          partnerId: b.id,
          invoiceId: invoice.id,
          amountKurus: invoice.total_kurus,
          valueDate: '2027-01-12',
          bankRef: `S-${invoice.id}`,
          source: 'manual',
        },
        T0 + DAYS(2),
      ),
    );
    // The staff member who confirmed the delivery doesn't also order its payout.
    expect(await orderPayout(db(), 'staff-3', delivery.payout.id, T0 + DAYS(2))).toMatchObject({
      error: 'same_staff',
    });
    unwrap(await orderPayout(db(), 'staff-1', delivery.payout.id, T0 + DAYS(2)));
    const fixed = await db()
      .prepare(
        'SELECT p.iban, a.iban AS now FROM payouts p JOIN agents a ON a.user_id = p.agent_id WHERE p.id = ?',
      )
      .bind(delivery.payout.id)
      .first<{ iban: string; now: string }>();
    expect(fixed?.iban).toBe(fixed?.now);
    // The agent's IBAN changes after approval: nothing goes out until it is ordered again.
    await db()
      .prepare('UPDATE agents SET iban = ?, iban_verified_at = NULL WHERE user_id = ?')
      .bind('TR180006200119000006672315', agent)
      .run();
    expect(
      await markPayoutSent(db(), 'staff-1', delivery.payout.id, 'R-1', T0 + DAYS(3)),
    ).toMatchObject({
      error: 'iban_changed',
    });
    // Even once the new IBAN is verified, it isn't the one this payout was approved for.
    await db()
      .prepare('UPDATE agents SET iban_verified_at = ? WHERE user_id = ?')
      .bind(T0, agent)
      .run();
    expect(
      await markPayoutSent(db(), 'staff-1', delivery.payout.id, 'R-1', T0 + DAYS(3)),
    ).toMatchObject({
      error: 'iban_changed',
    });
  });

  it('pays an agent registered for VAT against their own document, and deducts its VAT', async () => {
    const { b, agent, claim } = await deliveredScenario();
    await db()
      .prepare(
        `UPDATE agents SET tax_profile = 'sole_trader', tax_regime = 'professional', vkn = '1234567890' WHERE user_id = ?`,
      )
      .bind(agent)
      .run();
    await addCustodyEvidence(agent, claim.id);
    const delivery = unwrap(await confirmDelivery(db(), 'staff-3', claim.id, T0 + 4 * HOUR));
    // e-SMM: VAT on top of the fee, 20 % withheld on the fee before VAT.
    expect(delivery.payout).toMatchObject({
      gross_kurus: 750_000,
      kdv_kurus: 150_000,
      withholding_kurus: 150_000,
      net_kurus: 750_000,
      tax_class: 'professional',
      document_kind: 'e_smm',
    });
    expect(await balanceOf(`320.${agent}`)).toBe(-600_000);
    await db()
      .prepare(`UPDATE payouts SET status = 'ready' WHERE id = ?`)
      .bind(delivery.payout.id)
      .run();
    expect(await orderPayout(db(), 'staff-1', delivery.payout.id, T0 + DAYS(1))).toMatchObject({
      error: 'agent_document_missing',
    });
    const other = await activeAgent();
    expect(
      await recordPayoutDocument(
        db(),
        { kind: 'agent', id: other },
        delivery.payout.id,
        { number: 'ABC2026000000001', date: '2027-01-02' },
        T0 + DAYS(1),
      ),
    ).toMatchObject({ error: 'not_found' });
    expect(
      await recordPayoutDocument(
        db(),
        { kind: 'agent', id: agent },
        delivery.payout.id,
        { number: '123', date: '2027-01-02' },
        T0 + DAYS(1),
      ),
    ).toMatchObject({ error: 'invalid_document_number' });
    const day = new Date((T0 + DAYS(1)) * 1000).toISOString().slice(0, 10);
    const vatBefore = await balanceOf('191');
    unwrap(
      await recordPayoutDocument(
        db(),
        { kind: 'agent', id: agent },
        delivery.payout.id,
        { number: 'abc2026000000001', date: day },
        T0 + DAYS(1),
      ),
    );
    expect((await balanceOf('191')) - vatBefore).toBe(150_000);
    expect(await balanceOf(`320.${agent}`)).toBe(-750_000);
    // Corrected once: the VAT isn't booked twice.
    unwrap(
      await recordPayoutDocument(
        db(),
        { kind: 'staff', id: 'staff-1' },
        delivery.payout.id,
        { number: 'ABC2026000000002', date: day },
        T0 + DAYS(1),
      ),
    );
    expect((await balanceOf('191')) - vatBefore).toBe(150_000);
    expect(
      unwrap(await orderPayout(db(), 'staff-1', delivery.payout.id, T0 + DAYS(1))).status,
    ).toBe('approved');
    unwrap(
      await markPayoutSent(
        db(),
        'staff-1',
        delivery.payout.id,
        `P-${delivery.payout.id}`,
        T0 + DAYS(2),
      ),
    );
    expect(await balanceOf(`320.${agent}`)).toBe(0);
    const doc = unwrap(await payoutDocument(db(), delivery.payout.id));
    expect(doc).toMatchObject({ document_no: 'ABC2026000000002', withholding_basis: 'GVK 94/2-b' });
    expect(
      await recordPayoutDocument(
        db(),
        { kind: 'staff', id: 'staff-1' },
        delivery.payout.id,
        { number: 'ABC2026000000003', date: day },
        T0 + DAYS(3),
      ),
    ).toMatchObject({ error: 'payout_closed' });
    expect(b.id).toBeTruthy();
  });

  it('applies no tevkifat when the invoice is within the year’s limit (KDV GUT I/C-2.1.3.4.1)', async () => {
    const { b, agent, claim } = await deliveredScenario();
    await db()
      .prepare('UPDATE partners SET kdv_withholding_tenths = 5 WHERE id = ?')
      .bind(b.id)
      .run();
    // 15,000 TL + VAT = 18,000 TL: within a 20,000 TL limit.
    await db()
      .prepare(
        "INSERT INTO settings (key, value, updated_by, updated_at) VALUES ('kdv_withholding_min_kurus', '2000000', 'staff-1', 0)",
      )
      .run();
    await addCustodyEvidence(agent, claim.id);
    unwrap(await confirmDelivery(db(), 'staff-3', claim.id, T0 + 4 * HOUR));
    const before = await balanceOf('391');
    const invoice = unwrap(await issueInvoice(db(), 'staff-1', b.id, T0 + DAYS(1)));
    await db().prepare("DELETE FROM settings WHERE key = 'kdv_withholding_min_kurus'").run();
    expect(invoice).toMatchObject({
      kdv_kurus: 300_000,
      kdv_withholding_tenths: 0,
      kdv_withheld_kurus: 0,
      total_kurus: 1_800_000,
    });
    expect((await balanceOf('391')) - before).toBe(-300_000);
  });

  it('lets a bank withhold half the VAT on our invoice', async () => {
    const { b, agent, claim } = await deliveredScenario();
    await db()
      .prepare('UPDATE partners SET kdv_withholding_tenths = 5 WHERE id = ?')
      .bind(b.id)
      .run();
    await addCustodyEvidence(agent, claim.id);
    unwrap(await confirmDelivery(db(), 'staff-3', claim.id, T0 + 4 * HOUR));
    const invoice = unwrap(await issueInvoice(db(), 'staff-1', b.id, T0 + DAYS(1)));
    expect(invoice).toMatchObject({
      net_kurus: 1_500_000,
      kdv_kurus: 300_000,
      kdv_withholding_tenths: 5,
      kdv_withheld_kurus: 150_000,
      total_kurus: 1_650_000,
    });
    expect(await balanceOf(`120.${b.id}`)).toBe(1_650_000);
    const rows = await trialBalance(db());
    expect(rows.reduce((s, r) => s + r.debit_kurus, 0)).toBe(
      rows.reduce((s, r) => s + r.credit_kurus, 0),
    );
  });

  it('follows the rates the accountant sets, per tax class', async () => {
    const { agent, claim } = await deliveredScenario();
    await db()
      .prepare(`UPDATE agents SET tax_regime = 'esnaf_exempt' WHERE user_id = ?`)
      .bind(agent)
      .run();
    await addCustodyEvidence(agent, claim.id);
    await writeSetting(db(), 'withholding_esnaf_exempt_bp', 200, 'staff-1', T0).run();
    try {
      const delivery = unwrap(await confirmDelivery(db(), 'staff-3', claim.id, T0 + 4 * HOUR));
      expect(delivery.payout).toMatchObject({
        withholding_kurus: 15_000,
        net_kurus: 735_000,
        tax_class: 'esnaf_exempt',
      });
      const doc = unwrap(await payoutDocument(db(), delivery.payout.id));
      expect(doc).toMatchObject({ withholding_bp: 200, withholding_basis: 'GVK 94/13-d' });
    } finally {
      await writeSetting(db(), 'withholding_esnaf_exempt_bp', 1000, 'staff-1', T0).run();
    }
  });
});

function DAYS(n: number) {
  return n * 86_400;
}
