/**
 * Joining as an agent, as one line both sides read (docs/DESIGN.md §6). Seven steps, in order;
 * each belongs to the applicant or to staff, and the first one not done is the one in hand:
 *
 *   applicant: 1 email → 2 details → 3 documents → 4 rules and send
 *   staff:     5 review (documents at e-Devlet, answers to requests)
 *   both:      6 video call (staff book a time, the applicant confirms or asks for another,
 *                staff make the call and record it, with the IBAN shown in the bank's app)
 *   staff:     7 activation
 *
 * Emanet Saha and Emanet Merkez draw the same steps from `journeyOf`, so the applicant's "we're
 * checking your documents" and staff's "verify the documents" can never disagree. Anything staff
 * ask for sends the application back to step 4 until it is answered and sent again.
 */
import { auditStatement } from './audit';
import { callReplyMail, type Send } from './mail';
import type { AgentStatus } from './claims';
import { fail, ok, type Result } from './result';
import { readSettings } from './settings';

export const JOURNEY_STEPS = [
  'email',
  'details',
  'documents',
  'send',
  'review',
  'call',
  'activate',
] as const;
export type JourneyStepKey = (typeof JOURNEY_STEPS)[number];

/** Who acts on a step. The call needs both, but staff lead it. */
export const STEP_OWNER: Record<JourneyStepKey, 'agent' | 'staff'> = {
  email: 'agent',
  details: 'agent',
  documents: 'agent',
  send: 'agent',
  review: 'staff',
  call: 'staff',
  activate: 'staff',
};

/**
 * What is being waited for, one word for each situation, so both apps can say it in a sentence:
 * the applicant's moves, staff's moves, or the end.
 */
export type JourneyPhase =
  | 'email'
  | 'details'
  | 'documents'
  | 'send'
  | 'answer_requests'
  | 'review'
  | 'book_call'
  | 'reply_call'
  | 'make_call'
  | 'rebook_call'
  | 'activate'
  | 'active'
  | 'closed';

const AGENT_PHASES: readonly JourneyPhase[] = [
  'email',
  'details',
  'documents',
  'send',
  'answer_requests',
  'reply_call',
];

export interface JourneyFacts {
  status: AgentStatus;
  erased: boolean;
  email_ok: boolean;
  details_ok: boolean;
  /** Both documents are there and not refused (or documents aren't required). */
  documents_present: boolean;
  /** Both documents are verified clear at e-Devlet (or documents aren't required). */
  documents_verified: boolean;
  requests_open: number;
  requests_answered: number;
  /** The latest video call's result. */
  call_result: 'passed' | 'failed' | 'review' | null;
  call_at: number | null;
  call_reply: 'confirmed' | 'another_time' | null;
}

export interface JourneyStep {
  key: JourneyStepKey;
  owner: 'agent' | 'staff';
  state: 'done' | 'now' | 'todo';
}

export interface Journey {
  steps: JourneyStep[];
  phase: JourneyPhase;
  /** Whose move it is; null once active or closed. */
  turn: 'agent' | 'staff' | null;
}

/** Where an applicant stands, from what is on file. Pure: both the list and the page use it. */
export function journeyOf(f: JourneyFacts): Journey {
  const sent = f.status === 'kyc_pending' || f.status === 'active';
  const reviewed = f.documents_verified && f.requests_open === 0 && f.requests_answered === 0;
  const called = f.call_result === 'passed';
  const done: Record<JourneyStepKey, boolean> = {
    // A sent application had all three; a document refused after sending is review's business.
    email: sent || f.email_ok,
    details: sent || f.details_ok,
    documents: sent || f.documents_present,
    send: sent,
    review: f.status === 'active' || (sent && reviewed),
    call: f.status === 'active' || (sent && reviewed && called),
    activate: f.status === 'active',
  };
  const closed = f.erased || f.status === 'suspended' || f.status === 'banned';
  // An active agent has been through every step, whatever was recorded on the way.
  const current =
    closed || f.status === 'active' ? null : (JOURNEY_STEPS.find((key) => !done[key]) ?? null);
  const steps = JOURNEY_STEPS.map((key): JourneyStep => ({
    key,
    owner: STEP_OWNER[key],
    state: f.status === 'active' || done[key] ? 'done' : key === current ? 'now' : 'todo',
  }));
  let phase: JourneyPhase;
  if (closed) phase = 'closed';
  else if (f.status === 'active') phase = 'active';
  else if (current === 'send' && f.requests_open > 0) phase = 'answer_requests';
  else if (current === 'call') {
    // Recording a call clears the booking, so a booking on file is newer than any result.
    phase =
      f.call_at !== null
        ? f.call_reply === null
          ? 'reply_call'
          : f.call_reply === 'confirmed'
            ? 'make_call'
            : 'rebook_call'
        : f.call_result === 'failed'
          ? 'rebook_call'
          : 'book_call';
  } else phase = current ?? 'activate';
  const turn =
    closed || f.status === 'active' ? null : AGENT_PHASES.includes(phase) ? 'agent' : 'staff';
  return { steps, phase, turn };
}

