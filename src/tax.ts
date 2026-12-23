/**
 * What tax law wants for a payment to an agent (docs/ACCOUNTING.md). The agent's profile and regime
 * decide the document, whether VAT is added and which withholding applies; the rates themselves
 * are settings, because the accountant confirms them and the law changes them.
 *
 * - Someone not registered for tax: we issue a gider pusulası and withhold income tax on the gross
 *   (GVK 94/2-b, occasional independent work; 20 %). No VAT.
 * - Someone with an esnaf muafiyeti belgesi: gider pusulası, withholding under GVK 94/13-d (other
 *   services bought from the exempt; 10 %). No VAT.
 * - A sole trader with a commercial business: they issue an e-Fatura or e-Arşiv invoice with VAT;
 *   no income-tax withholding on commercial earnings.
 * - A sole trader in a profession (serbest meslek): they issue an e-SMM with VAT; we withhold 20 %
 *   (GVK 94/2-b) and the e-SMM shows it.
 * - A company: e-Fatura with VAT, no withholding.
 *
 * The withholding is on the fee before VAT. The fee shown to the agent is before VAT; an agent
 * registered for VAT adds it on their document and we pay it (and deduct it, account 191).
 */
import type { SettingKey } from './settings';

export type TaxProfile = 'individual' | 'sole_trader' | 'company';
export type TaxRegime = 'non_taxpayer' | 'esnaf_exempt' | 'commercial' | 'professional';
export type TaxClass = TaxRegime | 'company';
export type DocumentKind = 'gider_pusulasi' | 'e_smm' | 'e_fatura';

export const TAX_PROFILES: readonly TaxProfile[] = ['individual', 'sole_trader', 'company'];

/** The regimes open to each profile; the first is what an agent who says nothing gets. */
export const REGIMES: Record<TaxProfile, readonly TaxRegime[]> = {
  individual: ['non_taxpayer', 'esnaf_exempt'],
  sole_trader: ['commercial', 'professional'],
  company: [],
};

export interface TaxRule {
  document: DocumentKind;
  /** VAT is added to the fee (the agent is registered for VAT). */
  kdv: boolean;
  /** The article the withholding falls under, or null when there is none. */
  basis: string | null;
  rate: SettingKey;
  /** Who issues the document: we (gider pusulası) or the agent. */
  issuedBy: 'emanet' | 'agent';
}

export const TAX_RULES: Record<TaxClass, TaxRule> = {
  non_taxpayer: {
    document: 'gider_pusulasi',
    kdv: false,
    basis: 'GVK 94/2-b',
    rate: 'withholding_non_taxpayer_bp',
    issuedBy: 'emanet',
  },
  esnaf_exempt: {
    document: 'gider_pusulasi',
    kdv: false,
    basis: 'GVK 94/13-d',
    rate: 'withholding_esnaf_exempt_bp',
    issuedBy: 'emanet',
  },
  commercial: {
    document: 'e_fatura',
    kdv: true,
    basis: null,
    rate: 'withholding_commercial_bp',
    issuedBy: 'agent',
  },
  professional: {
    document: 'e_smm',
    kdv: true,
    basis: 'GVK 94/2-b',
    rate: 'withholding_professional_bp',
    issuedBy: 'agent',
  },
  company: {
    document: 'e_fatura',
    kdv: true,
    basis: null,
    rate: 'withholding_company_bp',
    issuedBy: 'agent',
  },
};

/** The regime a profile ends up with: what the agent chose if it fits, else the first. */
export function regimeFor(profile: TaxProfile, regime: unknown): TaxRegime | null {
  const open = REGIMES[profile];
  if (open.length === 0) return null;
  return open.includes(regime as TaxRegime) ? (regime as TaxRegime) : (open[0] ?? null);
}

export function taxClassOf(profile: TaxProfile, regime: TaxRegime | null): TaxClass {
  return profile === 'company' ? 'company' : (regimeFor(profile, regime) ?? 'non_taxpayer');
}

/**
 * The number of an e-Fatura, e-Arşiv invoice or e-SMM as GİB forms it: a three-character prefix,
 * the year and a nine-digit sequence ("ABC2026000000123").
 */
export const E_DOCUMENT_NUMBER = /^[A-Z0-9]{3}20\d{2}\d{9}$/;

/**
 * Turkish holidays that fall on a fixed date (2429 sayılı Kanun): a deadline on one of these moves
 * to the next working day (VUK 18). Religious holidays move each year and are not listed: the
 * accountant's calendar has them; Merkez says so next to the date.
 */
const FIXED_HOLIDAYS = ['01-01', '04-23', '05-01', '05-19', '07-15', '08-30', '10-29'];

/** `day` (YYYY-MM-DD) or, when it is a weekend or a fixed holiday, the next working day (VUK 18). */
export function nextWorkingDay(day: string): string {
  const d = new Date(`${day}T00:00:00Z`);
  for (;;) {
    const weekday = d.getUTCDay();
    const iso = d.toISOString().slice(0, 10);
    if (weekday !== 0 && weekday !== 6 && !FIXED_HOLIDAYS.includes(iso.slice(5))) return iso;
    d.setUTCDate(d.getUTCDate() + 1);
  }
}

export function nextMonth(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  return m === 12 ? `${String(y + 1)}-01` : `${String(y)}-${String(m + 1).padStart(2, '0')}`;
}

/**
 * When the month's withholding return (muhtasar ve prim hizmet beyannamesi) is due: the 26th of the
 * next month, moved to the next working day when that is a weekend or a holiday (VUK 18).
 */
export function muhtasarDue(month: string): string {
  return nextWorkingDay(`${nextMonth(month)}-26`);
}

/** When the month's VAT return (KDV-1) is due: the 28th of the next month (KDV 41), VUK 18 as above. */
export function kdvDue(month: string): string {
  return nextWorkingDay(`${nextMonth(month)}-28`);
}

/**
 * When a quarter's provisional corporate tax ('2026-Q4') is due: the 17th of the second month after
 * it (GVK mük. 120), VUK 18 as above. The fourth quarter counts again since Law 7566 (2025).
 */
export function provisionalDue(quarter: string): string {
  const last = `${quarter.slice(0, 4)}-${String(Number(quarter.slice(6)) * 3).padStart(2, '0')}`;
  return nextWorkingDay(`${nextMonth(nextMonth(last))}-17`);
}

/**
 * GİB's code for a KDV tevkifatı on the e-invoice. Our service to a bank falls under "diğer
 * hizmetler" (KDV GUT I/C-2.1.3.2.13): code 616, 5/10. Another share has no code we know of; the
 * accountant names it.
 */
export function kdvWithholdingCode(tenths: number): string | null {
  return tenths === 5 ? '616' : null;
}
