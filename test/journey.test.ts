import { exports } from 'cloudflare:workers';
import { describe, expect, it } from 'vitest';
import { AGREEMENT_VERSION } from '../src/agent-agreement';
import { updateProfile } from '../src/agents';
import { registerAgent } from '../src/claims';
import type { ControlApi, FieldApi } from '../src/index';
import {
  callReminders,
  journeyOf,
  waitingApplications,
  type CallNotice,
  type JourneyFacts,
} from '../src/journey';
import { lateRequestsMail } from '../src/mail';
import { db, randomMobile, randomTckn, T0, unwrap, verifiedEmail } from './helpers';

const facts = (over: Partial<JourneyFacts> = {}): JourneyFacts => ({
  status: 'applied',
  erased: false,
  email_ok: false,
  details_ok: false,
  documents_present: false,
  documents_verified: false,
  requests_open: 0,
  requests_answered: 0,
  call_result: null,
  call_at: null,
  call_reply: null,
  ...over,
});

describe('the steps of joining', () => {
  it('puts the first step not done in hand, and says whose move it is', () => {
    expect(journeyOf(facts())).toMatchObject({ phase: 'email', turn: 'agent' });
    expect(journeyOf(facts({ email_ok: true }))).toMatchObject({ phase: 'details' });
    const ready = facts({ email_ok: true, details_ok: true, documents_present: true });
    expect(journeyOf(ready)).toMatchObject({ phase: 'send', turn: 'agent' });
    expect(journeyOf({ ...ready, requests_open: 1 })).toMatchObject({
      phase: 'answer_requests',
      turn: 'agent',
    });
    const sent = { ...ready, status: 'kyc_pending' as const };
    expect(journeyOf(sent)).toMatchObject({ phase: 'review', turn: 'staff' });
    // An answer waiting for staff keeps it in review.
    expect(journeyOf({ ...sent, documents_verified: true, requests_answered: 1 }).phase).toBe(
      'review',
    );
    const reviewed = { ...sent, documents_verified: true };
    expect(journeyOf(reviewed)).toMatchObject({ phase: 'book_call', turn: 'staff' });
    expect(journeyOf({ ...reviewed, call_at: T0 })).toMatchObject({
      phase: 'reply_call',
      turn: 'agent',
    });
    expect(journeyOf({ ...reviewed, call_at: T0, call_reply: 'confirmed' }).phase).toBe(
      'make_call',
    );
    expect(journeyOf({ ...reviewed, call_at: T0, call_reply: 'another_time' }).phase).toBe(
      'rebook_call',
    );
    expect(journeyOf({ ...reviewed, call_result: 'failed' }).phase).toBe('rebook_call');
    // A booking made after a failed call is newer than the result.
    expect(journeyOf({ ...reviewed, call_result: 'failed', call_at: T0 }).phase).toBe('reply_call');
    const called = journeyOf({ ...reviewed, call_result: 'passed' });
    expect(called).toMatchObject({ phase: 'activate', turn: 'staff' });
    expect(called.steps.map((s) => s.state)).toEqual([
      'done',
      'done',
      'done',
      'done',
      'done',
      'done',
      'now',
    ]);
    expect(journeyOf({ ...sent, status: 'active' })).toMatchObject({ phase: 'active', turn: null });
    expect(journeyOf({ ...sent, status: 'banned' })).toMatchObject({ phase: 'closed', turn: null });
  });
});

const hash = (seed: string) => seed.repeat(64).slice(0, 64);
const doc = (kind: string, n: string, requestId?: string) => ({
  kind,
  file_ref: `agents/journey/${crypto.randomUUID()}-${kind}-${n}`,
  sha256: hash(n),
  barcode: 'ABC12-3456-7890',
  ...(requestId ? { request_id: requestId } : {}),
});

