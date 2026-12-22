/**
 * Where an active agent's money goes, and how it is taxed (docs/DESIGN.md §22). Both were checked
 * before the agent was activated, so the agent asks for a change in Emanet Saha and staff approve
 * or refuse it in Emanet Merkez. Until then nothing on the agent changes: payments go on to the
 * IBAN that was checked. Before activation the application itself is what staff check, and the
 * agent changes it freely (src/agents.ts).
 */
import { agentProfile, normalizeIban } from './agents';
import { auditIfChanged, auditStatementIf } from './audit';
import { fail, newId, ok, type Result } from './result';
import {
  REGIMES,
  regimeFor,
  TAX_PROFILES,
  taxClassOf,
  type TaxClass,
  type TaxProfile,
  type TaxRegime,
} from './tax';

export interface PayoutChangeInput {
  iban: string;
  taxProfile: TaxProfile;
  taxRegime?: TaxRegime | null;
  vkn?: string | null;
}

export interface PayoutChange {
  id: string;
  agent_id: string;
  /** The new IBAN; null when it stays as it is. */
  iban: string | null;
  /** The new way of being paid; null when it stays as it is. */
  tax_class: TaxClass | null;
  vkn: string | null;
  status: 'pending' | 'approved' | 'rejected' | 'withdrawn';
  note: string | null;
  created_at: number;
  decided_at: number | null;
}

/** A change waiting for staff, beside what the agent has now. */
export interface WaitingPayoutChange extends PayoutChange {
  legal_name: string | null;
  current_iban: string | null;
  current_tax_class: TaxClass;
  current_vkn: string | null;
  /** Payouts ordered to the present IBAN and not sent yet: a new IBAN waits for them. */
  payouts_in_flight: number;
}

interface Row extends Omit<PayoutChange, 'tax_class'> {
  tax_profile: TaxProfile | null;
  tax_regime: TaxRegime | null;
}

const COLUMNS =
  'c.id, c.agent_id, c.iban, c.tax_profile, c.tax_regime, c.vkn, c.status, c.note, c.created_at, c.decided_at';

/** Ordered to a fixed IBAN and not sent: changing the agent's IBAN now would strand them. */
const IN_FLIGHT = `SELECT count(*) FROM payouts p
  WHERE p.agent_id = c.agent_id AND p.iban IS NOT NULL AND p.status IN ('ready', 'approved')`;

const view = (row: Row): PayoutChange => ({
  id: row.id,
  agent_id: row.agent_id,
  iban: row.iban,
  tax_class: row.tax_profile === null ? null : taxClassOf(row.tax_profile, row.tax_regime),
  vkn: row.vkn,
  status: row.status,
  note: row.note,
  created_at: row.created_at,
  decided_at: row.decided_at,
});

/** The agent's latest change, whatever became of it; null when they never asked for one. */
export async function latestPayoutChange(
  db: D1Database,
  agentId: string,
): Promise<PayoutChange | null> {
  const row = await db
    .prepare(
      `SELECT ${COLUMNS} FROM agent_payout_changes c WHERE c.agent_id = ?
       ORDER BY c.status = 'pending' DESC, c.created_at DESC, c.rowid DESC LIMIT 1`,
    )
    .bind(agentId)
    .first<Row>();
  return row ? view(row) : null;
}

