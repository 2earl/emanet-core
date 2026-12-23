/**
 * Delivery, invoices, receipts and payouts, all through a double-entry journal
 * (docs/DESIGN.md §4.6, §7). Every money movement is a balanced journal entry written in the same
 * batch as the change that causes it. Entries are never edited (the schema refuses); a correction
 * is a reversing entry.
 *
 * The sequence for one vehicle:
 * 1. Staff confirm the delivery: the cases are delivered, the agent's fee is owed (cost 740, owed
 *    to the agent 320, withholding 360).
 * 2. Staff invoice the partner: receivable 120, sales 600, VAT charged 391.
 * 3. The partner pays: bank 102 against the receivable. The payout is ready once the invoice of
 *    the case it was priced on is paid, or once the paid fees of the delivery's cases cover it.
 * 4. Staff order the payout (a second admin approves large ones) and record the bank's reference:
 *    the debt to the agent is settled from the bank.
 *
 * We sell partners a service and buy agents' services: two contracts, never money collected on
 * an agent's behalf (DESIGN §7, Law 6493).
 */
import { auditStatement, auditStatementIf, outboxStatement } from './audit';
import { cooldownStatement, orphanReviewsStatement } from './claims';
import { payoutFor, percentOf, type PayoutRule } from './pricing';
import { fail, newId, ok, type Result } from './result';
import { readSettings } from './settings';
import {
  E_DOCUMENT_NUMBER,
  TAX_RULES,
  taxClassOf,
  type DocumentKind,
  type TaxClass,
  type TaxProfile,
  type TaxRegime,
} from './tax';

type AccountKind = 'asset' | 'liability' | 'revenue' | 'expense';

const BASE_ACCOUNTS: Record<string, { name: string; kind: AccountKind }> = {
  '102': { name: 'Bankalar', kind: 'asset' },
  '120': { name: 'Alıcılar', kind: 'asset' },
  '191': { name: 'İndirilecek KDV', kind: 'asset' },
  '320': { name: 'Satıcılar', kind: 'liability' },
  '360': { name: 'Ödenecek Vergi ve Fonlar', kind: 'liability' },
  '391': { name: 'Hesaplanan KDV', kind: 'liability' },
  '600': { name: 'Yurt İçi Satışlar', kind: 'revenue' },
  '740': { name: 'Hizmet Üretim Maliyeti', kind: 'expense' },
};

export interface JournalLine {
  account: string;
  debit?: number;
  credit?: number;
}

/** Sub-accounts per counterparty: 120.<partner>, 320.<agent>. */
const receivable = (partnerId: string) => `120.${partnerId}`;
const payable = (agentId: string) => `320.${agentId}`;

function accountStatement(db: D1Database, code: string, at: number): D1PreparedStatement {
  const base = BASE_ACCOUNTS[code.split('.')[0] ?? ''];
  if (!base) throw new Error(`unknown account ${code}`);
  return db
    .prepare(
      'INSERT INTO ledger_accounts (code, name, kind, created_at) VALUES (?, ?, ?, ?) ON CONFLICT (code) DO NOTHING',
    )
    .bind(code, code.includes('.') ? `${base.name} ${code.slice(4)}` : base.name, base.kind, at);
}

/**
 * The statements for one journal entry. Refuses an unbalanced or empty entry, a negative or
 * fractional amount, and a line that is both debit and credit: arithmetic mistakes stop here, not
 * in the accountant's trial balance.
 */
