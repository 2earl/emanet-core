import { newId } from './result';

/** One row of the append-only audit log, as a statement to batch with the change it records. */
export function auditStatement(
  db: D1Database,
  at: number,
  actor: string,
  action: string,
  subject: string,
  detail: Record<string, unknown> = {},
): D1PreparedStatement {
  return db
    .prepare(
      'INSERT INTO audit_events (id, at, actor, action, subject, detail) VALUES (?, ?, ?, ?, ?, ?)',
    )
    .bind(newId(), at, actor, action, subject, JSON.stringify(detail));
}

/**
 * An audit row written only if `condition` (an SQL expression over `binds`) holds when the batch
 * runs: for a change guarded by its own WHERE, so a refused change leaves no record of happening.
 */
export function auditStatementIf(
  db: D1Database,
  at: number,
  actor: string,
  action: string,
  subject: string,
  detail: Record<string, unknown>,
  condition: string,
  ...binds: unknown[]
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO audit_events (id, at, actor, action, subject, detail)
       SELECT ?, ?, ?, ?, ?, ? WHERE ${condition}`,
    )
    .bind(newId(), at, actor, action, subject, JSON.stringify(detail), ...binds);
}

/**
 * An audit row written only if the statement just before it in the batch changed a row. Batch it
 * immediately after a change guarded by its own WHERE (or an `ON CONFLICT DO NOTHING` insert):
 * a refused, lost or repeated change then leaves no record of happening. `changes()` counts the
 * most recent INSERT, UPDATE or DELETE on the batch's connection, so nothing may come between.
 */
export function auditIfChanged(
  db: D1Database,
  at: number,
  actor: string,
  action: string,
  subject: string,
  detail: Record<string, unknown> = {},
): D1PreparedStatement {
  return auditStatementIf(db, at, actor, action, subject, detail, 'changes() > 0');
}

/** An event for a partner's webhooks and polling, batched with the change it reports. */
export function outboxStatement(
  db: D1Database,
  at: number,
  partnerId: string,
  type: string,
  payload: Record<string, unknown>,
): D1PreparedStatement {
  return db
    .prepare(
      'INSERT INTO outbox (id, partner_id, type, payload, created_at) VALUES (?, ?, ?, ?, ?)',
    )
    .bind(newId(), partnerId, type, JSON.stringify(payload), at);
}
