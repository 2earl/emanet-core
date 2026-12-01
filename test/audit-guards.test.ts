import { describe, expect, it } from 'vitest';
import { auditIfChanged } from '../src/audit';
import { setPartnerStatus, upsertCase } from '../src/cases';
import { claimVehicle, registerAgent, returnApplication, setAgentStatus } from '../src/claims';
import { activeAgent, activePartner, caseInput, db, payoutRule, T0, unwrap } from './helpers';

/** How many audit rows record `action` on `subject`. */
async function audits(action: string, subject: string): Promise<number> {
  const row = await db()
    .prepare('SELECT count(*) AS n FROM audit_events WHERE action = ? AND subject = ?')
    .bind(action, subject)
    .first<{ n: number }>();
  return row?.n ?? 0;
}

/** The database, with `before` run just ahead of the next batch: another request landing first. */
function racing(before: () => Promise<unknown>): D1Database {
  const real = db();
  let pending = true;
  return new Proxy(real, {
    get(target, prop) {
      if (prop === 'batch') {
        return async (statements: D1PreparedStatement[]) => {
          if (pending) {
            pending = false;
            await before();
          }
          return target.batch(statements);
        };
      }
      const value: unknown = Reflect.get(target, prop, target);
      return typeof value === 'function'
        ? (...args: unknown[]): unknown => Reflect.apply(value, target, args)
        : value;
    },
  });
}

describe('audit rows only for changes that happened', () => {
  it('auditIfChanged follows the statement just before it', async () => {
    const subject = `test:${crypto.randomUUID()}`;
    await db().batch([
      db().prepare('UPDATE agents SET updated_at = updated_at WHERE user_id = ?').bind('nobody'),
      auditIfChanged(db(), T0, 'system', 'test.none', subject),
    ]);
    expect(await audits('test.none', subject)).toBe(0);
    const agent = await activeAgent();
    await db().batch([
      db().prepare('UPDATE agents SET updated_at = updated_at WHERE user_id = ?').bind(agent),
      auditIfChanged(db(), T0, 'system', 'test.one', subject),
    ]);
    expect(await audits('test.one', subject)).toBe(1);
  });

  it('registers an agent once in the audit log, however often they ask', async () => {
    const id = crypto.randomUUID();
    unwrap(await registerAgent(db(), id, T0));
    unwrap(await registerAgent(db(), id, T0 + 1));
    unwrap(await registerAgent(db(), id, T0 + 2));
    expect(await audits('agent.applied', `agent:${id}`)).toBe(1);
  });

  it('records no return for an application that was not waiting', async () => {
    const agent = await activeAgent();
    expect(await returnApplication(db(), agent, 'staff-1', 'fix the IBAN', T0)).toMatchObject({
      ok: false,
      error: 'agent_not_ready',
    });
    expect(await audits('agent.returned', `agent:${agent}`)).toBe(0);
  });

  it('records no status change for a partner that does not exist', async () => {
    const id = crypto.randomUUID();
    expect(await setPartnerStatus(db(), id, 'suspended', 'staff-1', T0)).toMatchObject({
      ok: false,
      error: 'not_found',
    });
    expect(await audits('partner.suspended', `partner:${id}`)).toBe(0);
  });

  it('a suspension that lost a race neither ends claims nor claims to have happened', async () => {
    await payoutRule(4000);
    const partner = await activePartner({ default_kurus: 2_000_000, rules: [] });
    const view = unwrap(
      await upsertCase(
        db(),
        partner,
        caseInput({
          places: [
            { kind: 'owner_home', address: 'Gizli Sk. 7', district: 'Üsküdar', city: 'İstanbul' },
          ],
        }),
        'u',
        T0,
      ),
    );
    const vehicle = await db()
      .prepare('SELECT vehicle_id FROM cases WHERE id = ?')
      .bind(view.id)
      .first<{ vehicle_id: string }>();
    const agent = await activeAgent();
    const claim = unwrap(await claimVehicle(db(), agent, vehicle?.vehicle_id ?? '', T0));

    // Between reading the agent and writing, another staff member moves them on.
    const raced = racing(() =>
      db()
        .prepare(`UPDATE agents SET status = 'kyc_pending', updated_at = ? WHERE user_id = ?`)
        .bind(T0 + 5, agent)
        .run(),
    );
    expect(
      await setAgentStatus(raced, agent, 'suspended', 'staff-2', 'late', T0 + 10),
    ).toMatchObject({ ok: false, error: 'conflict_retry' });
    const open = await db()
      .prepare('SELECT closed_at FROM claims WHERE id = ?')
      .bind(claim.id)
      .first<{ closed_at: number | null }>();
    expect(open?.closed_at).toBeNull();
    expect(await audits('agent.suspended', `agent:${agent}`)).toBe(0);

    // The same suspension, without the race, does both.
    await db().prepare(`UPDATE agents SET status = 'active' WHERE user_id = ?`).bind(agent).run();
    unwrap(await setAgentStatus(db(), agent, 'suspended', 'staff-2', 'now', T0 + 20));
    const closed = await db()
      .prepare('SELECT close_reason FROM claims WHERE id = ?')
      .bind(claim.id)
      .first<{ close_reason: string | null }>();
    expect(closed?.close_reason).toBe('revoked');
    expect(await audits('agent.suspended', `agent:${agent}`)).toBe(1);
  });
});
