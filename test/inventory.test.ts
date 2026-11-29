import { describe, expect, it } from 'vitest';
import { INVENTORY, processingInventory } from '../src/inventory';
import { SETTINGS, writeSetting } from '../src/settings';
import { db, T0 } from './helpers';

describe('the processing inventory', () => {
  it('names a ground, a period and a destruction for every activity, and reads periods live', async () => {
    for (const entry of INVENTORY) {
      expect(entry.grounds.length, entry.id).toBeGreaterThan(0);
      expect(entry.recipients.length, entry.id).toBeGreaterThan(0);
      expect(entry.destruction, entry.id).not.toBe('');
      if (entry.retention.setting) {
        expect(SETTINGS[entry.retention.setting], entry.id).toBeDefined();
        expect(entry.retention.text, entry.id).toContain('{days}');
      }
    }
    await writeSetting(db(), 'support_retention_days', 400, 'staff-1', T0).run();
    const resolved = await processingInventory(db());
    const support = resolved.entries.find((e) => e.id === 'support');
    expect(support?.retention).toBe('Talep kapandıktan 400 gün sonra.');
    expect(support?.retention_days).toBe(400);
    expect(resolved.entries.every((e) => !e.retention.includes('{days}'))).toBe(true);
    expect(resolved.measures.length).toBeGreaterThan(3);
    await writeSetting(db(), 'support_retention_days', 730, 'staff-1', T0).run();
  });
});