export function journalStatements(
  db: D1Database,
  entry: {
    kind: string;
    memo: string;
    caseId?: string;
    refId?: string;
    createdBy: string;
    lines: readonly JournalLine[];
  },
  at: number,
): D1PreparedStatement[] {
  const lines = entry.lines.filter((line) => (line.debit ?? 0) !== 0 || (line.credit ?? 0) !== 0);
  let debit = 0;
  let credit = 0;
  for (const line of lines) {
    const d = line.debit ?? 0;
    const c = line.credit ?? 0;
    if (!Number.isSafeInteger(d) || !Number.isSafeInteger(c) || d < 0 || c < 0) {
      throw new Error('journal amounts must be whole, non-negative kuruş');
    }
    if (d !== 0 && c !== 0) throw new Error('a journal line is a debit or a credit');
    debit += d;
    credit += c;
  }
  if (lines.length < 2 || debit !== credit || debit === 0) {
    throw new Error(`unbalanced journal entry: ${String(debit)} ≠ ${String(credit)}`);
  }
  const id = newId();
  return [
    ...[...new Set(lines.map((line) => line.account))].map((code) =>
      accountStatement(db, code, at),
    ),
    db
      .prepare(
        `INSERT INTO journal_entries (id, occurred_at, kind, case_id, ref_id, memo, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        at,
        entry.kind,
        entry.caseId ?? null,
        entry.refId ?? null,
        entry.memo,
        entry.createdBy,
        at,
      ),
    ...lines.map((line, index) =>
      db
        .prepare(
          `INSERT INTO journal_lines (entry_id, line, account_code, debit_kurus, credit_kurus)
           VALUES (?, ?, ?, ?, ?)`,
        )
        .bind(id, index + 1, line.account, line.debit ?? 0, line.credit ?? 0),
    ),
  ];
}

// ---------------------------------------------------------------------------------------------
// 1. Delivery

export async function setPayoutRule(
  db: D1Database,
  rule: PayoutRule,
  staffId: string,
  validFrom: number,
  at: number,
): Promise<Result<null>> {
  await db.batch([
    db
      .prepare(
        'INSERT INTO payout_rules (id, valid_from, rule, created_by, created_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(newId(), validFrom, JSON.stringify(rule), staffId, at),
    auditStatement(db, at, `staff:${staffId}`, 'payout_rule.set', 'payout_rules', { validFrom }),
  ]);
  return ok(null);
}

export interface Delivery {
  vehicle_id: string;
  cases: string[];
  payout: {
    id: string;
    gross_kurus: number;
    withholding_kurus: number;
    kdv_kurus: number;
    net_kurus: number;
    tax_class: TaxClass;
    document_kind: DocumentKind;
  };
}

/**
 * Staff confirm that a claimed vehicle is in a custodian car park, on the agent's evidence. Every
 * active case on the vehicle is delivered and its partner told; the agent is paid once, on the
 * highest fee (owner's decision, DESIGN §11.4).
 */
export async function confirmDelivery(
  db: D1Database,
  staffId: string,
  claimId: string,
  at: number,
): Promise<Result<Delivery>> {
  const claim = await db
    .prepare(
      `SELECT c.id, c.vehicle_id, c.agent_id, c.state, a.tax_profile, a.tax_regime FROM claims c
       JOIN agents a ON a.user_id = c.agent_id
       WHERE c.id = ? AND c.closed_at IS NULL`,
    )
    .bind(claimId)
    .first<{
      id: string;
      vehicle_id: string;
      agent_id: string;
      state: string;
      tax_profile: TaxProfile;
      tax_regime: TaxRegime | null;
    }>();
  if (!claim) return fail('not_found');
  if (claim.state !== 'reporting') return fail('no_sighting');
  const { results: kinds } = await db
    .prepare(`SELECT DISTINCT kind FROM evidence WHERE claim_id = ? AND status != 'rejected'`)
    .bind(claimId)
    .all<{ kind: string }>();
  const have = new Set(kinds.map((row) => row.kind));
  for (const required of ['scene', 'yediemin_receipt']) {
    if (!have.has(required)) return fail('missing_evidence', required);
  }

  const { results: cases } = await db
    .prepare(
      `SELECT id, partner_id, external_ref, fee_kurus FROM cases
       WHERE vehicle_id = ? AND status = 'active' ORDER BY fee_kurus DESC, created_at`,
    )
    .bind(claim.vehicle_id)
    .all<{ id: string; partner_id: string; external_ref: string; fee_kurus: number }>();
  const top = cases[0];
  if (!top) return fail('no_active_case');

  const ruleRow = await db
    .prepare(
      'SELECT rule FROM payout_rules WHERE valid_from <= ? ORDER BY valid_from DESC, created_at DESC LIMIT 1',
    )
    .bind(at)
    .first<{ rule: string }>();
  if (!ruleRow) return fail('no_payout_rule');
  const settings = await readSettings(db);
  const gross = payoutFor(JSON.parse(ruleRow.rule) as PayoutRule, top.fee_kurus);
  // The tax class is fixed now: what the law wants for this payment, whatever the agent changes later.
  const taxClass = taxClassOf(claim.tax_profile, claim.tax_regime);
  const rule = TAX_RULES[taxClass];
  const withholdingBp = settings[rule.rate];
  const withholding = percentOf(gross, withholdingBp);
  // VAT on the agent's own document: owed to them, and booked (191) once that document is in.
  const kdv = rule.kdv ? percentOf(gross, settings.agent_kdv_bp) : 0;
  const net = gross + kdv - withholding;
  const payoutId = newId();

  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `UPDATE cases SET status = 'delivered', delivered_at = ?, updated_at = ?
         WHERE vehicle_id = ? AND status = 'active'`,
      )
      .bind(at, at, claim.vehicle_id),
    db
      .prepare('UPDATE vehicles SET custody_since = ?, updated_at = ? WHERE id = ?')
      .bind(at, at, claim.vehicle_id),
    db
      .prepare(
        `UPDATE claims SET closed_at = ?, close_reason = 'delivered' WHERE id = ? AND closed_at IS NULL`,
      )
      .bind(at, claimId),
    db
      .prepare(
        `UPDATE evidence SET status = 'accepted', reviewed_by = ? WHERE claim_id = ? AND status = 'submitted'`,
      )
      .bind(staffId, claimId),
    db
      .prepare(
        `UPDATE review_items SET status = 'resolved', resolved_by = ?, resolved_at = ?
         WHERE kind = 'delivery' AND subject_id = ? AND status = 'open'`,
      )
      .bind(staffId, at, claimId),
    db
      .prepare(
        `INSERT INTO payouts (id, agent_id, vehicle_id, case_id, gross_kurus, withholding_kurus,
           net_kurus, status, confirmed_by, created_at, updated_at, tax_class, document_kind,
           withholding_bp, withholding_basis, kdv_kurus)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        payoutId,
        claim.agent_id,
        claim.vehicle_id,
        top.id,
        gross,
        withholding,
        net,
        gross === 0 ? 'cancelled' : 'awaiting_receipt',
        staffId,
        at,
        at,
        taxClass,
        rule.document,
        withholdingBp,
        withholding > 0 ? rule.basis : null,
        kdv,
      ),
    // A payout rule can yield nothing (a 0 % share): then there is no fee to book.
    ...(gross === 0
      ? []
      : journalStatements(
          db,
          {
            kind: 'agent_fee',
            memo: `Agent fee, vehicle delivered to custody (claim ${claimId})`,
            caseId: top.id,
            refId: payoutId,
            createdBy: staffId,
            // Credited to the agent's account now: for withholding that is "hesaben ödeme"
            // (GVK 94), so this month's return declares it (docs/ACCOUNTING.md).
            lines: [
              { account: '740', debit: gross },
              { account: payable(claim.agent_id), credit: gross - withholding },
              { account: '360', credit: withholding },
            ],
          },
          at,
        )),
    ...cases.map((row) =>
      outboxStatement(db, at, row.partner_id, 'case.delivered', {
        case_id: row.id,
        external_ref: row.external_ref,
        delivered_at: at,
      }),
    ),
    auditStatement(db, at, `staff:${staffId}`, 'delivery.confirmed', `claim:${claimId}`, {
      vehicle: claim.vehicle_id,
      cases: cases.map((row) => row.id),
    }),
  ];
  try {
    await db.batch(statements);
  } catch (error) {
    // Two staff confirming at once: the payout and its journal entry exist once per case.
    if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) {
      return fail('conflict_retry');
    }
    throw error;
  }
  return ok({
    vehicle_id: claim.vehicle_id,
    cases: cases.map((row) => row.id),
    payout: {
      id: payoutId,
      gross_kurus: gross,
      withholding_kurus: withholding,
      kdv_kurus: kdv,
      net_kurus: net,
      tax_class: taxClass,
      document_kind: rule.document,
    },
  });
}

/**
 * Staff don't accept a reported delivery: the evidence doesn't show this vehicle in a custodian
 * car park. The claim ends, its photos are marked rejected (and can't be used again: a photo's
 * hash is recorded once), the agent waits the usual cooldown before claiming the vehicle again,
 * and reads the reason. A false report can also cost the agent a strike. Nothing is booked and
 * no partner is told: for them nothing happened.
 */
