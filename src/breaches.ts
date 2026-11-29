/**
 * The register of personal data breaches (KVKK m.12/5; Board decision 2019/10): the Board is told
 * without delay and at the latest 72 hours after 2earl learned of a breach, the people concerned
 * as soon as they are known, and every breach is recorded with its effects and the measures taken,
 * ready for the Board. Staff keep it in Merkez → Privacy → Breaches; every change is audited, and
 * the cron raises an alert while the Board's deadline is near and nobody has recorded telling it.
 */
import { auditStatement } from './audit';
import { recordOps } from './ops';
import { fail, newId, ok, type Result } from './result';

const HOUR = 3600;
export const BOARD_HOURS = 72;

export interface Breach {
  id: string;
  title: string;
  learned_at: number;
  occurred_from: number | null;
  occurred_to: number | null;
  what: string;
  data: string;
  effects: string;
  measures: string;
  board_notified_at: number | null;
  board_reference: string | null;
  delay_reason: string | null;
  subjects_notified_at: number | null;
  subjects_method: string | null;
  closed_at: number | null;
  created_by: string;
  created_at: number;
  updated_at: number;
}

export type BreachInput = Partial<
  Pick<
    Breach,
    | 'title'
    | 'learned_at'
    | 'occurred_from'
    | 'occurred_to'
    | 'what'
    | 'data'
    | 'effects'
    | 'measures'
    | 'board_notified_at'
    | 'board_reference'
    | 'delay_reason'
    | 'subjects_notified_at'
    | 'subjects_method'
  >
>;

const TEXT_LIMITS = {
  title: 200,
  what: 5000,
  data: 3000,
  effects: 3000,
  measures: 5000,
  board_reference: 100,
  delay_reason: 2000,
  subjects_method: 500,
} as const;
const TIMES = [
  'learned_at',
  'occurred_from',
  'occurred_to',
  'board_notified_at',
  'subjects_notified_at',
] as const;

/** The Board's deadline for a breach learned of at `learnedAt`. */
export const boardDeadline = (learnedAt: number) => learnedAt + BOARD_HOURS * HOUR;

function clean(input: BreachInput, at: number): Result<BreachInput> {
  const out: BreachInput = {};
  for (const [key, limit] of Object.entries(TEXT_LIMITS) as [keyof typeof TEXT_LIMITS, number][]) {
    const value = input[key];
    if (value === undefined) continue;
    if (value !== null && typeof value !== 'string') return fail('invalid_text');
    const text = value === null ? null : value.trim();
    if (text !== null && text.length > limit) return fail('text_too_long');
    // The three free-text fields stay strings when emptied; the others become null.
    const blank = key === 'data' || key === 'effects' || key === 'measures' ? '' : null;
    (out as Record<string, unknown>)[key] = text === '' ? blank : text;
  }
  for (const key of TIMES) {
    const value = input[key];
    if (value === undefined) continue;
    if (value !== null && (!Number.isFinite(value) || value < 1_500_000_000 || value > at + HOUR)) {
      return fail('invalid_time');
    }
    if (value === null && key === 'learned_at') return fail('invalid_time');
    (out as Record<string, unknown>)[key] = value === null ? null : Math.floor(value);
  }
  return ok(out);
}

/** A notification to the Board after 72 hours must say why (Board decision 2019/10). */
function late(b: Pick<Breach, 'learned_at' | 'board_notified_at' | 'delay_reason'>): boolean {
  return (
    b.board_notified_at !== null &&
    b.board_notified_at > boardDeadline(b.learned_at) &&
    !b.delay_reason
  );
}