/**
 * The columns `journeyOf` needs, for an agents row aliased `a`: one query serves the list of
 * agents and one agent's page. The two documents are judged by the latest upload of each.
 */
export const JOURNEY_COLUMNS = `
  a.status AS j_status, a.erased_at IS NOT NULL AS j_erased,
  a.email_verified_at IS NOT NULL AS j_email_ok,
  (a.legal_name IS NOT NULL AND a.city IS NOT NULL AND a.phone IS NOT NULL AND a.iban IS NOT NULL
    AND a.tckn_hash IS NOT NULL AND a.address IS NOT NULL) AS j_details_ok,
  (SELECT count(DISTINCT d.kind) FROM agent_documents d
     WHERE d.agent_id = a.user_id AND d.kind IN ('criminal_record', 'population_record')
       AND d.status != 'rejected'
       AND d.rowid = (SELECT d2.rowid FROM agent_documents d2
                      WHERE d2.agent_id = d.agent_id AND d2.kind = d.kind
                      ORDER BY d2.uploaded_at DESC, d2.rowid DESC LIMIT 1)) AS j_documents_present,
  (SELECT count(DISTINCT d.kind) FROM agent_documents d
     WHERE d.agent_id = a.user_id AND d.kind IN ('criminal_record', 'population_record')
       AND d.status = 'verified' AND d.outcome = 'clear'
       AND d.rowid = (SELECT d2.rowid FROM agent_documents d2
                      WHERE d2.agent_id = d.agent_id AND d2.kind = d.kind
                      ORDER BY d2.uploaded_at DESC, d2.rowid DESC LIMIT 1)) AS j_documents_verified,
  (SELECT count(*) FROM agent_requests r WHERE r.agent_id = a.user_id AND r.status = 'open') AS j_requests_open,
  (SELECT count(*) FROM agent_requests r WHERE r.agent_id = a.user_id AND r.status = 'answered') AS j_requests_answered,
  (SELECT k.result FROM kyc_checks k WHERE k.agent_id = a.user_id AND k.kind = 'video_call'
     ORDER BY k.created_at DESC LIMIT 1) AS j_call_result,
  a.call_at AS j_call_at, a.call_reply AS j_call_reply`;

export interface JourneyRow {
  j_status: AgentStatus;
  j_erased: number;
  j_email_ok: number;
  j_details_ok: number;
  j_documents_present: number;
  j_documents_verified: number;
  j_requests_open: number;
  j_requests_answered: number;
  j_call_result: 'passed' | 'failed' | 'review' | null;
  j_call_at: number | null;
  j_call_reply: 'confirmed' | 'another_time' | null;
}

export function factsOf(row: JourneyRow, requireDocuments: boolean): JourneyFacts {
  return {
    status: row.j_status,
    erased: row.j_erased === 1,
    email_ok: row.j_email_ok === 1,
    details_ok: row.j_details_ok === 1,
    documents_present: !requireDocuments || row.j_documents_present === 2,
    documents_verified: !requireDocuments || row.j_documents_verified === 2,
    requests_open: row.j_requests_open,
    requests_answered: row.j_requests_answered,
    call_result: row.j_call_result,
    call_at: row.j_call_at,
    call_reply: row.j_call_reply,
  };
}

/** Drops the journey's columns from a row and puts the result in their place. */
export function withJourney<T extends JourneyRow>(
  row: T,
  requireDocuments: boolean,
): Omit<T, keyof JourneyRow> & { journey: Journey } {
  const journey = journeyOf(factsOf(row, requireDocuments));
  const rest = Object.fromEntries(
    Object.entries(row as unknown as Record<string, unknown>).filter(
      ([key]) => !key.startsWith('j_'),
    ),
  ) as Omit<T, keyof JourneyRow>;
  return { ...rest, journey };
}

export interface CallBooking {
  at: number | null;
  booked_at: number | null;
  reply: 'confirmed' | 'another_time' | null;
  /** The applicant's words when asking for another time. */
  reply_note: string | null;
  replied_at: number | null;
}