export async function rejectDelivery(
  db: D1Database,
  staffId: string,
  claimId: string,
  input: { reason: string; strike: boolean },
  at: number,
): Promise<Result<{ strikes: number; suspended: boolean; agent_id: string }>> {
  const reason = typeof input.reason === 'string' ? input.reason.trim() : '';
  if (!reason || reason.length > 200) return fail('invalid_reason');
  const claim = await db
    .prepare(
      `SELECT c.vehicle_id, c.agent_id, c.state, a.strikes FROM claims c
       JOIN agents a ON a.user_id = c.agent_id WHERE c.id = ? AND c.closed_at IS NULL`,
    )
    .bind(claimId)
    .first<{ vehicle_id: string; agent_id: string; state: string; strikes: number }>();
  if (!claim) return fail('not_found');
  if (claim.state !== 'reporting') return fail('no_sighting');
  // Over RPC the flag may be anything; only a real `true` costs a strike.
  const strike = (input.strike as unknown) === true;
  const settings = await readSettings(db);
  // The audit event's ID marks the claim as closed by this decision; everything else the decision
  // changes happens only if that mark is there, so a second decision in the same moment does nothing.
  const ref = newId();
  const decided = 'EXISTS (SELECT 1 FROM claims WHERE id = ? AND close_ref = ?)';
  const results = await db.batch([
    db
      .prepare(
        `UPDATE claims SET closed_at = ?, close_reason = 'rejected', close_note = ?, close_ref = ?
         WHERE id = ? AND closed_at IS NULL`,
      )
      .bind(at, reason, ref, claimId),
    db
      .prepare(
        `UPDATE evidence SET status = 'rejected', reviewed_by = ?
         WHERE claim_id = ? AND status = 'submitted' AND ${decided}`,
      )
      .bind(staffId, claimId, claimId, ref),
    db
      .prepare(
        `UPDATE review_items SET status = 'resolved', resolved_by = ?, resolved_at = ?
         WHERE kind = 'delivery' AND subject_id = ? AND status = 'open' AND ${decided}`,
      )
      .bind(staffId, at, claimId, claimId, ref),
    cooldownStatement(db, claim.agent_id, claim.vehicle_id, at + settings.cooldown_hours * 3600),
    ...(strike
      ? [
          db
            .prepare(
              `UPDATE agents SET strikes = strikes + 1, updated_at = ? WHERE user_id = ? AND ${decided}`,
            )
            .bind(at, claim.agent_id, claimId, ref),
        ]
      : []),
    db
      .prepare(
        `INSERT INTO audit_events (id, at, actor, action, subject, detail)
         SELECT ?, ?, ?, 'delivery.rejected', ?, ? WHERE ${decided}`,
      )
      .bind(
        ref,
        at,
        `staff:${staffId}`,
        `claim:${claimId}`,
        JSON.stringify({ reason, strike, vehicle: claim.vehicle_id }),
        claimId,
        ref,
      ),
  ]);
  if (results[0]?.meta.changes !== 1) return fail('conflict_retry');
  const strikes = claim.strikes + (strike ? 1 : 0);
  // At the limit the agent is suspended at once: their other claims end, and staff decide later
  // whether to reinstate. The limit is a setting; zero switches this off.
  let suspended = false;
  if (strike && settings.strike_limit > 0 && strikes >= settings.strike_limit) {
    const outcome = await db.batch([
      db
        .prepare(
          `UPDATE agents SET status = 'suspended', updated_at = ? WHERE user_id = ? AND status = 'active'`,
        )
        .bind(at, claim.agent_id),
      db
        .prepare(
          `UPDATE claims SET closed_at = ?, close_reason = 'revoked'
           WHERE agent_id = ? AND closed_at IS NULL
             AND EXISTS (SELECT 1 FROM agents WHERE user_id = ? AND status = 'suspended' AND updated_at = ?)`,
        )
        .bind(at, claim.agent_id, claim.agent_id, at),
      orphanReviewsStatement(db, at),
    ]);
    suspended = outcome[0]?.meta.changes === 1;
    if (suspended) {
      await auditStatement(db, at, 'system', 'agent.suspended', `agent:${claim.agent_id}`, {
        reason: 'strike limit',
        strikes,
        limit: settings.strike_limit,
      }).run();
    }
  }
  return ok({ strikes, suspended, agent_id: claim.agent_id });
}

// ---------------------------------------------------------------------------------------------
// 2. Invoice

export interface Invoice {
  id: string;
  partner_id: string;
  number: string | null;
  net_kurus: number;
  kdv_kurus: number;
  /** KDV tevkifatı: the part of the VAT the buyer pays to the tax office itself. */
  kdv_withholding_tenths: number;
  kdv_withheld_kurus: number;
  /** What the buyer pays us: net + VAT − the VAT it withholds. */
  total_kurus: number;
  cases: string[];
}

export interface IssueInvoiceOptions {
  number?: string | null;
  uuid?: string | null;
  caseIds?: string[];
  actorKind?: 'staff' | 'partner';
}

/**
 * Invoices a partner for delivered cases not yet invoiced (vehicles closed on yediemin). Can be
 * initiated by Emanet Merkez staff or by the partner itself from Emanet Kurumsal (UI or API),
 * optionally with an e-Fatura number. Only Merkez can mark the invoice as paid via recordReceipt.
 */