describe('joining from both sides', () => {
  it('goes step by step, and a refused document comes back to the applicant', async () => {
    const field = exports.FieldApi as unknown as FieldApi;
    const control = exports.ControlApi as unknown as ControlApi;
    const id = crypto.randomUUID();
    await registerAgent(db(), id, T0);
    await verifiedEmail(id);
    unwrap(
      await updateProfile(
        db(),
        id,
        {
          legalName: 'Yolcu Saha',
          city: 'Bursa',
          phone: randomMobile(),
          iban: 'TR330006100519786457841326',
          taxProfile: 'individual',
          tckn: randomTckn(),
          birthYear: 1991,
          address: 'Örnek Mah. Deneme Sk. No:3 D:4 Osmangazi Bursa',
        },
        T0,
      ),
    );
    const phase = async () => unwrap(await field.journey(id)).phase;
    expect(await phase()).toBe('documents');
    const a = unwrap(await field.addDocument(id, doc('criminal_record', 'a')));
    const b = unwrap(await field.addDocument(id, doc('population_record', 'b')));
    expect(await phase()).toBe('send');
    const yes = { agreement: true, notice: true, consent: true };
    unwrap(await field.submit(id, AGREEMENT_VERSION, yes, 'tr'));
    expect(unwrap(await field.journey(id))).toMatchObject({ phase: 'review', turn: 'staff' });

    // The call can't be booked before the documents are checked.
    const soon = Math.floor(Date.now() / 1000) + 2 * 3600;
    expect(await control.bookCall('staff-1', id, soon)).toMatchObject({ error: 'call_not_due' });

    // One document refused: it becomes a request, and the application goes back.
    unwrap(await control.decideDocument('staff-1', a.id, { outcome: 'clear' }));
    unwrap(
      await control.decideDocument('staff-1', b.id, { outcome: 'invalid', note: 'Barkod yok' }),
    );
    const asked = unwrap(await field.requests(id)).find((r) => r.status === 'open');
    expect(asked).toMatchObject({ kind: 'document', subject: 'population_record' });
    expect(asked?.note).toContain('Barkod yok');
    // Back at step 3, with the request saying what to upload.
    expect(unwrap(await field.journey(id))).toMatchObject({ phase: 'documents', turn: 'agent' });
    const again = unwrap(
      await field.addDocument(id, doc('population_record', 'c', asked?.id ?? '')),
    );
    unwrap(await field.submit(id, AGREEMENT_VERSION, yes, 'tr'));
    expect(await phase()).toBe('review');
    unwrap(await control.decideDocument('staff-1', again.id, { outcome: 'clear' }));
    expect(unwrap(await control.agentJourney(id))).toMatchObject({
      phase: 'book_call',
      turn: 'staff',
    });

    // Staff propose a time; the applicant asks for another, says when, and confirms the next.
    expect(await control.bookCall('staff-1', id, soon - 2 * 3600)).toMatchObject({
      error: 'invalid_call_time',
    });
    unwrap(await control.bookCall('staff-1', id, soon));
    expect(unwrap(await field.journey(id))).toMatchObject({ phase: 'reply_call', turn: 'agent' });
    expect(await field.answerCall(id, 'another_time', '')).toMatchObject({
      error: 'invalid_call_note',
    });
    unwrap(await field.answerCall(id, 'another_time', 'Hafta içi 18:00 sonrası uygun'));
    const asking = unwrap(await control.agentJourney(id));
    expect(asking).toMatchObject({ phase: 'rebook_call', turn: 'staff' });
    expect(asking.call.reply_note).toBe('Hafta içi 18:00 sonrası uygun');
    unwrap(await control.bookCall('staff-1', id, soon + 3600));
    unwrap(await field.answerCall(id, 'confirmed'));
    expect(await phase()).toBe('make_call');

    // The call passes, the IBAN is seen in the bank's app, and only activation is left.
    unwrap(await control.recordVideoCall('staff-1', id, true, false, true));
    const after = unwrap(await control.agentJourney(id));
    expect(after).toMatchObject({ phase: 'activate', turn: 'staff' });
    expect(after.call.at).toBeNull();
    const row = await db()
      .prepare('SELECT iban_verified_at FROM agents WHERE user_id = ?')
      .bind(id)
      .first<{ iban_verified_at: number | null }>();
    expect(row?.iban_verified_at).not.toBeNull();
    const listed = unwrap(await control.agents('kyc_pending')) as unknown as {
      user_id: string;
      journey: { phase: string };
    }[];
    expect(listed.find((x) => x.user_id === id)?.journey.phase).toBe('activate');
    expect(await field.answerCall(id, 'confirmed')).toMatchObject({ error: 'no_call_booked' });
  });

  it('tells an agent their email is being refused', async () => {
    const field = exports.FieldApi as unknown as FieldApi;
    const id = crypto.randomUUID();
    await registerAgent(db(), id, T0);
    const email = await verifiedEmail(id);
    await db()
      .prepare(
        `INSERT INTO mail_failures (address, code, failures, first_at, last_at)
         VALUES (?, 'E_RECIPIENT_SUPPRESSED', 1, ?, ?)`,
      )
      .bind(email.toLowerCase(), T0, T0)
      .run();
    expect(unwrap(await field.mailProblem(id))).toMatchObject({ address: email.toLowerCase() });
  });
});