/** An active agent asks for another IBAN or way of being paid. Replaces a change still waiting. */
export async function requestPayoutChange(
  db: D1Database,
  agentId: string,
  input: PayoutChangeInput,
  at: number,
): Promise<Result<PayoutChange>> {
  const current = await agentProfile(db, agentId);
  if (!current.ok) return current;
  const profile = current.value;
  if (profile.erased || profile.status !== 'active') return fail('agent_not_active');
  const iban = normalizeIban(input.iban);
  if (!iban) return fail('invalid_iban');
  if (!TAX_PROFILES.includes(input.taxProfile)) return fail('invalid_tax_profile');
  if (input.taxRegime && !REGIMES[input.taxProfile].includes(input.taxRegime)) {
    return fail('invalid_tax_regime');
  }
  const regime = regimeFor(input.taxProfile, input.taxRegime ?? null);
  const vkn =
    input.taxProfile === 'individual' ? null : input.vkn?.trim() ? input.vkn.trim() : null;
  if (input.taxProfile !== 'individual' && (!vkn || !/^\d{10,11}$/.test(vkn))) {
    return fail('invalid_vkn');
  }
  const ibanChanged = iban !== profile.iban;
  const taxChanged =
    input.taxProfile !== profile.tax_profile ||
    regime !== regimeFor(profile.tax_profile, profile.tax_regime) ||
    vkn !== profile.vkn;
  if (!ibanChanged && !taxChanged) return fail('nothing_changed');
  const id = newId();
  try {
    await db.batch([
      db
        .prepare(
          `UPDATE agent_payout_changes SET status = 'withdrawn', decided_at = ?, decided_by = ?
           WHERE agent_id = ? AND status = 'pending'`,
        )
        .bind(at, `agent:${agentId}`, agentId),
      db
        .prepare(
          `INSERT INTO agent_payout_changes (id, agent_id, iban, tax_profile, tax_regime, vkn, created_at)
           SELECT ?, user_id, ?, ?, ?, ?, ? FROM agents
           WHERE user_id = ? AND status = 'active' AND erased_at IS NULL`,
        )
        .bind(
          id,
          ibanChanged ? iban : null,
          taxChanged ? input.taxProfile : null,
          taxChanged ? regime : null,
          taxChanged ? vkn : null,
          at,
          agentId,
        ),
      auditIfChanged(
        db,
        at,
        `agent:${agentId}`,
        'agent.payout_change_requested',
        `agent:${agentId}`,
        { change: id, iban: ibanChanged, tax: taxChanged },
      ),
    ]);
  } catch (error) {
    // The same form sent twice in one moment.
    if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) {
      return fail('conflict_retry');
    }
    throw error;
  }
  const saved = await latestPayoutChange(db, agentId);
  return saved?.id === id ? ok(saved) : fail('conflict_retry');
}

/** The agent takes the waiting change back. */
export async function withdrawPayoutChange(
  db: D1Database,
  agentId: string,
  at: number,
): Promise<Result<null>> {
  const results = await db.batch([
    db
      .prepare(
        `UPDATE agent_payout_changes SET status = 'withdrawn', decided_at = ?, decided_by = ?
         WHERE agent_id = ? AND status = 'pending'`,
      )
      .bind(at, `agent:${agentId}`, agentId),
    auditIfChanged(db, at, `agent:${agentId}`, 'agent.payout_change_withdrawn', `agent:${agentId}`),
  ]);
  return results[0]?.meta.changes === 1 ? ok(null) : fail('payout_change_not_pending');
}

/** Changes waiting for staff, oldest first; with an agent, only theirs. */
export async function waitingPayoutChanges(
  db: D1Database,
  agentId: string | null = null,
): Promise<WaitingPayoutChange[]> {
  const { results } = await db
    .prepare(
      `SELECT ${COLUMNS}, a.legal_name, a.iban AS current_iban, a.tax_profile AS current_profile,
         a.tax_regime AS current_regime, a.vkn AS current_vkn, (${IN_FLIGHT}) AS payouts_in_flight
       FROM agent_payout_changes c JOIN agents a ON a.user_id = c.agent_id
       WHERE c.status = 'pending' AND (? IS NULL OR c.agent_id = ?)
       ORDER BY c.created_at LIMIT 200`,
    )
    .bind(agentId, agentId)
    .all<
      Row & {
        legal_name: string | null;
        current_iban: string | null;
        current_profile: TaxProfile;
        current_regime: TaxRegime | null;
        current_vkn: string | null;
        payouts_in_flight: number;
      }
    >();
  return results.map((row) => ({
    ...view(row),
    legal_name: row.legal_name,
    current_iban: row.current_iban,
    current_tax_class: taxClassOf(row.current_profile, row.current_regime),
    current_vkn: row.current_vkn,
    payouts_in_flight: row.payouts_in_flight,
  }));
}

