import { describe, expect, it } from 'vitest';
import {
  boardDeadline,
  createBreach,
  getBreach,
  listBreaches,
  updateBreach,
  watchBreaches,
} from '../src/breaches';
import { db, T0, unwrap } from './helpers';

const HOUR = 3600;

describe('the breach register', () => {
  it('records a breach, holds the 72 hours, and closes only once the Board was told', async () => {
    expect(await createBreach(db(), 'staff-1', { title: 'x' }, T0)).toMatchObject({
      error: 'missing_fields',
    });
    const { id } = unwrap(
      await createBreach(
        db(),
        'staff-1',
        {
          title: 'Lost laptop',
          what: 'A support laptop with a CSV export was stolen.',
          learned_at: T0 - 2 * HOUR,
        },
        T0,
      ),
    );
    expect(boardDeadline(T0 - 2 * HOUR)).toBe(T0 + 70 * HOUR);
    expect((await listBreaches(db()))[0]?.id).toBe(id);

    // Less than a day before the deadline with no notification: an alert, once an hour.
    const at = T0 + 50 * HOUR - (T0 % HOUR);
    expect(await watchBreaches(db(), at)).toBe(1);
    const alert = await db()
      .prepare("SELECT detail FROM ops_events WHERE event = 'privacy.breach_deadline'")
      .first<{ detail: string }>();
    expect(alert?.detail).toMatch(/h left$/);

    expect(await updateBreach(db(), 'staff-1', id, { close: true }, T0 + HOUR)).toMatchObject({
      error: 'board_not_notified',
    });
    // Told after 72 hours: the reason for the delay is required.
    const lateAt = T0 + 80 * HOUR;
    expect(
      await updateBreach(db(), 'staff-1', id, { board_notified_at: lateAt }, lateAt),
    ).toMatchObject({ error: 'delay_reason_required' });
    unwrap(
      await updateBreach(
        db(),
        'staff-1',
        id,
        {
          board_notified_at: lateAt,
          delay_reason: 'The extent was unknown until the export was traced.',
          subjects_notified_at: lateAt,
          subjects_method: 'Email to each agent concerned',
          measures: 'Disk encryption made mandatory; sessions revoked.',
        },
        lateAt,
      ),
    );
    expect(await watchBreaches(db(), lateAt + 10 * HOUR - (lateAt % HOUR))).toBe(0);
    const closed = unwrap(await updateBreach(db(), 'staff-1', id, { close: true }, lateAt + HOUR));
    expect(closed.closed_at).toBe(lateAt + HOUR);
    expect(
      await updateBreach(db(), 'staff-1', id, { title: 'y' }, lateAt + 2 * HOUR),
    ).toMatchObject({
      error: 'closed',
    });
    expect(unwrap(await getBreach(db(), id)).measures).toContain('Disk encryption');
    const audit = await db()
      .prepare('SELECT action FROM audit_events WHERE subject = ? ORDER BY at')
      .bind(`breach:${id}`)
      .all<{ action: string }>();
    expect(audit.results.map((r) => r.action)).toEqual([
      'privacy.breach_recorded',
      'privacy.breach_updated',
      'privacy.breach_closed',
    ]);
  });
});
