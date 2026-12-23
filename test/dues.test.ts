import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { dues, recordTaxPayment, removeTaxPayment } from '../src/dues';
import type { ControlApi } from '../src/index';
import { journalStatements } from '../src/ledger';
import { provisionalDue } from '../src/tax';
import { db, unwrap } from './helpers';

const at = (iso: string) => Date.parse(`${iso}T12:00:00+03:00`) / 1000;

const book = (day: string, lines: { account: string; debit?: number; credit?: number }[]) =>
  db().batch(
    journalStatements(db(), { kind: 'test', memo: 'test', createdBy: 'staff-1', lines }, at(day)),
  );

const sale = (day: string, net: number) =>
  book(day, [
    { account: '120', debit: net * 1.2 },
    { account: '600', credit: net },
    { account: '391', credit: net * 0.2 },
  ]);
const fee = (day: string, gross: number) =>
  book(day, [
    { account: '740', debit: gross },
    { account: '320', credit: gross * 0.8 },
    { account: '360', credit: gross * 0.2 },
  ]);
const agentVat = (day: string, kdv: number) =>
  book(day, [
    { account: '191', debit: kdv },
    { account: '320', credit: kdv },
  ]);

const paid = (tax: string, period: string, over: Record<string, unknown> = {}) => ({
  tax,
  period,
  amount_kurus: 100_000,
  paid_on: '2027-01-26',
  ...over,
});

describe('what is owed', () => {
  it('knows the last day of each quarter’s provisional tax', () => {
    // 17 May 2026 is a Sunday.
    expect(provisionalDue('2026-Q1')).toBe('2026-05-18');
    expect(provisionalDue('2026-Q2')).toBe('2026-08-17');
    expect(provisionalDue('2026-Q3')).toBe('2026-11-17');
    expect(provisionalDue('2026-Q4')).toBe('2027-02-17');
  });

  it('owes nothing before anything is booked', async () => {
    const d = await dues(db(), at('2026-12-23'));
    expect(d.taxes).toEqual([]);
    expect(d.totals).toEqual({ tax_office_kurus: 0, provisional_kurus: 0, agents_kurus: 0 });
    expect(d.payer).toBeNull();
  });

  it('adds up withholding, VAT with what is carried, and provisional tax by quarter', async () => {
    await sale('2026-08-10', 1_000_000);
    await fee('2026-08-10', 500_000);
    // September: more deductible VAT than sales VAT, carried to October.
    await agentVat('2026-09-10', 300_000);
    await sale('2026-10-10', 2_000_000);
    await fee('2026-10-10', 1_000_000);

    const d = await dues(db(), at('2026-10-23'));
    const find = (tax: string, period: string) =>
      d.taxes.find((t) => t.tax === tax && t.period === period);
    expect(find('withholding', '2026-08')).toMatchObject({
      code: '0003',
      due: '2026-09-28',
      status: 'overdue',
      tax_kurus: 100_000,
      stamp_kurus: 94_970,
      total_kurus: 194_970,
    });
    expect(find('withholding', '2026-09')).toBeUndefined();
    expect(find('vat', '2026-08')).toMatchObject({ tax_kurus: 200_000, status: 'overdue' });
    // A return is filed, and its stamp duty paid, for a month with nothing to pay.
    expect(find('vat', '2026-09')).toMatchObject({
      tax_kurus: 0,
      total_kurus: 79_100,
      due: '2026-10-28',
      status: 'due',
    });
    expect(find('vat', '2026-10')).toMatchObject({
      tax_kurus: 100_000,
      carried_in_kurus: 300_000,
      status: 'accruing',
    });
    expect(find('provisional', '2026-Q3')).toMatchObject({
      tax_kurus: 125_000,
      stamp_kurus: 0,
      due: '2026-11-17',
      status: 'due',
    });
    // The year so far: 25 % of 1,500,000, less the third quarter's.
    expect(find('provisional', '2026-Q4')).toMatchObject({
      tax_kurus: 250_000,
      due: '2027-02-17',
      status: 'accruing',
    });
    expect(d.totals.provisional_kurus).toBe(375_000);
    expect(d.totals.tax_office_kurus).toBe(
      100_000 + 200_000 + 0 + 200_000 + 100_000 + 2 * 94_970 + 3 * 79_100,
    );
    expect(d.taxes.map((t) => t.due)).toEqual([...d.taxes.map((t) => t.due)].sort());
  });

  it('takes a paid tax off the total, once, only after its period, and can take it back', async () => {
    const now = at('2027-01-27');
    const before = (await dues(db(), now)).totals.tax_office_kurus;
    const bad = async (input: ReturnType<typeof paid>, when = now) => {
      const r = await recordTaxPayment(db(), 'staff-1', input, when);
      return r.ok ? 'ok' : r.error;
    };
    expect(await bad(paid('vat', '2027-01'))).toBe('month_not_over');
    expect(await bad(paid('vat', '2020-01'))).toBe('not_found');
    expect(await bad(paid('nope', '2026-10'))).toBe('not_found');
    expect(await bad(paid('vat', '2026-10', { amount_kurus: -1 }))).toBe('invalid_amount');
    expect(await bad(paid('vat', '2026-10', { amount_kurus: 1.5 }))).toBe('invalid_amount');
    expect(await bad(paid('vat', '2026-10', { paid_on: '2027-02-30' }))).toBe('invalid_paid_on');
    expect(await bad(paid('vat', '2026-10', { paid_on: '2027-01-28' }))).toBe('invalid_paid_on');

    // The real amount can differ from the estimate: the tax is settled either way.
    expect(await bad(paid('vat', '2026-10', { reference: ' TAH-1 ' }))).toBe('ok');
    expect(await bad(paid('vat', '2026-10'))).toBe('tax_already_paid');
    const after = await dues(db(), now);
    expect(after.totals.tax_office_kurus).toBe(before - 100_000 - 79_100);
    expect(after.taxes.find((t) => t.tax === 'vat' && t.period === '2026-10')).toMatchObject({
      status: 'paid',
      paid: { amount_kurus: 100_000, paid_on: '2027-01-26', reference: 'TAH-1' },
    });

    unwrap(await removeTaxPayment(db(), 'staff-1', 'vat', '2026-10', now));
    expect((await dues(db(), now)).totals.tax_office_kurus).toBe(before);
    expect((await removeTaxPayment(db(), 'staff-1', 'vat', '2026-10', now)).ok).toBe(false);
    const { results } = await db()
      .prepare(`SELECT action FROM audit_events WHERE subject = 'tax:vat:2026-10' ORDER BY rowid`)
      .all<{ action: string }>();
    expect(results.map((r) => r.action)).toEqual(['tax.paid', 'tax.payment_removed']);
  });

  it('answers through ControlApi', async () => {
    const control = exports.ControlApi as unknown as ControlApi;
    const d = unwrap(await control.dues());
    expect(d.corporate_tax_bp).toBe(2500);
    expect((await control.removeTaxPayment('staff-1', 'vat', '2020-01')).ok).toBe(false);
  });
});
