/**
 * What Emanet owes now (docs/ACCOUNTING.md, "What is owed"): the taxes that follow from what is
 * booked, month by month with their last days, and the agents' fees not sent yet. An estimate: the
 * accountant's return decides the amount. Emanet doesn't know costs or input VAT booked elsewhere
 * (rent, software, salaries), so VAT and provisional tax are at most what is shown here.
 */
import { monthOf } from './accounting';
import { auditStatement } from './audit';
import { provider } from './provider';
import { fail, ok, type Result } from './result';
import { readSettings } from './settings';
import { kdvDue, muhtasarDue, nextMonth, provisionalDue } from './tax';

export type TaxKind = 'withholding' | 'vat' | 'provisional';

/** GİB's tax type codes (vergi türü kodu), which banks ask for with the period. */
const TAX_CODE: Record<TaxKind, string> = {
  withholding: '0003',
  vat: '0015',
  provisional: '0033',
};

export interface TaxDue {
  tax: TaxKind;
  /** '2026-12', or '2026-Q4' for provisional tax. */
  period: string;
  code: string;
  due: string;
  /** accruing: the period isn't over; due: it is, and the last day hasn't passed. */
  status: 'accruing' | 'due' | 'overdue' | 'paid';
  /** The tax itself. */
  tax_kurus: number;
  /** Stamp duty on the return, paid with it; 0 for provisional tax (not included). */
  stamp_kurus: number;
  total_kurus: number;
  /** VAT only: excess deductible VAT carried in from the months before. */
  carried_in_kurus: number;
  paid: { amount_kurus: number; paid_on: string; reference: string | null } | null;
}

export interface Dues {
  taxes: TaxDue[];
  totals: {
    /** Withholding, VAT and their stamp duty, not marked paid. */
    tax_office_kurus: number;
    /** Provisional corporate tax, not marked paid: an upper bound. */
    provisional_kurus: number;
    agents_kurus: number;
  };
  /** Agents' fees not sent yet, by where they stand. */
  agents: {
    status: 'awaiting_receipt' | 'ready' | 'approved';
    payouts: number;
    net_kurus: number;
    /** Of these, how many wait for the agent's own e-Fatura or e-SMM. */
    documents_missing: number;
  }[];
  corporate_tax_bp: number;
  /** Where our taxes are filed; null until the company details are entered. */
  payer: { name: string; tax_office: string; vkn: string } | null;
}

const today = (at: number) => new Date((at + 3 * 3600) * 1000).toISOString().slice(0, 10);
const quarterOf = (month: string) =>
  `${month.slice(0, 4)}-Q${String(Math.ceil(Number(month.slice(5)) / 3))}`;

export async function dues(db: D1Database, at: number): Promise<Dues> {
  const [settings, company, booked, payments, open] = await Promise.all([
    readSettings(db, at),
    provider(db),
    db
      .prepare(
        `SELECT strftime('%Y-%m', e.occurred_at + 10800, 'unixepoch') AS month,
           sum(CASE WHEN l.account_code = '360' THEN l.credit_kurus - l.debit_kurus ELSE 0 END) AS withheld,
           sum(CASE WHEN l.account_code = '391' THEN l.credit_kurus - l.debit_kurus ELSE 0 END) AS vat_out,
           sum(CASE WHEN l.account_code = '191' THEN l.debit_kurus - l.credit_kurus ELSE 0 END) AS vat_in,
           sum(CASE WHEN l.account_code = '600' THEN l.credit_kurus - l.debit_kurus
                    WHEN l.account_code = '740' THEN l.credit_kurus - l.debit_kurus ELSE 0 END) AS profit
         FROM journal_entries e JOIN journal_lines l ON l.entry_id = e.id
         GROUP BY month ORDER BY month`,
      )
      .all<{ month: string; withheld: number; vat_out: number; vat_in: number; profit: number }>(),
    db.prepare('SELECT tax, period, amount_kurus, paid_on, reference FROM tax_payments').all<{
      tax: TaxKind;
      period: string;
      amount_kurus: number;
      paid_on: string;
      reference: string | null;
    }>(),
    db
      .prepare(
        `SELECT status, count(*) AS payouts, sum(net_kurus) AS net_kurus,
           sum(document_kind IN ('e_fatura', 'e_smm') AND document_no IS NULL) AS documents_missing
         FROM payouts WHERE status IN ('awaiting_receipt', 'ready', 'approved') GROUP BY status`,
      )
      .all<{
        status: Dues['agents'][number]['status'];
        payouts: number;
        net_kurus: number;
        documents_missing: number | null;
      }>(),
  ]);
  const day = today(at);
  const now = monthOf(at);
  const taxes: TaxDue[] = [];
  const add = (
    tax: TaxKind,
    period: string,
    due: string,
    over: boolean,
    amount: number,
    stamp: number,
    carriedIn = 0,
  ) => {
    const row = payments.results.find((p) => p.tax === tax && p.period === period);
    taxes.push({
      tax,
      period,
      code: TAX_CODE[tax],
      due,
      status: row ? 'paid' : !over ? 'accruing' : day > due ? 'overdue' : 'due',
      tax_kurus: amount,
      stamp_kurus: stamp,
      total_kurus: amount + stamp,
      carried_in_kurus: carriedIn,
      paid: row
        ? { amount_kurus: row.amount_kurus, paid_on: row.paid_on, reference: row.reference }
        : null,
    });
  };

  const byMonth = new Map(booked.results.map((row) => [row.month, row]));
  const first = booked.results[0]?.month;
  let carried = 0;
  let year = '';
  let profit = 0;
  let provisional = 0;
  // Every month since the first booking: a VAT return is due for a month without sales too.
  for (let month = first; month !== undefined && month <= now; month = nextMonth(month)) {
    const row = byMonth.get(month);
    const over = month < now;
    if (row && row.withheld > 0) {
      add(
        'withholding',
        month,
        muhtasarDue(month),
        over,
        row.withheld,
        settings.return_stamp_withholding_kurus,
      );
    }
    const vat = (row?.vat_out ?? 0) - (row?.vat_in ?? 0) - carried;
    add(
      'vat',
      month,
      kdvDue(month),
      over,
      Math.max(0, vat),
      settings.return_stamp_vat_kurus,
      carried,
    );
    carried = Math.max(0, -vat);

    // Provisional tax is on the year's profit so far, less what earlier quarters already took.
    if (month.slice(0, 4) !== year) {
      year = month.slice(0, 4);
      profit = 0;
      provisional = 0;
    }
    profit += row?.profit ?? 0;
    const quarter = quarterOf(month);
    if (month === now || quarterOf(nextMonth(month)) !== quarter) {
      const amount = Math.max(
        0,
        Math.round((profit * settings.corporate_tax_bp) / 10_000) - provisional,
      );
      if (amount > 0) {
        add('provisional', quarter, provisionalDue(quarter), quarter < quarterOf(now), amount, 0);
      }
      provisional += amount;
    }
  }
  taxes.sort((a, b) => (a.due < b.due ? -1 : a.due > b.due ? 1 : 0));

  const unpaid = taxes.filter((t) => t.status !== 'paid');
  const sum = (rows: TaxDue[]) => rows.reduce((n, t) => n + t.total_kurus, 0);
  const agents = open.results.map((row) => ({
    ...row,
    documents_missing: row.documents_missing ?? 0,
  }));
  return {
    taxes,
    totals: {
      tax_office_kurus: sum(unpaid.filter((t) => t.tax !== 'provisional')),
      provisional_kurus: sum(unpaid.filter((t) => t.tax === 'provisional')),
      agents_kurus: agents.reduce((n, row) => n + row.net_kurus, 0),
    },
    agents,
    corporate_tax_bp: settings.corporate_tax_bp,
    payer: company ? { name: company.name, tax_office: company.taxOffice, vkn: company.vkn } : null,
  };
}