export interface AgentJourney extends Journey {
  call: CallBooking;
  /** The latest video call's result and when. */
  call_result: 'passed' | 'failed' | 'review' | null;
  requests_open: number;
  requests_answered: number;
}

export async function agentJourney(db: D1Database, agentId: string): Promise<AgentJourney | null> {
  const [row, settings] = await Promise.all([
    db
      .prepare(
        `SELECT ${JOURNEY_COLUMNS}, a.call_booked_at, a.call_reply_note, a.call_replied_at
         FROM agents a WHERE a.user_id = ?`,
      )
      .bind(agentId)
      .first<
        JourneyRow & {
          call_booked_at: number | null;
          call_reply_note: string | null;
          call_replied_at: number | null;
        }
      >(),
    readSettings(db),
  ]);
  if (!row) return null;
  const journey = journeyOf(factsOf(row, settings.require_documents === 1));
  return {
    ...journey,
    call: {
      at: row.j_call_at,
      booked_at: row.call_booked_at,
      reply: row.j_call_reply,
      reply_note: row.call_reply_note,
      replied_at: row.call_replied_at,
    },
    call_result: row.j_call_result,
    requests_open: row.j_requests_open,
    requests_answered: row.j_requests_answered,
  };
}

/** A call is booked at least this far ahead, and at most this far. */
export const CALL_NOTICE = 30 * 60;
export const CALL_HORIZON = 30 * 86_400;

const CALL_PHASES: readonly JourneyPhase[] = [
  'book_call',
  'reply_call',
  'make_call',
  'rebook_call',
];

/**
 * Staff propose a time for the video call, once the documents and answers are checked. A new
 * time replaces the old one and asks the applicant again.
 */
export async function bookCall(
  db: D1Database,
  staffId: string,
  agentId: string,
  callAt: number,
  at: number,
): Promise<Result<{ at: number }>> {
  const journey = await agentJourney(db, agentId);
  if (!journey) return fail('not_found');
  if (!CALL_PHASES.includes(journey.phase)) return fail('call_not_due', journey.phase);
  if (!Number.isInteger(callAt) || callAt < at + CALL_NOTICE || callAt > at + CALL_HORIZON) {
    return fail('invalid_call_time');
  }
  const results = await db.batch([
    db
      .prepare(
        `UPDATE agents SET call_at = ?, call_booked_by = ?, call_booked_at = ?, call_reply = NULL,
           call_reply_note = NULL, call_replied_at = NULL, call_reminded_at = NULL, call_nudged_at = NULL,
           updated_at = ?
         WHERE user_id = ? AND status = 'kyc_pending'`,
      )
      .bind(callAt, staffId, at, at, agentId),
    auditStatement(db, at, `staff:${staffId}`, 'agent.call_booked', `agent:${agentId}`, {
      call_at: callAt,
    }),
  ]);
  return results[0]?.meta.changes === 1 ? ok({ at: callAt }) : fail('conflict_retry');
}

/**
 * The applicant answers the proposed time: it suits them, or they ask for another and say when
 * suits them. Possible until the time itself.
 */
export async function answerCall(
  db: D1Database,
  agentId: string,
  reply: string,
  note: string | undefined,
  at: number,
): Promise<Result<{ reply: 'confirmed' | 'another_time' }>> {
  if (reply !== 'confirmed' && reply !== 'another_time') return fail('invalid_reply');
  const words = typeof note === 'string' ? note.trim().replace(/\s+/g, ' ') : '';
  if (reply === 'another_time' && (words.length < 5 || words.length > 300)) {
    return fail('invalid_call_note');
  }
  const journey = await agentJourney(db, agentId);
  if (!journey || journey.call.at === null) return fail('no_call_booked');
  if (!CALL_PHASES.includes(journey.phase)) return fail('no_call_booked');
  if (journey.call.at <= at) return fail('call_time_passed');
  const results = await db.batch([
    db
      .prepare(
        `UPDATE agents SET call_reply = ?, call_reply_note = ?, call_replied_at = ?, updated_at = ?
         WHERE user_id = ? AND status = 'kyc_pending' AND call_at = ?`,
      )
      .bind(reply, reply === 'another_time' ? words : null, at, at, agentId, journey.call.at),
    auditStatement(db, at, `agent:${agentId}`, 'agent.call_answered', `agent:${agentId}`, {
      reply,
    }),
  ]);
  return results[0]?.meta.changes === 1 ? ok({ reply }) : fail('conflict_retry');
}

