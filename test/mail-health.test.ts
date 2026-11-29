import { describe, expect, it } from 'vitest';
import { destructionRegister } from '../src/destruction';
import { mailFailures, mailer, mailProblem, purgeMailFailures } from '../src/mail';
import { db, unwrap } from './helpers';

const mail = (to: string) => ({
  to,
  locale: 'tr' as const,
  subject: 'Konu',
  paragraphs: ['Merhaba'],
});

describe('addresses mail can’t reach', () => {
  it('counts refusals by address, clears them when one gets through, and forgets them after 90 days', async () => {
    let refuse = true;
    const env = {
      DB: db(),
      MAILER: {
        send: () => {
          if (refuse) {
            const error = new Error('suppressed') as Error & { code: string };
            error.code = 'E_RECIPIENT_SUPPRESSED';
            return Promise.reject(error);
          }
          return Promise.resolve({ messageId: 'm-1' });
        },
      },
    } as unknown as Env;
    const send = mailer(env);
    expect(await send(mail('Ops@Bank.example'))).toBe(false);
    expect(await send(mail('ops@bank.example'))).toBe(false);
    const [row] = (await mailFailures(db())).filter((r) => r.address === 'ops@bank.example');
    expect(row).toMatchObject({ code: 'E_RECIPIENT_SUPPRESSED', failures: 2 });
    // The person (or their company) is told: their own address only.
    expect(await mailProblem(db(), [null, 'OPS@bank.example'])).toMatchObject({
      address: 'ops@bank.example',
      code: 'E_RECIPIENT_SUPPRESSED',
    });
    expect(await mailProblem(db(), ['someone@else.example'])).toBeNull();
    expect(await mailProblem(db(), [null])).toBeNull();

    refuse = false;
    expect(await send(mail('ops@bank.example'))).toBe(true);
    expect((await mailFailures(db())).some((r) => r.address === 'ops@bank.example')).toBe(false);

    refuse = true;
    await send(mail('old@bank.example'));
    const later = Math.floor(Date.now() / 1000) + 91 * 86_400;
    expect(await purgeMailFailures(db(), later)).toBeGreaterThanOrEqual(1);
    expect((await mailFailures(db())).some((r) => r.address === 'old@bank.example')).toBe(false);
    const register = unwrap(await destructionRegister(db(), later - 60, later + 60));
    expect(register.events.map((e) => e.action)).toContain('retention.mail_failures_purged');
  });
});