export async function createBreach(
  db: D1Database,
  staffId: string,
  input: BreachInput,
  at: number,
): Promise<Result<{ id: string }>> {
  const cleaned = clean(input, at);
  if (!cleaned.ok) return cleaned;
  const b = cleaned.value;
  if (!b.title || !b.what) return fail('missing_fields');
  const learnedAt = b.learned_at ?? at;
  const id = newId();
  await db.batch([
    db
      .prepare(
        `INSERT INTO breaches (id, title, learned_at, occurred_from, occurred_to, what, data, effects,
           measures, created_by, created_at, updated_at)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        id,
        b.title,
        learnedAt,
        b.occurred_from ?? null,
        b.occurred_to ?? null,
        b.what,
        b.data ?? '',
        b.effects ?? '',
        b.measures ?? '',
        staffId,
        at,
        at,
      ),
    auditStatement(db, at, `staff:${staffId}`, 'privacy.breach_recorded', `breach:${id}`, {
      learned_at: learnedAt,
    }),
  ]);
  return ok({ id });
}

export async function updateBreach(
  db: D1Database,
  staffId: string,
  id: string,
  input: BreachInput & { close?: boolean },
  at: number,
): Promise<Result<Breach>> {
  const current = await db.prepare('SELECT * FROM breaches WHERE id = ?').bind(id).first<Breach>();
  if (!current) return fail('not_found');
  if (current.closed_at !== null) return fail('closed');
  const cleaned = clean(input, at);
  if (!cleaned.ok) return cleaned;
  const next: Breach = { ...current, ...cleaned.value, updated_at: at };
  if (!next.title || !next.what) return fail('missing_fields');
  if (late(next)) return fail('delay_reason_required');
  if (input.close) {
    if (next.board_notified_at === null && !next.delay_reason) return fail('board_not_notified');
    next.closed_at = at;
  }
  const changed = Object.keys(cleaned.value).filter(
    (key) => current[key as keyof Breach] !== next[key as keyof Breach],
  );
  await db.batch([
    db
      .prepare(
        `UPDATE breaches SET title = ?, learned_at = ?, occurred_from = ?, occurred_to = ?, what = ?,
           data = ?, effects = ?, measures = ?, board_notified_at = ?, board_reference = ?,
           delay_reason = ?, subjects_notified_at = ?, subjects_method = ?, closed_at = ?,
           updated_at = ?
         WHERE id = ?`,
      )
      .bind(
        next.title,
        next.learned_at,
        next.occurred_from,
        next.occurred_to,
        next.what,
        next.data,
        next.effects,
        next.measures,
        next.board_notified_at,
        next.board_reference,
        next.delay_reason,
        next.subjects_notified_at,
        next.subjects_method,
        next.closed_at,
        at,
        id,
      ),
    auditStatement(
      db,
      at,
      `staff:${staffId}`,
      input.close ? 'privacy.breach_closed' : 'privacy.breach_updated',
      `breach:${id}`,
      { fields: changed },
    ),
  ]);
  return ok(next);
}

export async function listBreaches(db: D1Database): Promise<Breach[]> {
  const { results } = await db
    .prepare('SELECT * FROM breaches ORDER BY closed_at IS NOT NULL, learned_at DESC LIMIT 200')
    .all<Breach>();
  return results;
}

export async function getBreach(db: D1Database, id: string): Promise<Result<Breach>> {
  const row = await db.prepare('SELECT * FROM breaches WHERE id = ?').bind(id).first<Breach>();
  return row ? ok(row) : fail('not_found');
}

/**
 * Cron: an open breach whose Board deadline is less than 24 hours away (or past) and that nobody
 * has recorded telling the Board about raises an ops error once an hour, which the alert email
 * carries. Returns how many.
 */
export async function watchBreaches(db: D1Database, at: number): Promise<number> {
  const { results } = await db
    .prepare(
      `SELECT id, learned_at FROM breaches
       WHERE closed_at IS NULL AND board_notified_at IS NULL AND learned_at <= ?`,
    )
    .bind(at - (BOARD_HOURS - 24) * HOUR)
    .all<{ id: string; learned_at: number }>();
  if (at % HOUR >= 300) return results.length; // once an hour, with the five-minute cron
  for (const row of results) {
    const left = Math.round((boardDeadline(row.learned_at) - at) / HOUR);
    await recordOps(
      db,
      'core',
      'error',
      'privacy.breach_deadline',
      left > 0 ? `${String(left)} h left` : `${String(-left)} h late`,
      at,
    );
  }
  return results.length;
}