/** Staff hear of the answer at once: it is their move either way. Never carries the note. */
export async function callReplyNotice(
  send: Send,
  to: string,
  merkez: string,
  agentId: string,
  reply: 'confirmed' | 'another_time',
): Promise<boolean> {
  try {
    return await send(callReplyMail(to, reply, `${merkez}/agents/${agentId}#journey`));
  } catch {
    return false;
  }
}

// ---- Keeping the line moving ---------------------------------------------------------------------

/** How long before a confirmed call the applicant is reminded. */
export const CALL_REMINDER_BEFORE = 3 * 3600;
/** How long a proposed time may wait for an answer before the applicant is asked again. */
export const CALL_NUDGE_AFTER = 86_400;
/** An application whose move is the team's, untouched this long, is named in the morning email. */
export const STALLED_AFTER = 2 * 86_400;

export type CallNotice =
  | { kind: 'reminder'; agentId: string; at: number }
  | { kind: 'nudge'; agentId: string; at: number };

/**
 * Every run of the cron: a reminder a few hours before a confirmed call, and the proposed time
 * again when it has gone unanswered for a day. Each is marked before it is sent, so a slow mail
 * service never sends two.
 */
export async function callReminders(
  db: D1Database,
  notify: (notice: CallNotice) => Promise<unknown>,
  at: number,
): Promise<number> {
  const { results: due } = await db
    .prepare(
      `SELECT user_id, call_at, call_reply FROM agents
       WHERE status = 'kyc_pending' AND erased_at IS NULL AND call_at > ? AND (
         (call_reply = 'confirmed' AND call_reminded_at IS NULL AND call_at <= ?)
         OR (call_reply IS NULL AND call_nudged_at IS NULL AND call_booked_at <= ? AND call_at > ?))
       LIMIT 50`,
    )
    .bind(at, at + CALL_REMINDER_BEFORE, at - CALL_NUDGE_AFTER, at + 3600)
    .all<{ user_id: string; call_at: number; call_reply: string | null }>();
  let sent = 0;
  for (const row of due) {
    const reminder = row.call_reply === 'confirmed';
    const marked = await db
      .prepare(
        reminder
          ? `UPDATE agents SET call_reminded_at = ? WHERE user_id = ? AND call_at = ? AND call_reminded_at IS NULL`
          : `UPDATE agents SET call_nudged_at = ? WHERE user_id = ? AND call_at = ? AND call_nudged_at IS NULL`,
      )
      .bind(at, row.user_id, row.call_at)
      .run();
    if (marked.meta.changes !== 1) continue;
    await notify({ kind: reminder ? 'reminder' : 'nudge', agentId: row.user_id, at: row.call_at });
    sent++;
  }
  return sent;
}

export interface WaitingApplications {
  /** Applications whose move is the team's. */
  staff: number;
  /** Of those, untouched for STALLED_AFTER. */
  stalled: number;
  /** Confirmed or proposed calls whose time is two hours past with no result recorded. */
  calls_unrecorded: number;
}

/** The last time anything happened on an application, on either side. */
const MOVED_AT = `max(
  coalesce(a.submitted_at, 0), coalesce(a.call_booked_at, 0), coalesce(a.call_replied_at, 0),
  coalesce((SELECT max(d.decided_at) FROM agent_documents d WHERE d.agent_id = a.user_id), 0),
  coalesce((SELECT max(k.created_at) FROM kyc_checks k WHERE k.agent_id = a.user_id), 0),
  coalesce((SELECT max(r.answered_at) FROM agent_requests r WHERE r.agent_id = a.user_id), 0),
  coalesce((SELECT max(r.closed_at) FROM agent_requests r WHERE r.agent_id = a.user_id), 0))`;

export async function waitingApplications(
  db: D1Database,
  at: number,
): Promise<WaitingApplications> {
  const settings = await readSettings(db);
  const { results } = await db
    .prepare(
      `SELECT ${JOURNEY_COLUMNS}, ${MOVED_AT} AS moved_at
       FROM agents a WHERE a.status = 'kyc_pending' AND a.erased_at IS NULL`,
    )
    .all<JourneyRow & { moved_at: number }>();
  let staff = 0;
  let stalled = 0;
  let unrecorded = 0;
  for (const row of results) {
    const journey = journeyOf(factsOf(row, settings.require_documents === 1));
    if (journey.turn === 'staff') {
      staff++;
      if (row.moved_at < at - STALLED_AFTER) stalled++;
    }
    if (row.j_call_at !== null && row.j_call_at < at - 2 * 3600) unrecorded++;
  }
  return { staff, stalled, calls_unrecorded: unrecorded };
}