const realDay = (day: string) =>
  /^\d{4}-\d{2}-\d{2}$/.test(day) &&
  Number.isFinite(Date.parse(`${day}T00:00:00Z`)) &&
  new Date(`${day}T00:00:00Z`).toISOString().slice(0, 10) === day;

/** Staff paid a tax: what was really paid, once per tax and period, after the period is over. */
export async function recordTaxPayment(
  db: D1Database,
  staffId: string,
  input: {
    tax: string;
    period: string;
    amount_kurus: number;
    paid_on: string;
    reference?: string;
  },
  at: number,
): Promise<Result<null>> {
  const row = (await dues(db, at)).taxes.find(
    (t) => t.tax === input.tax && t.period === input.period,
  );
  if (!row) return fail('not_found');
  if (row.status === 'paid') return fail('tax_already_paid');
  if (row.status === 'accruing') return fail('month_not_over');
  if (!Number.isSafeInteger(input.amount_kurus) || input.amount_kurus < 0) {
    return fail('invalid_amount');
  }
  if (!realDay(input.paid_on) || input.paid_on > today(at)) return fail('invalid_paid_on');
  const reference = (input.reference ?? '').trim().slice(0, 100) || null;
  try {
    await db.batch([
      db
        .prepare(
          `INSERT INTO tax_payments (tax, period, amount_kurus, paid_on, reference, recorded_by, recorded_at)
           VALUES (?, ?, ?, ?, ?, ?, ?)`,
        )
        .bind(row.tax, row.period, input.amount_kurus, input.paid_on, reference, staffId, at),
      auditStatement(db, at, `staff:${staffId}`, 'tax.paid', `tax:${row.tax}:${row.period}`, {
        amount_kurus: input.amount_kurus,
        estimated_kurus: row.total_kurus,
        paid_on: input.paid_on,
        reference,
      }),
    ]);
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) {
      return fail('tax_already_paid');
    }
    throw error;
  }
  return ok(null);
}

/** The mark was a mistake: the tax is owed again. The audit log keeps what was recorded. */
export async function removeTaxPayment(
  db: D1Database,
  staffId: string,
  tax: string,
  period: string,
  at: number,
): Promise<Result<null>> {
  const row = await db
    .prepare(
      'SELECT amount_kurus, paid_on, reference FROM tax_payments WHERE tax = ? AND period = ?',
    )
    .bind(tax, period)
    .first();
  if (!row) return fail('not_found');
  await db.batch([
    db.prepare('DELETE FROM tax_payments WHERE tax = ? AND period = ?').bind(tax, period),
    auditStatement(db, at, `staff:${staffId}`, 'tax.payment_removed', `tax:${tax}:${period}`, row),
  ]);
  return ok(null);
}
