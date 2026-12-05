import { exports } from 'cloudflare:workers';
import { beforeEach, describe, expect, it } from 'vitest';
import type { ControlApi, FieldApi, PartnerApi, PublicApi } from '../src/index';
import { setProvider } from '../src/provider';
import { SIGNOFFS, signOff, type SignoffKey } from '../src/readiness';
import { db, payoutRule, T0, unwrap } from './helpers';

const field = () => exports.FieldApi as unknown as FieldApi;
const partner = () => exports.PartnerApi as unknown as PartnerApi;
const site = () => exports.PublicApi as unknown as PublicApi;
const control = () => exports.ControlApi as unknown as ControlApi;

const request = {
  company: 'Deneme Varlık A.Ş.',
  kind: 'vys',
  contactName: 'Ayşe Deneme',
  contactEmail: 'ayse@deneme.example',
};

async function launch(): Promise<void> {
  unwrap(
    await setProvider(
      db(),
      'staff-1',
      {
        name: 'Deneme Teknoloji A.Ş.',
        address: 'Deneme Mah. Örnek Sok. No 1, Konak, İzmir',
        taxOffice: 'Konak',
        vkn: '1000000018',
        mersis: '0100000001800015',
        kep: 'deneme@hs01.kep.tr',
        email: 'iletisim@deneme.example',
      },
      T0,
    ),
  );
  await payoutRule();
  for (const key of Object.keys(SIGNOFFS) as SignoffKey[]) {
    unwrap(await signOff(db(), 'staff-1', key, { signer: 'Av. Deneme' }, T0));
  }
}

describe('preview', () => {
  // Storage is shared across the file: each test starts before launch, outside development mode.
  beforeEach(async () => {
    await db().batch([
      db().prepare('DELETE FROM provider_details'),
      db().prepare('DELETE FROM signoffs'),
      db().prepare(`DELETE FROM settings WHERE key = 'dev_mode'`),
    ]);
  });

  it('is a preview until the company is set and everything is signed off', async () => {
    expect(unwrap(await site().status())).toEqual({ preview: true, testing: false });
    await launch();
    expect(unwrap(await site().status())).toEqual({ preview: false, testing: false });
  });

  it('takes no new agent and no invitation request while a preview', async () => {
    const user = crypto.randomUUID();
    expect(await field().register(user)).toEqual({ ok: false, error: 'preview' });
    expect(await partner().requestInvitation(user, request)).toEqual({
      ok: false,
      error: 'preview',
    });
    const row = await db().prepare('SELECT 1 FROM agents WHERE user_id = ?').bind(user).first();
    expect(row).toBeNull();
  });

  it('lets 2earl staff apply with their own accounts during a preview, and records it', async () => {
    const user = crypto.randomUUID();
    expect(unwrap(await field().takesApplications())).toBe(false);
    expect(unwrap(await field().takesApplications({ asStaff: true }))).toBe(true);
    expect(await field().register(user, { asStaff: true })).toEqual({ ok: true, value: null });
    const logged = await db()
      .prepare(
        "SELECT detail FROM audit_events WHERE action = 'agent.preview_staff_application' AND subject = ?",
      )
      .bind(`agent:${user}`)
      .first<{ detail: string }>();
    expect(JSON.parse(logged?.detail ?? '{}')).toEqual({ how: 'registered' });
  });

  it('lets staff test with new people in development mode', async () => {
    unwrap(await control().setDevMode('staff-1', true));
    expect(unwrap(await field().status())).toMatchObject({ preview: true, testing: true });
    expect(await field().register(crypto.randomUUID())).toEqual({ ok: true, value: null });
  });

  it('takes new agents once launched', async () => {
    await launch();
    expect(await field().register(crypto.randomUUID())).toEqual({ ok: true, value: null });
    expect(unwrap(await partner().status()).preview).toBe(false);
  });
});