export async function issueInvoice(
  db: D1Database,
  actorId: string,
  partnerId: string,
  at: number,
  options: IssueInvoiceOptions = {},
): Promise<Result<Invoice>> {
  const rawNumber = typeof options.number === 'string' ? options.number.trim().toUpperCase() : '';
  const number = rawNumber ? rawNumber : null;
  if (number !== null && !INVOICE_NUMBER.test(number)) return fail('invalid_invoice_number');
  const rawUuid = typeof options.uuid === 'string' ? options.uuid.trim().toLowerCase() : '';
  const uuid = rawUuid ? rawUuid : null;
  if (uuid !== null && !UUID.test(uuid)) return fail('invalid_invoice_uuid');

  const { results: allDelivered } = await db
    .prepare(
      `SELECT c.id, c.fee_kurus FROM cases c
       WHERE c.partner_id = ? AND c.status = 'delivered'
         AND NOT EXISTS (SELECT 1 FROM invoice_lines l WHERE l.case_id = c.id)
       ORDER BY c.delivered_at LIMIT 500`,
    )
    .bind(partnerId)
    .all<{ id: string; fee_kurus: number }>();
  const wanted = options.caseIds?.length ? new Set(options.caseIds) : null;
  const cases = wanted ? allDelivered.filter((row) => wanted.has(row.id)) : allDelivered;
  if (wanted && cases.length !== wanted.size) {
    return fail('case_not_invoiceable');
  }
  if (cases.length === 0) return fail('nothing_to_invoice');
  const settings = await readSettings(db);
  const lines = cases.map((row) => ({
    caseId: row.id,
    net: row.fee_kurus,
    kdv: percentOf(row.fee_kurus, settings.kdv_bp),
  }));
  const net = lines.reduce((sum, line) => sum + line.net, 0);
  const kdv = lines.reduce((sum, line) => sum + line.kdv, 0);
  // A "belirlenmiş alıcı" (a bank) withholds part of the VAT and pays it itself (KDV GUT
  // I/C-2.1.3.2.13, "diğer hizmetler", code 616): we invoice the full VAT, collect the rest, and
  // owe only that (391). Not when the total with VAT is within the year's invoice limit
  // (I/C-2.1.3.4.1, the VUK 232 limit): then the whole VAT is ours to collect and declare.
  const partner = await db
    .prepare('SELECT kdv_withholding_tenths FROM partners WHERE id = ?')
    .bind(partnerId)
    .first<{ kdv_withholding_tenths: number }>();
  const floor = settings.kdv_withholding_min_kurus;
  const tenths = net + kdv > floor ? (partner?.kdv_withholding_tenths ?? 0) : 0;
  const withheld = Math.round((kdv * tenths) / 10);
  const total = net + kdv - withheld;
  const id = newId();
  const actorKind = options.actorKind ?? 'staff';
  const createdBy = actorKind === 'partner' ? `partner:${actorId}` : actorId;
  const auditActor =
    actorKind === 'partner' ? `partner:${partnerId}/${actorId}` : `staff:${actorId}`;
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO invoices (id, partner_id, number, e_invoice_uuid, issued_at, net_kurus,
             kdv_kurus, total_kurus, created_by, kdv_withholding_tenths, kdv_withheld_kurus)
           VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(id, partnerId, number, uuid, at, net, kdv, total, createdBy, tenths, withheld),
      ...lines.map((line) =>
        db
          .prepare(
            'INSERT INTO invoice_lines (invoice_id, case_id, net_kurus, kdv_bp, kdv_kurus) VALUES (?, ?, ?, ?, ?)',
          )
          .bind(id, line.caseId, line.net, settings.kdv_bp, line.kdv),
      ),
      ...journalStatements(
        db,
        {
          kind: 'invoice',
          memo: `Invoice ${number ?? id}`,
          refId: id,
          createdBy,
          lines: [
            { account: receivable(partnerId), debit: total },
            { account: '600', credit: net },
            { account: '391', credit: kdv - withheld },
          ],
        },
        at,
      ),
      outboxStatement(db, at, partnerId, 'invoice.issued', {
        invoice_id: id,
        number,
        total_kurus: total,
      }),
      auditStatement(db, at, auditActor, 'invoice.issued', `invoice:${id}`, {
        partner: partnerId,
        ...(number ? { number } : {}),
        by: actorKind,
      }),
    ]);
  } catch (error) {
    if (
      error instanceof Error &&
      /UNIQUE constraint failed: invoices\.number/.test(error.message)
    ) {
      return fail('duplicate_invoice_number');
    }
    // Two actors invoicing the same partner at once: invoice_lines.case_id is unique.
    if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) {
      return fail('conflict_retry');
    }
    throw error;
  }
  return ok({
    id,
    partner_id: partnerId,
    number,
    net_kurus: net,
    kdv_kurus: kdv,
    kdv_withholding_tenths: tenths,
    kdv_withheld_kurus: withheld,
    total_kurus: total,
    cases: lines.map((line) => line.caseId),
  });
}

const INVOICE_NUMBER = /^[A-Z0-9][A-Z0-9/-]{2,31}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The number (and ETTN, if any) the e-invoice provider gave an invoice, entered by staff after
 * sending it. It can be corrected while it is wrong; every change is audited with both values.
 */
export async function setInvoiceNumber(
  db: D1Database,
  actorId: string,
  invoiceId: string,
  input: { number: string; uuid?: string | null },
  at: number,
  options: { partnerId?: string; actorKind?: 'staff' | 'partner' } = {},
): Promise<Result<null>> {
  const number = typeof input.number === 'string' ? input.number.trim().toUpperCase() : '';
  if (!INVOICE_NUMBER.test(number)) return fail('invalid_invoice_number');
  const uuid =
    typeof input.uuid === 'string' && input.uuid.trim() ? input.uuid.trim().toLowerCase() : null;
  if (uuid !== null && !UUID.test(uuid)) return fail('invalid_invoice_uuid');
  const before = await db
    .prepare('SELECT partner_id, number, e_invoice_uuid, status FROM invoices WHERE id = ?')
    .bind(invoiceId)
    .first<{
      partner_id: string;
      number: string | null;
      e_invoice_uuid: string | null;
      status: string;
    }>();
  if (!before) return fail('not_found');
  if (options.partnerId && before.partner_id !== options.partnerId) return fail('not_found');
  if (before.status === 'cancelled') return fail('invoice_not_open');
  if (options.actorKind === 'partner' && before.status !== 'issued')
    return fail('invoice_not_open');
  const auditActor =
    options.actorKind === 'partner'
      ? `partner:${before.partner_id}/${actorId}`
      : `staff:${actorId}`;
  try {
    await db.batch([
      db
        .prepare('UPDATE invoices SET number = ?, e_invoice_uuid = ? WHERE id = ?')
        .bind(number, uuid ?? before.e_invoice_uuid, invoiceId),
      auditStatement(db, at, auditActor, 'invoice.numbered', `invoice:${invoiceId}`, {
        before: before.number,
        after: number,
      }),
    ]);
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) {
      return fail('duplicate_invoice_number');
    }
    throw error;
  }
  return ok(null);
}

export interface InvoicePaymentNoticeResult {
  id: string;
  status: 'issued';
  payment_notice_at: number;
  payment_notice_ref: string;
  payment_notice_amount_kurus: number;
  payment_notice_value_date: string;
  payment_notice_note: string | null;
}

/**
 * A partner informs Emanet (via Kurumsal UI or /api/v1) that an unpaid invoice for vehicles
 * delivered to custody has been paid. Records the notice for Merkez verification; never marks the
 * invoice as paid — only Merkez's recordReceipt marks an invoice paid.
 */
