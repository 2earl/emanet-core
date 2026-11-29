/**
 * Tamper evidence for the audit log (docs/DESIGN.md §14). The log is append-only in the database
 * (triggers refuse UPDATE and DELETE), but anyone who can write to the database could drop the
 * triggers. So once a day has ended (UTC, with an hour's margin), its events are hashed in a fixed
 * order and chained to the day before: changing, adding or removing an event in a sealed day
 * changes that day's hash and breaks every link after it. Staff see the check in Merkez → System.
 *
 * The seals sit in the same database as the log, so each one is also written to R2 (bucket
 * emanet-audit-seals, seals/<day>.json) under a bucket lock that refuses overwriting and deleting,
 * and the latest hash goes out in a weekly email. Someone who rewrote the log and the seals
 * together would also have to remove the lock, which Cloudflare's own account audit log records.
 */

const DAY = 86_400;
const GENESIS = '0'.repeat(64);
/** Events hashed per step: the hash chains over pages, so a busy day needs no big read. */
const PAGE = 1000;
/** Days sealed in one run at most, so the first run after a long gap doesn't take too long. */
const DAYS_PER_RUN = 31;

export interface AuditSeal {
  day: string;
  events: number;
  prev_hash: string;
  hash: string;
  sealed_at: number;
}

async function sha256(text: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

const dayOf = (at: number) => new Date(at * 1000).toISOString().slice(0, 10);
const startOf = (day: string) => Date.parse(`${day}T00:00:00Z`) / 1000;

/** A day's hash: the day before's hash, the date, then the day's events in order, page by page. */
export async function hashDay(
  db: D1Database,
  day: string,
  prevHash: string,
): Promise<{ hash: string; events: number }> {
  const from = startOf(day);
  let hash = await sha256(`${prevHash}\n${day}`);
  let events = 0;
  let after: [number, string] = [from - 1, ''];
  for (;;) {
    const { results } = await db
      .prepare(
        `SELECT id, at, actor, action, subject, detail FROM audit_events
         WHERE at >= ? AND at < ? AND (at > ? OR (at = ? AND id > ?))
         ORDER BY at, id LIMIT ?`,
      )
      .bind(from, from + DAY, after[0], after[0], after[1], PAGE)
      .all<{
        id: string;
        at: number;
        actor: string;
        action: string;
        subject: string;
        detail: string;
      }>();
    if (results.length === 0) break;
    const lines = results.map((e) =>
      JSON.stringify([e.id, e.at, e.actor, e.action, e.subject, e.detail]),
    );
    hash = await sha256(`${hash}\n${lines.join('\n')}`);
    events += results.length;
    const last = results[results.length - 1];
    if (!last || results.length < PAGE) break;
    after = [last.at, last.id];
  }
  return { hash, events };
}

const anchorKey = (day: string) => `seals/${day}.json`;
const anchorBody = (seal: AuditSeal) =>
  JSON.stringify({
    day: seal.day,
    events: seal.events,
    prev_hash: seal.prev_hash,
    hash: seal.hash,
    sealed_at: seal.sealed_at,
  });

/**
 * Copies seals to R2 that aren't there yet: the newest `recent` days, so one missed write is made
 * up by the next run. An existing copy is never written again (the lock would refuse it anyway).
 */
export async function anchorSeals(db: D1Database, bucket: R2Bucket, recent = 40): Promise<number> {
  const { results } = await db
    .prepare(
      'SELECT day, events, prev_hash, hash, sealed_at FROM audit_seals ORDER BY day DESC LIMIT ?',
    )
    .bind(recent)
    .all<AuditSeal>();
  let written = 0;
  for (const seal of results) {
    if (await bucket.head(anchorKey(seal.day))) continue;
    await bucket.put(anchorKey(seal.day), anchorBody(seal), {
      httpMetadata: { contentType: 'application/json' },
    });
    written++;
  }
  return written;
}

/** Seals every whole day not sealed yet (at most a month per run). Returns how many it sealed. */
export async function sealAuditDays(db: D1Database, at: number): Promise<number> {
  const last = await db
    .prepare('SELECT day, hash FROM audit_seals ORDER BY day DESC LIMIT 1')
    .first<{ day: string; hash: string }>();
  let day: string;
  let prev: string;
  if (last) {
    day = dayOf(startOf(last.day) + DAY);
    prev = last.hash;
  } else {
    const first = await db
      .prepare('SELECT min(at) AS at FROM audit_events')
      .first<{ at: number | null }>();
    if (first?.at === null || first?.at === undefined) return 0;
    day = dayOf(first.at);
    prev = GENESIS;
  }
  let sealed = 0;
  // A day is sealed an hour after it ends, so a late write stamped just before midnight is in.
  while (sealed < DAYS_PER_RUN && startOf(day) + DAY + 3600 <= at) {
    const { hash, events } = await hashDay(db, day, prev);
    await db
      .prepare(
        'INSERT INTO audit_seals (day, events, prev_hash, hash, sealed_at) VALUES (?, ?, ?, ?, ?)',
      )
      .bind(day, events, prev, hash, at)
      .run();
    prev = hash;
    day = dayOf(startOf(day) + DAY);
    sealed++;
  }
  return sealed;
}

export interface SealCheck {
  /** The last sealed day and its hash, or null before the first seal. */
  latest: { day: string; hash: string; events: number } | null;
  sealedDays: number;
  /** Days whose events were hashed again for this check (the most recent ones). */
  recomputed: number;
  /** The first day that doesn't match, and why; null when everything checked holds. */
  broken: { day: string; reason: 'chain' | 'events' | 'anchor' } | null;
  /** Whether the copies in R2 were compared (only on the daily check). */
  anchored: boolean;
}

/**
 * Checks the chain: every seal points to the one before, and the most recent `recompute` days
 * still hash to what was sealed. Older days are covered by the chain and the weekly email.
 */
export async function checkAuditSeals(
  db: D1Database,
  recompute = 60,
  /** With the bucket: every seal must have its copy, the same, and no copy may lack a seal. */
  bucket: R2Bucket | null = null,
): Promise<SealCheck> {
  const { results: seals } = await db
    .prepare('SELECT day, events, prev_hash, hash, sealed_at FROM audit_seals ORDER BY day')
    .all<AuditSeal>();
  let broken: SealCheck['broken'] = null;
  let prev = GENESIS;
  let expectedDay: string | null = null;
  for (const seal of seals) {
    if (seal.prev_hash !== prev || (expectedDay !== null && seal.day !== expectedDay)) {
      broken = { day: seal.day, reason: 'chain' };
      break;
    }
    prev = seal.hash;
    expectedDay = dayOf(startOf(seal.day) + DAY);
  }
  const recent = recompute > 0 ? seals.slice(-recompute) : [];
  if (!broken) {
    for (const seal of recent) {
      const again = await hashDay(db, seal.day, seal.prev_hash);
      if (again.hash !== seal.hash || again.events !== seal.events) {
        broken = { day: seal.day, reason: 'events' };
        break;
      }
    }
  }
  if (!broken && bucket) broken = await compareAnchors(seals, bucket);
  const latest = seals[seals.length - 1];
  return {
    latest: latest ? { day: latest.day, hash: latest.hash, events: latest.events } : null,
    sealedDays: seals.length,
    recomputed: broken ? 0 : recent.length,
    broken,
    anchored: bucket !== null,
  };
}

/**
 * The database's seals against their copies in R2. The newest day may not be copied yet (it was
 * sealed this run); any other missing, different or extra copy is a mismatch.
 */
async function compareAnchors(seals: AuditSeal[], bucket: R2Bucket): Promise<SealCheck['broken']> {
  const copied = new Set<string>();
  let cursor: string | undefined;
  do {
    const page = await bucket.list({ prefix: 'seals/', ...(cursor ? { cursor } : {}) });
    for (const object of page.objects) copied.add(object.key);
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  const sealed = new Set(seals.map((seal) => anchorKey(seal.day)));
  const extra = [...copied].filter((key) => !sealed.has(key)).sort()[0];
  if (extra) return { day: extra.slice('seals/'.length, -'.json'.length), reason: 'anchor' };
  for (const [index, seal] of seals.entries()) {
    const key = anchorKey(seal.day);
    if (!copied.has(key)) {
      if (index === seals.length - 1) continue;
      return { day: seal.day, reason: 'anchor' };
    }
  }
  // The copies' content, for the most recent two months (older ones are fixed by the chain).
  for (const seal of seals.slice(-60)) {
    const copy = await bucket.get(anchorKey(seal.day));
    if (copy && (await copy.text()) !== anchorBody(seal))
      return { day: seal.day, reason: 'anchor' };
  }
  return null;
}
