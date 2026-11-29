/**
 * The record of destruction (KVKK destruction by-law, art. 7/3: every deletion, destruction and
 * anonymisation is recorded, and the records are kept at least three years). The records are the
 * audit log's destruction events (append-only, sealed daily) and the list of files removed from
 * storage (`erased_files`); this reads them back as one register for a period, for staff and for
 * an inspection. Nothing here deletes or changes anything.
 */
import { auditStatement } from './audit';
import { fail, ok, type Result } from './result';

/** Audit actions that record personal data destroyed, anonymised or removed. */
export const DESTRUCTION_ACTIONS = [
  'privacy.agent_erased',
  'privacy.archive_destroyed',
  'privacy.document_erased',
  'privacy.evidence_erased',
  'privacy.files_erased',
  'privacy.places_redacted',
  'retention.places_redacted',
  'retention.support_purged',
  'retention.invitation_requests_purged',
  'retention.deleted_accounts_purged',
  'retention.webhook_deliveries_purged',
  'retention.csv_uploads_purged',
  'retention.mail_failures_purged',
] as const;

/** What another app reports it destroyed on its own (its database, not the core's). */
export const REPORTED_DESTRUCTION = {
  webhook_deliveries: 'retention.webhook_deliveries_purged',
  csv_uploads: 'retention.csv_uploads_purged',
} as const;

export interface DestructionEvent {
  at: number;
  actor: string;
  action: (typeof DESTRUCTION_ACTIONS)[number];
  subject: string;
  /** Counts only (records, tickets, files): never the data. */
  detail: Record<string, unknown>;
}

export interface DestructionRegister {
  from: number;
  to: number;
  events: DestructionEvent[];
  /** Files removed from storage in the period, by why. */
  files: { bucket: string; reason: string; erased: number }[];
  /** Files queued for removal that storage hasn't confirmed yet. */
  files_pending: number;
  /** More events than shown: narrow the period. */
  truncated: boolean;
}

const LIMIT = 1000;

export async function destructionRegister(
  db: D1Database,
  from: number,
  to: number,
): Promise<Result<DestructionRegister>> {
  if (!Number.isFinite(from) || !Number.isFinite(to) || from >= to || to - from > 400 * 86_400) {
    return fail('invalid_period');
  }
  const marks = DESTRUCTION_ACTIONS.map(() => '?').join(', ');
  const [events, files, pending] = await db.batch([
    db
      .prepare(
        `SELECT at, actor, action, subject, detail FROM audit_events
         WHERE at >= ? AND at < ? AND action IN (${marks}) ORDER BY at, id LIMIT ?`,
      )
      .bind(Math.floor(from), Math.floor(to), ...DESTRUCTION_ACTIONS, LIMIT + 1),
    db
      .prepare(
        `SELECT bucket, reason, count(*) AS erased FROM erased_files
         WHERE erased_at >= ? AND erased_at < ? GROUP BY bucket, reason ORDER BY bucket, reason`,
      )
      .bind(Math.floor(from), Math.floor(to)),
    db.prepare('SELECT count(*) AS n FROM erased_files WHERE erased_at IS NULL'),
  ]);
  const rows = (events?.results ?? []) as (Omit<DestructionEvent, 'detail'> & {
    detail: string;
  })[];
  const parse = (text: string): Record<string, unknown> => {
    try {
      const value = JSON.parse(text) as unknown;
      return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };
  return ok({
    from: Math.floor(from),
    to: Math.floor(to),
    events: rows.slice(0, LIMIT).map((row) => ({ ...row, detail: parse(row.detail) })),
    files: (files?.results ?? []) as DestructionRegister['files'],
    files_pending: (pending?.results[0] as { n: number } | undefined)?.n ?? 0,
    truncated: rows.length > LIMIT,
  });
}

/** Another app's destruction of its own records, written to the core's register. */
export async function recordReportedDestruction(
  db: D1Database,
  source: 'kurumsal',
  kind: keyof typeof REPORTED_DESTRUCTION,
  records: number,
  at: number,
): Promise<Result<null>> {
  const action = REPORTED_DESTRUCTION[kind] as string | undefined;
  if (!action) return fail('invalid_kind');
  if (!Number.isInteger(records) || records <= 0 || records > 1_000_000)
    return fail('invalid_count');
  await auditStatement(db, at, `system:${source}`, action, source, { records }).run();
  return ok(null);
}
