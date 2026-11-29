import { describe, expect, it } from 'vitest';
import { auditStatement } from '../src/audit';
import { purgeDeletedAccounts } from '../src/deleted-accounts';
import { destructionRegister, recordReportedDestruction } from '../src/destruction';
import { db, T0, unwrap } from './helpers';

const DAY = 86_400;
// Far from the other files' times, so the register reads only these.
const AT = T0 + 900 * DAY;

describe('the register of destruction', () => {
  it('reads destruction events and removed files back for a period, counts only', async () => {
    await auditStatement(db(), AT + 10, 'system', 'retention.support_purged', 'support_tickets', {
      tickets: 4,
    }).run();
    await auditStatement(db(), AT + 20, 'staff:staff-1', 'case.viewed', 'case:c-1').run();
    await db()
      .prepare(
        `INSERT INTO erased_files (file_ref, bucket, record_id, reason, requested_by, requested_at, erased_at)
         VALUES ('f-1', 'evidence', 'e-1', 'retention', 'system', ?, ?),
                ('f-2', 'evidence', 'e-2', 'retention', 'system', ?, ?),
                ('f-3', 'documents', 'd-1', 'erasure', 'staff:staff-1', ?, NULL)`,
      )
      .bind(AT, AT + 30, AT, AT + 40, AT)
      .run();
    unwrap(await recordReportedDestruction(db(), 'kurumsal', 'webhook_deliveries', 12, AT + 50));
    expect(
      await recordReportedDestruction(db(), 'kurumsal', 'webhook_deliveries', 0, AT),
    ).toMatchObject({
      error: 'invalid_count',
    });

    const register = unwrap(await destructionRegister(db(), AT, AT + DAY));
    expect(register.events.map((e) => [e.action, e.detail])).toEqual([
      ['retention.support_purged', { tickets: 4 }],
      ['retention.webhook_deliveries_purged', { records: 12 }],
    ]);
    expect(register.events[1]?.actor).toBe('system:kurumsal');
    expect(register.files).toEqual([{ bucket: 'evidence', reason: 'retention', erased: 2 }]);
    expect(register.files_pending).toBeGreaterThanOrEqual(1);
    expect(register.truncated).toBe(false);
    expect(await destructionRegister(db(), AT, AT + 500 * DAY)).toMatchObject({
      error: 'invalid_period',
    });
  });

  it('records the accounts list it empties', async () => {
    await db()
      .prepare('INSERT INTO deleted_accounts (user_hash, deleted_at) VALUES (?, ?)')
      .bind('x'.repeat(64), AT + 2 * DAY)
      .run();
    expect(await purgeDeletedAccounts(db(), AT + 70 * DAY)).toBeGreaterThanOrEqual(1);
    const register = unwrap(await destructionRegister(db(), AT + 69 * DAY, AT + 71 * DAY));
    expect(register.events.map((e) => e.action)).toContain('retention.deleted_accounts_purged');
  });
});
