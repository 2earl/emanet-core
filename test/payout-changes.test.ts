import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { exportUser } from '../src/account-events';
import { agentProfile } from '../src/agents';
import { eraseAgent } from '../src/erasure';
import type { ControlApi, FieldApi } from '../src/index';
import {
  decidePayoutChange,
  latestPayoutChange,
  requestPayoutChange,
  waitingPayoutChanges,
  withdrawPayoutChange,
} from '../src/payout-changes';
import { activeAgent, activePartner, caseInput, db, T0, unwrap } from './helpers';
import { upsertCase } from '../src/cases';

const OLD = 'TR330006100519786457841326';
const NEW = 'TR320010009999901234567890';
const same = { iban: OLD, taxProfile: 'individual' as const, taxRegime: 'non_taxpayer' as const };

const auditOf = async (agent: string, action: string) =>
  (
    await db()
      .prepare('SELECT count(*) AS n FROM audit_events WHERE subject = ? AND action = ?')
      .bind(`agent:${agent}`, action)
      .first<{ n: number }>()
  )?.n;

describe('changes of IBAN and way of being paid', () => {
  it('change nothing until staff approve, then verify the IBAN at once', async () => {
    const agent = await activeAgent();
    const change = unwrap(await requestPayoutChange(db(), agent, { ...same, iban: NEW }, T0 + 1));
    expect(change).toMatchObject({ iban: NEW, tax_class: null, status: 'pending' });
    expect(unwrap(await agentProfile(db(), agent))).toMatchObject({
      iban: OLD,
      iban_verified: true,
    });
    expect(await waitingPayoutChanges(db(), agent)).toMatchObject([
      { id: change.id, current_iban: OLD, current_tax_class: 'non_taxpayer', payouts_in_flight: 0 },
    ]);
    unwrap(await decidePayoutChange(db(), 'staff-1', change.id, { approve: true }, T0 + 2));
    expect(unwrap(await agentProfile(db(), agent))).toMatchObject({
      iban: NEW,
      iban_verified: true,
      tax_class: 'non_taxpayer',
    });
    expect(await waitingPayoutChanges(db(), agent)).toEqual([]);
    expect(await auditOf(agent, 'agent.payout_change_approved')).toBe(1);
    // Decided once.
    expect(
      await decidePayoutChange(db(), 'staff-2', change.id, { approve: true }, T0 + 3),
    ).toMatchObject({ error: 'payout_change_not_pending' });
  });

  it('take another tax class with its number, and leave the IBAN alone', async () => {
    const agent = await activeAgent();
    const company = { iban: OLD, taxProfile: 'company' as const, taxRegime: null };
    expect(await requestPayoutChange(db(), agent, company, T0)).toMatchObject({
      error: 'invalid_vkn',
    });
    const change = unwrap(
      await requestPayoutChange(db(), agent, { ...company, vkn: '1234567890' }, T0),
    );
    expect(change).toMatchObject({ iban: null, tax_class: 'company', vkn: '1234567890' });
    unwrap(await decidePayoutChange(db(), 'staff-1', change.id, { approve: true }, T0 + 1));
    expect(unwrap(await agentProfile(db(), agent))).toMatchObject({
      iban: OLD,
      iban_verified: true,
      tax_class: 'company',
      vkn: '1234567890',
    });
    // And back: the number goes with the class.
    const back = unwrap(await requestPayoutChange(db(), agent, same, T0 + 2));
    unwrap(await decidePayoutChange(db(), 'staff-1', back.id, { approve: true }, T0 + 3));
    expect(unwrap(await agentProfile(db(), agent))).toMatchObject({
      tax_class: 'non_taxpayer',
      vkn: null,
    });
  });

  it('are refused with a reason the agent reads', async () => {
    const agent = await activeAgent();
    const change = unwrap(await requestPayoutChange(db(), agent, { ...same, iban: NEW }, T0));
    expect(
      await decidePayoutChange(db(), 'staff-1', change.id, { approve: false, note: ' ' }, T0),
    ).toMatchObject({ error: 'invalid_reason' });
    unwrap(
      await decidePayoutChange(
        db(),
        'staff-1',
        change.id,
        { approve: false, note: 'IBAN başkasının adına.' },
        T0 + 1,
      ),
    );
    expect(await latestPayoutChange(db(), agent)).toMatchObject({
      status: 'rejected',
      note: 'IBAN başkasının adına.',
    });
    expect(unwrap(await agentProfile(db(), agent)).iban).toBe(OLD);
  });

  it('refuse an unchanged form, a bad IBAN, and agents who aren’t active', async () => {
    const agent = await activeAgent();
    expect(await requestPayoutChange(db(), agent, same, T0)).toMatchObject({
      error: 'nothing_changed',
    });
    expect(await requestPayoutChange(db(), agent, { ...same, iban: 'TR1' }, T0)).toMatchObject({
      error: 'invalid_iban',
    });
    const change = unwrap(await requestPayoutChange(db(), agent, { ...same, iban: NEW }, T0));
    await db()
      .prepare(`UPDATE agents SET status = 'suspended' WHERE user_id = ?`)
      .bind(agent)
      .run();
    expect(await requestPayoutChange(db(), agent, { ...same, iban: NEW }, T0)).toMatchObject({
      error: 'agent_not_active',
    });
    expect(
      await decidePayoutChange(db(), 'staff-1', change.id, { approve: true }, T0),
    ).toMatchObject({ error: 'agent_not_active' });
  });

  it('wait one at a time: a newer one replaces it, and the agent can take it back', async () => {
    const agent = await activeAgent();
    const first = unwrap(await requestPayoutChange(db(), agent, { ...same, iban: NEW }, T0));
    const second = unwrap(
      await requestPayoutChange(db(), agent, { ...same, taxRegime: 'esnaf_exempt' }, T0 + 1),
    );
    expect(await waitingPayoutChanges(db(), agent)).toMatchObject([{ id: second.id, iban: null }]);
    // Staff looking at the older one can't approve it any more.
    expect(
      await decidePayoutChange(db(), 'staff-1', first.id, { approve: true }, T0 + 2),
    ).toMatchObject({ error: 'payout_change_not_pending' });
    unwrap(await withdrawPayoutChange(db(), agent, T0 + 3));
    expect(await withdrawPayoutChange(db(), agent, T0 + 4)).toMatchObject({
      error: 'payout_change_not_pending',
    });
    expect((await latestPayoutChange(db(), agent))?.status).toBe('withdrawn');
  });

  it('a profile from before tax regimes is not a change by itself', async () => {
    const agent = await activeAgent();
    await db()
      .prepare(`UPDATE agents SET tax_profile = 'individual', tax_regime = NULL WHERE user_id = ?`)
      .bind(agent)
      .run();
    expect(await requestPayoutChange(db(), agent, same, T0)).toMatchObject({
      error: 'nothing_changed',
    });
  });

  it('a new IBAN waits for payouts already ordered to the old one', async () => {
    const agent = await activeAgent();
    const partner = await activePartner();
    const created = unwrap(await upsertCase(db(), partner, caseInput(), 'user', T0));
    await db()
      .prepare(
        `INSERT INTO payouts (id, agent_id, case_id, vehicle_id, gross_kurus, withholding_kurus, net_kurus, status, iban, created_at, updated_at)
         SELECT ?, ?, id, vehicle_id, 1000, 0, 1000, 'approved', ?, ?, ? FROM cases WHERE id = ?`,
      )
      .bind(crypto.randomUUID(), agent, OLD, T0, T0, created.id)
      .run();
    const change = unwrap(await requestPayoutChange(db(), agent, { ...same, iban: NEW }, T0));
    expect((await waitingPayoutChanges(db(), agent))[0]?.payouts_in_flight).toBe(1);
    expect(
      await decidePayoutChange(db(), 'staff-1', change.id, { approve: true }, T0),
    ).toMatchObject({ error: 'payouts_in_flight' });
    await db().prepare(`UPDATE payouts SET status = 'sent' WHERE agent_id = ?`).bind(agent).run();
    unwrap(await decidePayoutChange(db(), 'staff-1', change.id, { approve: true }, T0));
  });

  it('are in the agent’s export, and go when the agent is erased', async () => {
    const agent = await activeAgent();
    unwrap(await requestPayoutChange(db(), agent, { ...same, iban: NEW }, T0));
    expect(await exportUser(db(), agent)).toMatchObject({ payout_changes: [{ iban: NEW }] });
    unwrap(await eraseAgent(db(), 'staff:staff-1', agent, { reason: 'asked for it' }, T0));
    expect(await latestPayoutChange(db(), agent)).toBeNull();
  });

  it('work over the entrypoints', async () => {
    const field = exports.FieldApi as unknown as FieldApi;
    const control = exports.ControlApi as unknown as ControlApi;
    const agent = await activeAgent();
    expect(await field.payoutChange(agent)).toMatchObject({ ok: true, value: null });
    const change = unwrap(await field.requestPayoutChange(agent, { ...same, iban: NEW }));
    expect(unwrap(await control.payoutChanges(agent))).toHaveLength(1);
    unwrap(await control.decidePayoutChange('staff-1', change.id, { approve: true }));
    expect(unwrap(await field.profile(agent)).iban).toBe(NEW);
    unwrap(await field.requestPayoutChange(agent, same));
    unwrap(await field.withdrawPayoutChange(agent));
    expect(unwrap(await control.payoutChanges(agent))).toEqual([]);
  });
});
