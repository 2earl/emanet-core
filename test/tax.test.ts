import { describe, expect, it } from 'vitest';
import { E_DOCUMENT_NUMBER, muhtasarDue, regimeFor, TAX_RULES, taxClassOf } from '../src/tax';

describe('tax classes', () => {
  it('maps a profile and regime to the document and withholding the law wants', () => {
    expect(taxClassOf('individual', null)).toBe('non_taxpayer');
    expect(taxClassOf('individual', 'esnaf_exempt')).toBe('esnaf_exempt');
    expect(taxClassOf('individual', 'professional')).toBe('non_taxpayer');
    expect(taxClassOf('sole_trader', null)).toBe('commercial');
    expect(taxClassOf('sole_trader', 'professional')).toBe('professional');
    expect(taxClassOf('company', 'professional')).toBe('company');
    expect(regimeFor('company', 'commercial')).toBeNull();
    expect(TAX_RULES.non_taxpayer).toMatchObject({ document: 'gider_pusulasi', kdv: false });
    expect(TAX_RULES.professional).toMatchObject({
      document: 'e_smm',
      kdv: true,
      basis: 'GVK 94/2-b',
    });
    expect(TAX_RULES.company.basis).toBeNull();
  });

  it('knows when the withholding return is due and what an e-document number looks like', () => {
    expect(muhtasarDue('2026-11')).toBe('2026-12-26');
    expect(muhtasarDue('2026-12')).toBe('2027-01-26');
    expect(E_DOCUMENT_NUMBER.test('ABC2026000000123')).toBe(true);
    expect(E_DOCUMENT_NUMBER.test('ABC202600000012')).toBe(false);
  });
});