describe('keeping the line moving', () => {
  const pending = async (set: string, ...values: unknown[]) => {
    const id = crypto.randomUUID();
    await registerAgent(db(), id, T0);
    await db()
      .prepare(
        `UPDATE agents SET status = 'kyc_pending', legal_name = 'Bekleyen Saha', submitted_at = ?,
           email = ?, email_verified_at = ?, ${set} WHERE user_id = ?`,
      )
      .bind(T0, `${id}@agent.example`, T0, ...values, id)
      .run();
    return id;
  };

  it('reminds before a confirmed call and asks again about an unanswered time, once each', async () => {
    const at = T0 + 10 * 86_400;
    const soon = await pending(
      "call_at = ?, call_booked_at = ?, call_reply = 'confirmed'",
      at + 3600,
      at - 86_400,
    );
    const later = await pending(
      "call_at = ?, call_booked_at = ?, call_reply = 'confirmed'",
      at + 86_400,
      at - 3600,
    );
    const silent = await pending('call_at = ?, call_booked_at = ?', at + 86_400, at - 2 * 86_400);
    const fresh = await pending('call_at = ?, call_booked_at = ?', at + 86_400, at - 3600);
    const sent: CallNotice[] = [];
    const notify = (n: CallNotice) => {
      sent.push(n);
      return Promise.resolve(true);
    };
    await callReminders(db(), notify, at);
    const mine = (id: string) => sent.filter((n) => n.agentId === id).map((n) => n.kind);
    expect(mine(soon)).toEqual(['reminder']);
    expect(mine(silent)).toEqual(['nudge']);
    expect(mine(later)).toEqual([]);
    expect(mine(fresh)).toEqual([]);
    await callReminders(db(), notify, at + 60);
    expect(mine(soon)).toEqual(['reminder']);
    expect(mine(silent)).toEqual(['nudge']);
  });

  it('counts applications waiting on the team and calls with no result', async () => {
    const at = T0 + 20 * 86_400;
    const before = await waitingApplications(db(), at);
    // Sent long ago, documents unchecked: the team's move, stalled.
    await pending('call_at = NULL');
    // A call two days past its time, not recorded.
    await pending("call_at = ?, call_reply = 'confirmed'", at - 2 * 86_400);
    const after = await waitingApplications(db(), at);
    expect(after.staff - before.staff).toBe(2);
    expect(after.stalled - before.stalled).toBe(2);
    expect(after.calls_unrecorded - before.calls_unrecorded).toBe(1);
    const mail = lateRequestsMail(
      'staff@example',
      { late: 0, unanswered: 0, stalled: 2, calls_unrecorded: 1 },
      'u',
    );
    expect(mail.rows?.map((r) => r.label)).toEqual([
      '2 başvuru iki günden uzun süredir sizde bekliyor',
      '1 görüntülü görüşmenin saati geçti, sonucu kaydedilmedi',
    ]);
  });
});
