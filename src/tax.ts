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

/** The 26th of the month after `month`: when its withholding return (muhtasar) is due. */
export function muhtasarDue(month: string): string {
  const [y, m] = month.split('-').map(Number) as [number, number];
  const next = m === 12 ? `${String(y + 1)}-01` : `${String(y)}-${String(m + 1).padStart(2, '0')}`;
  return `${next}-26`;
}
