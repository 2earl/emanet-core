import { describe, expect, it } from 'vitest';
import { reviewPack } from '../src/review-pack';
import { db } from './helpers';

describe('review packs', () => {
  it('gives the lawyer the texts in force with their digests, and the accountant the set-up', async () => {
    const lawyer = await reviewPack(db(), 'lawyer', true);
    expect(lawyer.documents.map((d) => d.key)).toEqual([
      'legal_service_agreement',
      'legal_agent_agreement',
    ]);
    for (const doc of lawyer.documents) {
      expect(doc.sha256).toMatch(/^[0-9a-f]{64}$/);
      expect(doc.final).toBe(false);
      expect(doc.sections.length).toBeGreaterThan(3);
    }
    expect(lawyer.signoffs.map((s) => s.key).sort()).toEqual([
      'legal_agent_agreement',
      'legal_privacy',
      'legal_service_agreement',
    ]);
    expect(lawyer.steps.at(-1)?.key).toBe('record');

    const accountant = await reviewPack(db(), 'accountant', true);
    expect(accountant.signoffs.map((s) => s.key)).toEqual(['accounting_setup']);
    expect(accountant.tax_classes.find((t) => t.class === 'non_taxpayer')).toMatchObject({
      document: 'gider_pusulasi',
      basis: 'GVK 94/2-b',
      rate_bp: 2000,
    });
    expect(accountant.questions.length).toBeGreaterThan(3);
  });
});