export async function notifyInvoicePayment(
  db: D1Database,
  partnerId: string,
  actor: string,
  invoiceId: string,
  input: {
    bank_ref: string;
    amount_kurus?: number | null;
    value_date?: string | null;
    note?: string | null;
  },
  at: number,
): Promise<Result<InvoicePaymentNoticeResult>> {
  const bankRef = typeof input.bank_ref === 'string' ? input.bank_ref.trim() : '';
  if (!bankRef || bankRef.length > 100) return fail('missing_bank_ref');
  const note =
    typeof input.note === 'string' && input.note.trim() ? input.note.trim().slice(0, 300) : null;
  const inv = await db
    .prepare(
      `SELECT id, status, total_kurus, paid_kurus,
         (SELECT count(*) FROM invoice_lines l JOIN cases c ON c.id = l.case_id
          WHERE l.invoice_id = invoices.id AND c.status != 'delivered') AS non_delivered,
         (SELECT count(*) FROM invoice_lines l WHERE l.invoice_id = invoices.id) AS line_count
       FROM invoices WHERE id = ? AND partner_id = ?`,
    )
    .bind(invoiceId, partnerId)
    .first<{
      id: string;
      status: string;
      total_kurus: number;
      paid_kurus: number;
      non_delivered: number;
      line_count: number;
    }>();
  if (!inv) return fail('not_found');
  if (inv.status === 'paid') return fail('invoice_already_paid');
  if (inv.status !== 'issued') return fail('invoice_not_open');
  if (inv.line_count === 0 || inv.non_delivered > 0) return fail('invoice_not_delivered');

  const remaining = Math.max(1, inv.total_kurus - inv.paid_kurus);
  const amount =
    input.amount_kurus === undefined || input.amount_kurus === null
      ? remaining
      : input.amount_kurus;
  if (!Number.isSafeInteger(amount) || amount <= 0) return fail('invalid_amount');

  const todayTurkey = new Date((at + 3 * 3600) * 1000).toISOString().slice(0, 10);
  const valueDate =
    typeof input.value_date === 'string' && input.value_date.trim()
      ? input.value_date.trim()
      : todayTurkey;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(valueDate)) return fail('invalid_value_date');

  await db.batch([
    db
      .prepare(
        `UPDATE invoices SET payment_notice_at = ?, payment_notice_ref = ?,
           payment_notice_amount_kurus = ?, payment_notice_value_date = ?,
           payment_notice_note = ?, payment_notice_by = ?
         WHERE id = ? AND partner_id = ? AND status = 'issued'`,
      )
      .bind(at, bankRef, amount, valueDate, note, actor, invoiceId, partnerId),
    auditStatement(
      db,
      at,
      `partner:${partnerId}/${actor}`,
      'invoice.payment_notified',
      `invoice:${invoiceId}`,
      {
        bank_ref: bankRef,
        amount_kurus: amount,
        value_date: valueDate,
      },
    ),
  ]);
  return ok({
    id: invoiceId,
    status: 'issued',
    payment_notice_at: at,
    payment_notice_ref: bankRef,
    payment_notice_amount_kurus: amount,
    payment_notice_value_date: valueDate,
    payment_notice_note: note,
  });
}

// ---------------------------------------------------------------------------------------------
// 3. Receipt

/**
 * Money from a partner, entered by staff from the bank statement (later read from the bank's
 * API). A bank reference is recorded once, so importing the same statement twice changes nothing.
 */
