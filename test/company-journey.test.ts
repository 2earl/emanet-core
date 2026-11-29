import { describe, expect, it } from 'vitest';
import { companyJourneyOf, type CompanyFacts } from '../src/company-journey';
import { listOnboardings } from '../src/onboarding';
import { db, unwrap } from './helpers';

const facts = (over: Partial<CompanyFacts> = {}): CompanyFacts => ({
  status: 'in_progress',
  org: false,
  details: false,
  documents: false,
  signed: false,
  provider: true,
  ...over,
});

describe('a company joining, step by step', () => {
  it('puts the first step not done in hand, and says whose move it is', () => {
    expect(companyJourneyOf(facts({ status: 'invited' }))).toMatchObject({
      phase: 'open_link',
      turn: 'company',
    });
    expect(companyJourneyOf(facts())).toMatchObject({ phase: 'org', turn: 'company' });
    expect(companyJourneyOf(facts({ org: true })).phase).toBe('details');
    expect(companyJourneyOf(facts({ org: true, details: true })).phase).toBe('documents');
    const ready = facts({ org: true, details: true, documents: true });
    expect(companyJourneyOf(ready)).toMatchObject({ phase: 'agreement', turn: 'company' });
    // 2earl's own details missing: the company can't accept, so it is the team's move.
    expect(companyJourneyOf({ ...ready, provider: false })).toMatchObject({
      phase: 'agreement_waits',
      turn: 'staff',
    });
    const signed = companyJourneyOf({ ...ready, status: 'signed', signed: true });
    expect(signed).toMatchObject({ phase: 'approve', turn: 'staff' });
    expect(signed.steps.map((s) => s.state)).toEqual([
      'done',
      'done',
      'done',
      'done',
      'done',
      'now',
    ]);
    // Signed without a required document: the company still owes it.
    expect(
      companyJourneyOf({ ...ready, documents: false, status: 'signed', signed: true }),
    ).toMatchObject({ phase: 'documents', turn: 'company' });
    expect(companyJourneyOf(facts({ status: 'approved' }))).toMatchObject({
      phase: 'active',
      turn: null,
    });
    expect(companyJourneyOf(facts({ status: 'expired' }))).toMatchObject({
      phase: 'closed',
      turn: null,
    });
  });

  it('comes with every row of the staff list', async () => {
    const rows = unwrap(await listOnboardings(db(), null));
    for (const row of rows) expect(row.journey.steps).toHaveLength(6);
  });
});
