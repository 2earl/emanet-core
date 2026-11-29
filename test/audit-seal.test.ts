import { describe, expect, it } from 'vitest';
import { auditStatement } from '../src/audit';
import { env } from 'cloudflare:workers';
import { anchorSeals, checkAuditSeals, sealAuditDays } from '../src/audit-seal';
import { db, T0 } from './helpers';

const DAY = 86_400;
// T0 is 2027-01-15 08:00 UTC; the day starts here.
const D0 = T0 - (T0 % DAY);

async function log(at: number, action: string) {
  await auditStatement(db(), at, 'staff:staff-1', action, 'case:c-1', { n: at }).run();
}

describe('sealing the audit log', () => {
  // One story: the test files share a database, so the steps build on each other.
  it('seals whole days once they end, chained, and notices a changed or added event', async () => {
    expect(await sealAuditDays(db(), T0)).toBe(0);
    expect(await checkAuditSeals(db())).toMatchObject({ latest: null, broken: null });

    await log(D0 + 100, 'case.viewed');
    await log(D0 + 200, 'case.viewed');
    await log(D0 + 2 * DAY + 5, 'case.withdrawn'); // the day between has no events

    // Nothing is sealed before the first day has ended (with its hour's margin).
    expect(await sealAuditDays(db(), D0 + DAY + 1800)).toBe(0);
    expect(await sealAuditDays(db(), D0 + 3 * DAY + 3600)).toBe(3);
    expect(await sealAuditDays(db(), D0 + 3 * DAY + 3600)).toBe(0);

    const check = await checkAuditSeals(db());
    expect(check.broken).toBeNull();
    expect(check.sealedDays).toBe(3);
    expect(check.recomputed).toBe(3);
    expect(check.latest).toMatchObject({ events: 1 });
    const { results } = await db()
      .prepare('SELECT day, events, prev_hash, hash FROM audit_seals ORDER BY day')
      .all<{ day: string; events: number; prev_hash: string; hash: string }>();
    expect(results.map((r) => r.events)).toEqual([2, 0, 1]);
    expect(results[1]?.prev_hash).toBe(results[0]?.hash);
    expect(results[2]?.prev_hash).toBe(results[1]?.hash);

    // A copy of each in R2, written once; the check compares them.
    expect(await anchorSeals(db(), env.SEALS)).toBe(3);
    expect(await anchorSeals(db(), env.SEALS)).toBe(0);
    expect((await checkAuditSeals(db(), 60, env.SEALS)).broken).toBeNull();
    const day1 = new Date((D0 + DAY) * 1000).toISOString().slice(0, 10);
    const copy = JSON.parse(
      (await (await env.SEALS.get(`seals/${day1}.json`))?.text()) ?? '{}',
    ) as {
      hash: string;
    };
    expect(copy.hash).toBe(results[1]?.hash);
    // A copy that differs from its seal, or one with no seal, is a mismatch.
    await env.SEALS.put(`seals/${day1}.json`, JSON.stringify({ ...copy, hash: 'f'.repeat(64) }));
    expect((await checkAuditSeals(db(), 60, env.SEALS)).broken).toEqual({
      day: day1,
      reason: 'anchor',
    });
    await env.SEALS.put(`seals/${day1}.json`, JSON.stringify(copy));
    await env.SEALS.put('seals/1999-01-01.json', '{}');
    expect((await checkAuditSeals(db(), 60, env.SEALS)).broken).toEqual({
      day: '1999-01-01',
      reason: 'anchor',
    });
    await env.SEALS.delete('seals/1999-01-01.json');

    // Seals can't be changed in place.
    await expect(db().prepare("UPDATE audit_seals SET hash = 'x'").run()).rejects.toThrow();

    // An event written into a day already sealed (a write straight to the database).
    await log(D0 + 300, 'case.viewed');
    expect((await checkAuditSeals(db())).broken).toEqual({
      day: new Date(D0 * 1000).toISOString().slice(0, 10),
      reason: 'events',
    });
    // The page's quick check reads only the chain, which still links.
    expect((await checkAuditSeals(db(), 0)).broken).toBeNull();
  });
});
