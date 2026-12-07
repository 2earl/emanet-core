import { describe, expect, it } from 'vitest';
import {
  E_DOCUMENT_NUMBER,
  kdvDue,
  kdvWithholdingCode,
  muhtasarDue,
  nextWorkingDay,
  regimeFor,
  TAX_RULES,
  taxClassOf,
} from '../src/tax';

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
    // 26 December 2026 is a Saturday: VUK 18 moves the deadline to Monday.
    expect(muhtasarDue('2026-11')).toBe('2026-12-28');
    expect(muhtasarDue('2026-12')).toBe('2027-01-26');
    expect(kdvDue('2026-11')).toBe('2026-12-28');
    // 28 February 2027 is a Sunday.
    expect(kdvDue('2027-01')).toBe('2027-03-01');
    // 29 October is Republic Day.
    expect(nextWorkingDay('2026-10-29')).toBe('2026-10-30');
    expect(nextWorkingDay('2026-12-30')).toBe('2026-12-30');
    expect(kdvWithholdingCode(5)).toBe('616');
    expect(kdvWithholdingCode(0)).toBeNull();
    expect(E_DOCUMENT_NUMBER.test('ABC2026000000123')).toBe(true);
    expect(E_DOCUMENT_NUMBER.test('ABC202600000012')).toBe(false);
  });
});