export async function recordReceipt(
  db: D1Database,
  staffId: string,
  receipt: {
    partnerId: string;
    invoiceId?: string;
    amountKurus: number;
    valueDate: string;
    bankRef: string;
    source: 'manual' | 'statement' | 'bank_api';
  },
  at: number,
): Promise<Result<{ id: string; invoice_paid: boolean }>> {
  if (!Number.isSafeInteger(receipt.amountKurus) || receipt.amountKurus <= 0) {
    return fail('invalid_amount');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(receipt.valueDate)) return fail('invalid_value_date');
  if (!receipt.bankRef.trim()) return fail('missing_bank_ref');
  let invoice: { total_kurus: number; paid_kurus: number } | null = null;
  if (receipt.invoiceId !== undefined) {
    invoice = await db
      .prepare(
        `SELECT total_kurus, paid_kurus FROM invoices WHERE id = ? AND partner_id = ? AND status = 'issued'`,
      )
      .bind(receipt.invoiceId, receipt.partnerId)
      .first();
    if (!invoice) return fail('invoice_not_open');
  } else {
    // A payment not matched to an invoice still belongs to a partner that exists: the entry
    // would otherwise open a receivable account for nobody.
    const partner = await db
      .prepare('SELECT 1 AS yes FROM partners WHERE id = ?')
      .bind(receipt.partnerId)
      .first();
    if (!partner) return fail('not_found');
  }
  const id = newId();
  const paid = invoice !== null && invoice.paid_kurus + receipt.amountKurus >= invoice.total_kurus;
  const statements: D1PreparedStatement[] = [
    db
      .prepare(
        `INSERT INTO receipts (id, partner_id, invoice_id, amount_kurus, value_date, bank_ref, source, created_by, created_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        receipt.partnerId,
        receipt.invoiceId ?? null,
        receipt.amountKurus,
        receipt.valueDate,
        receipt.bankRef.trim(),
        receipt.source,
        staffId,
        at,
      ),
    ...journalStatements(
      db,
      {
        kind: 'receipt',
        memo: `Payment ${receipt.bankRef.trim()}`,
        refId: id,
        createdBy: staffId,
        lines: [
          { account: '102', debit: receipt.amountKurus },
          { account: receivable(receipt.partnerId), credit: receipt.amountKurus },
        ],
      },
      at,
    ),
    auditStatement(db, at, `staff:${staffId}`, 'receipt.recorded', `receipt:${id}`, {
      partner: receipt.partnerId,
      invoice: receipt.invoiceId ?? null,
    }),
  ];
  if (receipt.invoiceId !== undefined) {
    statements.push(
      db
        .prepare(
          `UPDATE invoices SET paid_kurus = paid_kurus + ?,
             status = CASE WHEN paid_kurus + ? >= total_kurus THEN 'paid' ELSE status END
           WHERE id = ? AND status = 'issued'`,
        )
        .bind(receipt.amountKurus, receipt.amountKurus, receipt.invoiceId),
      // Decided by what the invoices are once this receipt is in, not by what was read before the
      // batch: two part payments arriving together still release the payouts.
      //
      // One delivery can bill several creditors and pays the agent once (DESIGN §4.3). The payout
      // is ready when the invoice of the case it was priced on is paid, or as soon as the paid
      // fees of that delivery's cases cover it: the agent doesn't wait for the slowest creditor,
      // and 2earl never pays out more than it has been paid for that vehicle.
      db
        .prepare(
          `UPDATE payouts SET status = 'ready', updated_at = ?
           WHERE status = 'awaiting_receipt'
             AND vehicle_id IN (SELECT c.vehicle_id FROM invoice_lines il JOIN cases c ON c.id = il.case_id
                                WHERE il.invoice_id = ?)
             AND (
               EXISTS (SELECT 1 FROM invoice_lines il JOIN invoices i ON i.id = il.invoice_id
                       WHERE il.case_id = payouts.case_id AND i.status = 'paid')
               OR (SELECT ifnull(sum(c.fee_kurus), 0) FROM cases c
                   WHERE c.vehicle_id = payouts.vehicle_id AND c.status = 'delivered'
                     AND c.delivered_at = payouts.created_at
                     AND EXISTS (SELECT 1 FROM invoice_lines il JOIN invoices i ON i.id = il.invoice_id
                                 WHERE il.case_id = c.id AND i.status = 'paid')) >= payouts.gross_kurus)`,
        )
        .bind(at, receipt.invoiceId),
    );
  }
  try {
    await db.batch(statements);
  } catch (error) {
    if (
      error instanceof Error &&
      /UNIQUE constraint failed: receipts\.bank_ref/.test(error.message)
    ) {
      return fail('duplicate_bank_ref');
    }
    throw error;
  }
  if (receipt.invoiceId !== undefined) {
    const after = await db
      .prepare('SELECT status, number, total_kurus FROM invoices WHERE id = ?')
      .bind(receipt.invoiceId)
      .first<{ status: string; number: string | null; total_kurus: number }>();
    const becamePaid = after?.status === 'paid';
    if (becamePaid) {
      await outboxStatement(db, at, receipt.partnerId, 'invoice.paid', {
        invoice_id: receipt.invoiceId,
        number: after.number,
        total_kurus: after.total_kurus,
        bank_ref: receipt.bankRef.trim(),
      }).run();
    }
    return ok({ id, invoice_paid: becamePaid });
  }
  return ok({ id, invoice_paid: paid });
}

// ---------------------------------------------------------------------------------------------
// 4. Payout

/**
 * An admin orders a ready payout. Below the dual-approval amount that is enough; at or above it, a
 * second, different admin must approve. In development mode one admin does both.
 */
export async function orderPayout(
  db: D1Database,
  staffId: string,
  payoutId: string,
  at: number,
): Promise<Result<{ status: 'ready' | 'approved' }>> {
  const payout = await db
    .prepare(
      `SELECT p.status, p.gross_kurus, p.ordered_by, p.confirmed_by, p.iban, a.iban AS agent_iban,
         a.iban_verified_at, p.document_kind, p.document_no
       FROM payouts p JOIN agents a ON a.user_id = p.agent_id WHERE p.id = ?`,
    )
    .bind(payoutId)
    .first<{
      status: string;
      document_kind: DocumentKind | null;
      document_no: string | null;
      gross_kurus: number;
      ordered_by: string | null;
      confirmed_by: string | null;
      iban: string | null;
      agent_iban: string | null;
      iban_verified_at: number | null;
    }>();
  if (!payout) return fail('not_found');
  if (payout.status !== 'ready') return fail('payout_not_ready', payout.status);
  // An agent registered for tax is paid against their own e-Fatura or e-SMM (VUK 229, 236): no
  // document, no payment, and no VAT to deduct.
  if (
    (payout.document_kind === 'e_fatura' || payout.document_kind === 'e_smm') &&
    payout.document_no === null
  ) {
    return fail('agent_document_missing');
  }
  // Money goes only to an IBAN staff have checked is in the agent's own name.
  if (payout.iban_verified_at === null || payout.agent_iban === null) {
    return fail('iban_not_verified');
  }
  // A second order checks the IBAN fixed by the first one still is the agent's, verified.
  if (payout.iban !== null && payout.iban !== payout.agent_iban) return fail('iban_changed');
  const settings = await readSettings(db);
  const alone = settings.dev_mode === 1;
  // Whoever confirmed the delivery that earned this payout doesn't also order it.
  if (payout.confirmed_by === staffId && !alone) return fail('same_staff');
  const needsSecond = payout.gross_kurus >= settings.dual_approval_kurus && !alone;

  if (payout.ordered_by === null) {
    const status = needsSecond ? 'ready' : 'approved';
    const results = await db.batch([
      db
        .prepare(
          `UPDATE payouts SET ordered_by = ?, approved_by = ?, status = ?, iban = ?, updated_at = ?
           WHERE id = ? AND status = 'ready' AND ordered_by IS NULL`,
        )
        .bind(staffId, needsSecond ? null : staffId, status, payout.agent_iban, at, payoutId),
      auditStatementIf(
        db,
        at,
        `staff:${staffId}`,
        'payout.ordered',
        `payout:${payoutId}`,
        {},
        'EXISTS (SELECT 1 FROM payouts WHERE id = ? AND ordered_by = ? AND updated_at = ?)',
        payoutId,
        staffId,
        at,
      ),
    ]);
    // Another admin ordered it in the same moment: the page shows who, on reload.
    if (results[0]?.meta.changes !== 1) return fail('conflict_retry');
    return ok({ status });
  }
  if (payout.ordered_by === staffId && !alone) return fail('second_approver_required');
  const results = await db.batch([
    db
      .prepare(
        `UPDATE payouts SET approved_by = ?, status = 'approved', updated_at = ?
         WHERE id = ? AND status = 'ready' AND ordered_by = ?`,
      )
      .bind(staffId, at, payoutId, payout.ordered_by),
    auditStatementIf(
      db,
      at,
      `staff:${staffId}`,
      'payout.approved',
      `payout:${payoutId}`,
      {},
      `EXISTS (SELECT 1 FROM payouts WHERE id = ? AND approved_by = ? AND status = 'approved' AND updated_at = ?)`,
      payoutId,
      staffId,
      at,
    ),
  ]);
  if (results[0]?.meta.changes !== 1) return fail('conflict_retry');
  return ok({ status: 'approved' });
}

/** The bank has sent the money: the debt to the agent is settled from the bank account. */
export async function markPayoutSent(
  db: D1Database,
  staffId: string,
  payoutId: string,
  bankRef: string,
  at: number,
): Promise<Result<null>> {
  const payout = await db
    .prepare(
      `SELECT p.agent_id, p.case_id, p.net_kurus, p.status, p.iban, a.iban AS agent_iban,
         a.iban_verified_at, p.document_kind, p.document_no
       FROM payouts p JOIN agents a ON a.user_id = p.agent_id WHERE p.id = ?`,
    )
    .bind(payoutId)
    .first<{
      document_kind: DocumentKind | null;
      document_no: string | null;
      agent_id: string;
      case_id: string;
      net_kurus: number;
      status: string;
      iban: string | null;
      agent_iban: string | null;
      iban_verified_at: number | null;
    }>();
  if (!payout) return fail('not_found');
  if (payout.status !== 'approved') return fail('payout_not_approved', payout.status);
  // Sent only to the IBAN fixed when it was ordered, while it is still the agent's verified one:
  // an IBAN changed after approval (by the agent, or by someone in their account) stops it here.
  if (
    payout.iban === null ||
    payout.iban !== payout.agent_iban ||
    payout.iban_verified_at === null
  ) {
    return fail('iban_changed');
  }
  if (!bankRef.trim()) return fail('missing_bank_ref');
  // Paying someone without a tax registration, we issue the gider pusulası (VUK 234): GP-<year>-<six
  // digits>, one series a year. One already prepared and sent to the agent keeps its number and
  // date; otherwise it is numbered and dated on the day of payment.
  const year = new Date((at + 3 * 3600) * 1000).getUTCFullYear();
  const gp =
    payout.document_kind === 'gider_pusulasi' && payout.document_no === null
      ? `GP-${String(year)}-${String(
          ((
            await db
              .prepare(
                `SELECT count(*) AS n FROM payouts WHERE document_kind = 'gider_pusulasi' AND document_no LIKE ?`,
              )
              .bind(`GP-${String(year)}-%`)
              .first<{ n: number }>()
          )?.n ?? 0) + 1,
        ).padStart(6, '0')}`
      : null;
  try {
    await db.batch([
      db
        .prepare(
          `UPDATE payouts SET status = 'sent', bank_ref = ?, updated_at = ?,
             document_no = coalesce(document_no, ?), document_at = coalesce(document_at, ?),
             document_by = coalesce(document_by, ?)
           WHERE id = ? AND status = 'approved'`,
        )
        .bind(
          bankRef.trim(),
          at,
          gp,
          gp === null ? null : at,
          gp === null ? null : `staff:${staffId}`,
          payoutId,
        ),
      ...journalStatements(
        db,
        {
          kind: 'payout',
          memo: `Payout ${bankRef.trim()}`,
          caseId: payout.case_id,
          refId: payoutId,
          createdBy: staffId,
          lines: [
            { account: payable(payout.agent_id), debit: payout.net_kurus },
            { account: '102', credit: payout.net_kurus },
          ],
        },
        at,
      ),
      auditStatement(db, at, `staff:${staffId}`, 'payout.sent', `payout:${payoutId}`),
    ]);
  } catch (error) {
    if (
      error instanceof Error &&
      /UNIQUE constraint failed: payouts\.bank_ref/.test(error.message)
    ) {
      return fail('duplicate_bank_ref');
    }
    // Marked as sent by someone else in the same moment: its entry is booked once.
    if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) {
      return fail('conflict_retry');
    }
    throw error;
  }
  return ok(null);
}

/**
 * Ensures a gider pusulası payout has an official GP-<year>-<six digits> number and date recorded,
 * returning its details so Merkez can prepare and email it to the agent.
 */
export async function prepareGiderPusulasi(
  db: D1Database,
  staffId: string,
  payoutId: string,
  at: number,
): Promise<
  Result<{
    agent_id: string;
    document_no: string;
    document_at: number;
    gross_kurus: number;
    withholding_kurus: number;
    net_kurus: number;
    plate: string | null;
  }>
> {
  const row = await db
    .prepare(
      `SELECT p.agent_id, p.document_kind, p.document_no, p.document_at, p.gross_kurus,
         p.withholding_kurus, p.net_kurus, p.status, vp.plate
       FROM payouts p
       LEFT JOIN vehicle_plates vp ON vp.vehicle_id = p.vehicle_id AND vp.valid_to IS NULL
       WHERE p.id = ?`,
    )
    .bind(payoutId)
    .first<{
      agent_id: string;
      document_kind: DocumentKind | null;
      document_no: string | null;
      document_at: number | null;
      gross_kurus: number;
      withholding_kurus: number;
      net_kurus: number;
      status: string;
      plate: string | null;
    }>();
  if (!row) return fail('not_found');
  if (row.document_kind !== 'gider_pusulasi') return fail('not_gider_pusulasi');
  if (row.status === 'cancelled') return fail('payout_cancelled');

  let docNo = row.document_no;
  let docAt = row.document_at;
  if (!docNo) {
    const year = new Date((at + 3 * 3600) * 1000).getUTCFullYear();
    const count =
      (
        await db
          .prepare(
            `SELECT count(*) AS n FROM payouts WHERE document_kind = 'gider_pusulasi' AND document_no LIKE ?`,
          )
          .bind(`GP-${String(year)}-%`)
          .first<{ n: number }>()
      )?.n ?? 0;
    docNo = `GP-${String(year)}-${String(count + 1).padStart(6, '0')}`;
    docAt = at;
    await db.batch([
      db
        .prepare(
          `UPDATE payouts SET document_no = coalesce(document_no, ?), document_at = coalesce(document_at, ?),
             document_by = coalesce(document_by, ?), updated_at = ?
           WHERE id = ?`,
        )
        .bind(docNo, docAt, `staff:${staffId}`, at, payoutId),
      auditStatement(
        db,
        at,
        `staff:${staffId}`,
        'payout.gider_pusulasi_prepared',
        `payout:${payoutId}`,
        {
          document_no: docNo,
        },
      ),
    ]);
  }
  return ok({
    agent_id: row.agent_id,
    document_no: docNo,
    document_at: docAt ?? at,
    gross_kurus: row.gross_kurus,
    withholding_kurus: row.withholding_kurus,
    net_kurus: row.net_kurus,
    plate: row.plate,
  });
}

/**
 * The agent's own e-Fatura, e-Arşiv invoice or e-SMM for a payout, entered by the agent in Emanet
 * Saha or by staff. The first time, its VAT becomes deductible (191) and is owed to the agent; the
 * number can be corrected until the payout is sent. Not for a gider pusulası: we issue that.
 */
export async function recordPayoutDocument(
  db: D1Database,
  actor: { kind: 'agent' | 'staff'; id: string },
  payoutId: string,
  input: { number: string; date: string },
  at: number,
): Promise<Result<{ document_no: string; document_at: number }>> {
  const payout = await db
    .prepare(
      'SELECT agent_id, case_id, status, document_kind, document_no, kdv_kurus FROM payouts WHERE id = ?',
    )
    .bind(payoutId)
    .first<{
      agent_id: string;
      case_id: string;
      status: string;
      document_kind: DocumentKind | null;
      document_no: string | null;
      kdv_kurus: number;
    }>();
  if (!payout || (actor.kind === 'agent' && payout.agent_id !== actor.id)) return fail('not_found');
  if (payout.document_kind !== 'e_fatura' && payout.document_kind !== 'e_smm') {
    return fail('no_agent_document');
  }
  if (payout.status === 'sent' || payout.status === 'cancelled') {
    return fail('payout_closed', payout.status);
  }
  const number = typeof input.number === 'string' ? input.number.trim().toUpperCase() : '';
  if (!E_DOCUMENT_NUMBER.test(number)) return fail('invalid_document_number');
  const date = typeof input.date === 'string' ? input.date.trim() : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return fail('invalid_document_date');
  // The document's date, at noon Turkey time; not before the work, not in the future.
  const documentAt = Date.parse(`${date}T12:00:00+03:00`) / 1000;
  const booked = await db
    .prepare('SELECT created_at FROM payouts WHERE id = ?')
    .bind(payoutId)
    .first<{ created_at: number }>();
  if (
    !Number.isFinite(documentAt) ||
    documentAt > at + 86_400 ||
    documentAt < (booked?.created_at ?? 0) - 86_400
  ) {
    return fail('invalid_document_date');
  }
  const by = `${actor.kind}:${actor.id}`;
  const first = payout.document_no === null;
  try {
    await db.batch([
      db
        .prepare(
          `UPDATE payouts SET document_no = ?, document_at = ?, document_by = ?, updated_at = ?
           WHERE id = ? AND status NOT IN ('sent', 'cancelled')`,
        )
        .bind(number, documentAt, by, at, payoutId),
      ...(first && payout.kdv_kurus > 0
        ? journalStatements(
            db,
            {
              kind: 'agent_document',
              memo: `Agent document ${number}`,
              caseId: payout.case_id,
              refId: payoutId,
              createdBy: by,
              lines: [
                { account: '191', debit: payout.kdv_kurus },
                { account: payable(payout.agent_id), credit: payout.kdv_kurus },
              ],
            },
            at,
          )
        : []),
      auditStatement(db, at, by, 'payout.document', `payout:${payoutId}`, {
        number,
        before: payout.document_no,
      }),
    ]);
  } catch (error) {
    if (
      error instanceof Error &&
      /UNIQUE constraint failed: payouts\.document/.test(error.message)
    ) {
      return fail('document_number_taken');
    }
    if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) {
      return fail('conflict_retry');
    }
    throw error;
  }
  return ok({ document_no: number, document_at: documentAt });
}

export interface PayoutDocument {
  id: string;
  document_kind: DocumentKind | null;
  document_no: string | null;
  document_at: number | null;
  tax_class: TaxClass | null;
  /** Fee before VAT, VAT, withholding (rate and article), and what is paid. */
  gross_kurus: number;
  kdv_kurus: number;
  withholding_bp: number;
  withholding_basis: string | null;
  withholding_kurus: number;
  net_kurus: number;
  status: string;
  delivered_at: number;
  paid_at: number | null;
  plate: string | null;
  agent: { id: string; name: string | null; address: string | null; vkn: string | null };
}

/**
 * Everything a payment's tax document needs, but the ID number (the caller opens that where it
 * must): the gider pusulası we print, or what the agent puts on their own invoice or e-SMM.
 */
export async function payoutDocument(
  db: D1Database,
  payoutId: string,
): Promise<Result<PayoutDocument & { tckn_enc: string | null }>> {
  const row = await db
    .prepare(
      `SELECT p.id, p.document_kind, p.document_no, p.document_at, p.tax_class, p.gross_kurus,
         p.kdv_kurus, p.withholding_bp, p.withholding_basis, p.withholding_kurus, p.net_kurus,
         p.status, p.created_at AS delivered_at,
         CASE WHEN p.status = 'sent' THEN p.updated_at END AS paid_at,
         (SELECT plate FROM vehicle_plates vp WHERE vp.vehicle_id = p.vehicle_id
            ORDER BY vp.valid_to IS NULL DESC, vp.valid_from DESC LIMIT 1) AS plate,
         a.user_id AS agent_id, a.legal_name, a.address, a.vkn, a.tckn_enc
       FROM payouts p JOIN agents a ON a.user_id = p.agent_id WHERE p.id = ?`,
    )
    .bind(payoutId)
    .first<
      Omit<PayoutDocument, 'agent'> & {
        agent_id: string;
        legal_name: string | null;
        address: string | null;
        vkn: string | null;
        tckn_enc: string | null;
      }
    >();
  if (!row) return fail('not_found');
  const { agent_id, legal_name, address, vkn, ...rest } = row;
  return ok({ ...rest, agent: { id: agent_id, name: legal_name, address, vkn } });
}

// ---------------------------------------------------------------------------------------------
// Reports

export interface BalanceRow {
  code: string;
  name: string;
  debit_kurus: number;
  credit_kurus: number;
}

/** The trial balance: totals per account. Debits and credits are always equal in sum. */
export async function trialBalance(db: D1Database): Promise<BalanceRow[]> {
  const { results } = await db
    .prepare(
      `SELECT a.code, a.name, coalesce(sum(l.debit_kurus), 0) AS debit_kurus,
         coalesce(sum(l.credit_kurus), 0) AS credit_kurus
       FROM ledger_accounts a LEFT JOIN journal_lines l ON l.account_code = a.code
       GROUP BY a.code ORDER BY a.code`,
    )
    .all<BalanceRow>();
  return results;
}