/**
 * Staff approve a change, or refuse it with a reason the agent reads. Approving a new IBAN says
 * staff checked it is in the agent's own name, so it is verified at once. Payouts already booked
 * keep the tax treatment they were booked with.
 */
export async function decidePayoutChange(
  db: D1Database,
  staffId: string,
  changeId: string,
  input: { approve: boolean; note?: string | null },
  at: number,
): Promise<Result<PayoutChange>> {
  const change = await db
    .prepare(
      `SELECT ${COLUMNS}, a.status AS agent_status, (${IN_FLIGHT}) AS in_flight
       FROM agent_payout_changes c JOIN agents a ON a.user_id = c.agent_id WHERE c.id = ?`,
    )
    .bind(changeId)
    .first<Row & { agent_status: string; in_flight: number }>();
  if (!change) return fail('not_found');
  if (change.status !== 'pending') return fail('payout_change_not_pending');
  const note =
    typeof input.note === 'string' ? input.note.trim().replace(/\s+/g, ' ').slice(0, 300) : '';
  if (!input.approve && note.length < 5) return fail('invalid_reason');
  if (input.approve) {
    if (change.agent_status !== 'active') return fail('agent_not_active');
    if (change.iban !== null && change.in_flight > 0) return fail('payouts_in_flight');
  }
  const status = input.approve ? 'approved' : 'rejected';
  const by = `staff:${staffId}`;
  const decided = `EXISTS (SELECT 1 FROM agent_payout_changes
    WHERE id = ? AND status = ? AND decided_by = ? AND decided_at = ?)`;
  const results = await db.batch([
    db
      .prepare(
        `UPDATE agent_payout_changes AS c SET status = ?1, note = ?2, decided_at = ?3, decided_by = ?4
         WHERE c.id = ?5 AND c.status = 'pending' AND (?1 = 'rejected' OR (
           EXISTS (SELECT 1 FROM agents a WHERE a.user_id = c.agent_id AND a.status = 'active')
           AND (c.iban IS NULL OR (${IN_FLIGHT}) = 0)))`,
      )
      .bind(status, input.approve ? null : note, at, by, changeId),
    ...(input.approve
      ? [
          db
            .prepare(
              `UPDATE agents SET iban = coalesce(?, iban),
                 iban_verified_at = CASE WHEN ? THEN ? ELSE iban_verified_at END,
                 tax_profile = CASE WHEN ? THEN ? ELSE tax_profile END,
                 tax_regime = CASE WHEN ? THEN ? ELSE tax_regime END,
                 vkn = CASE WHEN ? THEN ? ELSE vkn END, updated_at = ?
               WHERE user_id = ? AND ${decided}`,
            )
            .bind(
              change.iban,
              change.iban === null ? 0 : 1,
              at,
              change.tax_profile === null ? 0 : 1,
              change.tax_profile,
              change.tax_profile === null ? 0 : 1,
              change.tax_regime,
              change.tax_profile === null ? 0 : 1,
              change.vkn,
              at,
              change.agent_id,
              changeId,
              status,
              by,
              at,
            ),
        ]
      : []),
    auditStatementIf(
      db,
      at,
      by,
      `agent.payout_change_${status}`,
      `agent:${change.agent_id}`,
      { change: changeId, iban: change.iban !== null, tax: change.tax_profile !== null },
      decided,
      changeId,
      status,
      by,
      at,
    ),
  ]);
  if (results[0]?.meta.changes !== 1) return fail('conflict_retry');
  return ok({
    ...view(change),
    status,
    note: input.approve ? null : note,
    decided_at: at,
  });
}
