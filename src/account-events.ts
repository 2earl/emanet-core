import { auditStatement } from './audit';
import { orphanReviewsStatement } from './claims';
import { accountHash } from './deleted-accounts';
import { eraseAgent } from './erasure';

/**
 * What login tells Emanet when an account or an organization is deleted, and what it asks for
 * "Download your data" (2earl/login GATEWAY_INTEGRATION §5). Every method is idempotent.
 *
 * Money records stay: Turkish law keeps books and their documents for years (VUK 253, TTK 82), so
 * payouts and journal lines remain, tied to an account ID that no longer leads to a person.
 * Everything else that identifies the person goes.
 */

/**
 * An agent's identity, bank account and claims go; their payouts and books stay. A sealed copy
 * of what went is archived (src/erasure.ts).
 */
export async function deleteUser(db: D1Database, userId: string, at: number): Promise<void> {
  await eraseAgent(db, 'system', userId, { reason: 'account deleted' }, at);
  await db.batch([
    // Requests to be invited name the person; they go with the account.
    db.prepare('DELETE FROM invitation_requests WHERE user_id = ?').bind(userId),
    // A company application the account was filling in stops: nobody can finish it in a
    // deleted account's name, through a session the apps still hold.
    db
      .prepare(
        `UPDATE onboardings SET status = 'cancelled', decision_reason = 'account deleted', updated_at = ?
         WHERE claimed_by = ? AND status IN ('invited', 'in_progress', 'signed')`,
      )
      .bind(at, userId),
    db
      .prepare('INSERT OR IGNORE INTO deleted_accounts (user_hash, deleted_at) VALUES (?, ?)')
      .bind(await accountHash(userId), at),
  ]);
}

/** What Emanet holds about a person: as an agent, their record, claims and payouts. */
export async function exportUser(db: D1Database, userId: string): Promise<Record<string, unknown>> {
  const agent = await db
    .prepare(
      `SELECT status, legal_name, city, phone, email, birth_year, iban, tax_profile, vkn, terms_version, terms_accepted_at,
         created_at FROM agents WHERE user_id = ?`,
    )
    .bind(userId)
    .first();
  const requests = await db
    .prepare(
      `SELECT company, kind, contact_name, contact_email, phone, job_title, volume, message, status,
         created_at, handled_at FROM invitation_requests WHERE user_id = ? ORDER BY created_at`,
    )
    .bind(userId)
    .all();
  if (!agent) return { service: 'Emanet', agent: null, invitation_requests: requests.results };
  const [claims, payouts, changes] = await Promise.all([
    db
      .prepare(
        'SELECT vehicle_id, state, claimed_at, closed_at, close_reason FROM claims WHERE agent_id = ? ORDER BY claimed_at',
      )
      .bind(userId)
      .all(),
    db
      .prepare(
        'SELECT gross_kurus, withholding_kurus, net_kurus, status, created_at FROM payouts WHERE agent_id = ? ORDER BY created_at',
      )
      .bind(userId)
      .all(),
    db
      .prepare(
        'SELECT iban, tax_profile, vkn, status, note, created_at, decided_at FROM agent_payout_changes WHERE agent_id = ? ORDER BY created_at',
      )
      .bind(userId)
      .all(),
  ]);
  return {
    service: 'Emanet',
    agent,
    claims: claims.results,
    payouts: payouts.results,
    payout_changes: changes.results,
    invitation_requests: requests.results,
  };
}

/**
 * A creditor's organization is gone: it is suspended and its open cases withdrawn, so agents stop
 * looking. Invoices, receipts and the journal stay (see above).
 */
export async function deleteOrganization(db: D1Database, orgId: string, at: number): Promise<void> {
  const partner = await db
    .prepare('SELECT id FROM partners WHERE org_id = ?')
    .bind(orgId)
    .first<{ id: string }>();
  if (!partner) return;
  await db.batch([
    db
      .prepare(`UPDATE partners SET status = 'suspended', updated_at = ? WHERE id = ?`)
      .bind(at, partner.id),
    db
      .prepare(
        `UPDATE cases SET status = 'withdrawn', closed_reason = 'organization deleted', updated_at = ?
         WHERE partner_id = ? AND status IN ('active', 'pending_identity')`,
      )
      .bind(at, partner.id),
    db
      .prepare(
        `DELETE FROM case_places WHERE case_id IN (
         SELECT id FROM cases WHERE partner_id = ? AND status = 'withdrawn')`,
      )
      .bind(partner.id),
    auditStatement(db, at, 'system', 'organization.deleted', `partner:${partner.id}`),
  ]);
  await db.batch([
    db
      .prepare(
        `UPDATE claims SET closed_at = ?, close_reason = 'revoked'
         WHERE closed_at IS NULL AND NOT EXISTS (
           SELECT 1 FROM cases c WHERE c.vehicle_id = claims.vehicle_id AND c.status = 'active')`,
      )
      .bind(at),
    orphanReviewsStatement(db, at),
  ]);
}
