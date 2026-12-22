import { describe, expect, it } from 'vitest';
import {
  agentMail,
  agreementReadyMail,
  approvedMail,
  archiveOpenedMail,
  auditSealMail,
  callReplyMail,
  deliveredMail,
  emailCodeMail,
  expiringMail,
  html,
  invitationMail,
  invitationRequestDeclinedMail,
  invitationRequestReceiptMail,
  invitationRequestStaffMail,
  lateRequestsMail,
  monthlyReportMail,
  opsAlertMail,
  receiptMail,
  rejectedMail,
  returnedMail,
  signedMail,
  supportReplyMail,
  supportStaffMail,
  text,
  webhookDisabledMail,
  type AgentNotice,
  type Mail,
  type MailLocale,
} from '../src/mail';

describe('email layout engine', () => {
  it('renders dark-mode CSS, responsive rules, preheader, semantic badge, callout, and structured rows', () => {
    const mail: Mail = {
      to: 'ops@bank.example',
      locale: 'tr',
      product: 'Kurumsal',
      tone: 'warn',
      badge: 'SÜRESİ DOLMAK ÜZERE',
      subject: '2 aracın süresi dolmak üzere',
      preview: 'Yedi gün içinde süresi dolacak araçları gözden geçirin.',
      paragraphs: ['Aşağıdaki araçların süresi yakında doluyor:'],
      callout: {
        label: 'Önemli not',
        text: 'Süre dolunca dosya kapanır.',
        tone: 'warn',
      },
      rows: [
        { label: '34 ABC 123', note: '5 gün', plate: true, url: 'https://kurumsal.emanet.dev/v/1' },
        { label: 'SHA-256 mührü', note: 'a1b2c3d4e5f6', mono: true },
      ],
      action: { label: 'Araçları aç', url: 'https://kurumsal.emanet.dev/vehicles' },
      after: ['Bu e-postayı otomatik bildirim ayarınız açık olduğu için alıyorsunuz.'],
    };

    const renderedHtml = html(mail);
    const renderedText = text(mail);

    // Dark-mode and mobile media queries
    expect(renderedHtml).toContain('name="color-scheme" content="light dark"');
    expect(renderedHtml).toContain('@media (prefers-color-scheme:dark)');
    expect(renderedHtml).toContain('@media (max-width:600px)');

    // Warning tone accent bar
    expect(renderedHtml).toContain('background:#b45309');

    // Preheader with invisible padding
    expect(renderedHtml).toContain('Yedi gün içinde süresi dolacak araçları gözden geçirin.');
    expect(renderedHtml).toContain('&#8199;&#847;');

    // Product pill, semantic badge, and callout
    expect(renderedHtml).toContain('Emanet<span');
    expect(renderedHtml).toContain('Kurumsal');
    expect(renderedHtml).toContain('SÜRESİ DOLMAK ÜZERE');
    expect(renderedHtml).toContain('Önemli not');
    expect(renderedHtml).toContain('Süre dolunca dosya kapanır.');

    // Plate row + Open button + monospace hash
    expect(renderedHtml).toContain('34 ABC 123');
    expect(renderedHtml).toContain('Aç →');
    expect(renderedHtml).toContain('a1b2c3d4e5f6');
    expect(renderedHtml).toContain('word-break:break-all');

    // Plain-text parity
    expect(renderedText).toContain('Önemli not: Süre dolunca dosya kapanır.');
    expect(renderedText).toContain('34 ABC 123 · 5 gün · https://kurumsal.emanet.dev/v/1');
    expect(renderedText).toContain('SHA-256 mührü · a1b2c3d4e5f6');
    expect(renderedText).toContain('Araçları aç: https://kurumsal.emanet.dev/vehicles');
  });

  it('renders the 2earl four-colour brand stripe on brand-tone emails', () => {
    const brandHtml = html({
      to: 'ops@bank.example',
      locale: 'tr',
      product: 'Kurumsal',
      tone: 'brand',
      badge: 'DAVET',
      subject: 'Hoş geldiniz',
      paragraphs: ['Merhaba'],
    });
    expect(brandHtml).toContain('#ed1c24');
    expect(brandHtml).toContain('#f15a24');
    expect(brandHtml).toContain('#f7931e');
    expect(brandHtml).toContain('#fbb03b');
  });

  it('escapes HTML characters across subject, badge, callout, rows, and paragraphs', () => {
    const mail: Mail = {
      to: 'sec@bank.example',
      locale: 'en',
      product: 'Kurumsal',
      tone: 'alert',
      badge: '<BADGE>',
      subject: '<script>alert(1)</script>',
      preview: '<b>preview</b>',
      paragraphs: ['Hello <img src=x onerror=alert(1)>'],
      callout: { label: '<lbl>', text: '<txt>', tone: 'alert' },
      rows: [{ label: '<row>', note: '<note>' }],
    };

    const renderedHtml = html(mail);
    expect(renderedHtml).not.toContain('<script>');
    expect(renderedHtml).not.toContain('<img');
    expect(renderedHtml).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(renderedHtml).toContain('&lt;BADGE&gt;');
    expect(renderedHtml).toContain('&lt;lbl&gt;');
    expect(renderedHtml).toContain('&lt;txt&gt;');
    expect(renderedHtml).toContain('&lt;row&gt;');
    expect(renderedHtml).toContain('&lt;note&gt;');
  });
});

describe('Emanet Kurumsal templates', () => {
  const locales: MailLocale[] = ['tr', 'en'];

  it('renders all Kurumsal templates with badge, HTML, and plain text in tr and en', () => {
    for (const locale of locales) {
      const mails: Mail[] = [
        invitationMail(
          locale,
          'a@bank.example',
          'Örnek Banka',
          'Ayşe Yılmaz',
          'https://kurumsal.emanet.dev/inv/1',
          1_760_500_000,
          false,
        ),
        invitationMail(
          locale,
          'a@bank.example',
          'Örnek Banka',
          'Ayşe Yılmaz',
          'https://kurumsal.emanet.dev/inv/1',
          1_760_500_000,
          true,
        ),
        approvedMail(locale, 'a@bank.example', 'Örnek Banka', 'https://kurumsal.emanet.dev/'),
        rejectedMail(locale, 'a@bank.example', 'Örnek Banka', 'Eksik imza sirküleri'),
        receiptMail(
          locale,
          'a@bank.example',
          'Örnek Banka',
          '2026-01',
          'deadbeef0123456789abcdef0123456789abcdef0123456789abcdef01234567',
          'https://kurumsal.emanet.dev/ob/1',
        ),
        returnedMail(
          locale,
          'a@bank.example',
          'Örnek Banka',
          'Vergi levhası okunamıyor',
          'https://kurumsal.emanet.dev/ob/1',
        ),
        agreementReadyMail(
          locale,
          'a@bank.example',
          'Örnek Banka',
          'https://kurumsal.emanet.dev/ob/1/agreement',
        ),
        webhookDisabledMail(
          locale,
          'a@bank.example',
          'Örnek Banka',
          'https://bank.example/hook',
          'https://kurumsal.emanet.dev/settings/webhooks',
        ),
        deliveredMail(locale, 'a@bank.example', 'Örnek Banka', [
          { plate: '34 ABC 123', ref: 'TS-99', url: 'https://kurumsal.emanet.dev/v/1' },
        ]),
        monthlyReportMail(
          locale,
          'a@bank.example',
          'Örnek Banka',
          {
            month: '2026-10',
            added: 12,
            delivered: 5,
            withdrawn: 2,
            expired: 1,
            fees_kurus: 250_000,
            days_to_custody: 6.4,
            open_now: 18,
            standing_open: 3,
          },
          'https://kurumsal.emanet.dev/',
        ),
        expiringMail(
          locale,
          'a@bank.example',
          'Örnek Banka',
          4,
          1_760_500_000,
          'https://kurumsal.emanet.dev/vehicles',
        ),
        emailCodeMail(locale, 'a@bank.example', '482913', 15),
        supportReplyMail(
          locale,
          'a@bank.example',
          'https://kurumsal.emanet.dev/support/1',
          'Kurumsal',
        ),
        invitationRequestReceiptMail(locale, 'a@bank.example', 'Ayşe Yılmaz', 'Örnek Banka'),
        invitationRequestDeclinedMail(locale, 'a@bank.example', 'Ayşe Yılmaz', 'Örnek Banka'),
      ];

      for (const m of mails) {
        expect(m.badge, `missing badge for ${m.subject}`).toBeTruthy();
        const outHtml = html(m);
        const outText = text(m);
        expect(outHtml).toContain('<!doctype html>');
        expect(outHtml).toContain(m.badge ?? '');
        expect(outText.length).toBeGreaterThan(20);
      }
    }
  });
});

describe('Emanet Saha templates', () => {
  const notices: AgentNotice[] = [
    { kind: 'received', days: 5 },
    { kind: 'call_booked', at: 1_760_100_000, rebooked: false, reminder: false },
    { kind: 'call_booked', at: 1_760_100_000, rebooked: true, reminder: false },
    { kind: 'call_booked', at: 1_760_100_000, rebooked: false, reminder: true },
    { kind: 'call_reminder', at: 1_760_100_000 },
    { kind: 'approved' },
    { kind: 'returned', reason: 'Kimlik fotoğrafı bulanık' },
    { kind: 'suspended', reason: 'Kural ihlali' },
    { kind: 'banned', reason: 'Ağır ihlal' },
    { kind: 'reinstated' },
    { kind: 'delivery_accepted', plate: '34 EFG 456' },
    { kind: 'delivery_refused', plate: '34 EFG 456', reason: 'Tutanak eksik', strikes: 1 },
    { kind: 'payout_sent' },
    { kind: 'requested', items: ['Adli sicil belgesi', 'Güncel ikametgah'], days: 7 },
    { kind: 'request_reminder', items: ['Adli sicil belgesi'], days: 2 },
    { kind: 'erasure_received', days: 30 },
    { kind: 'erasure_done', years: 10 },
    { kind: 'erasure_refused', reason: 'Açık uyuşmazlık mevcut' },
    { kind: 'iban_changed', masked: 'TR12 •••• 9876' },
    { kind: 'payout_change_requested', iban: 'TR12 •••• 9876', tax: true },
    {
      kind: 'payout_change_decided',
      approved: true,
      iban: 'TR12 •••• 9876',
      tax: false,
      reason: null,
    },
    {
      kind: 'payout_change_decided',
      approved: false,
      iban: null,
      tax: true,
      reason: 'Vergi levhası bu numaraya ait değil.',
    },
    { kind: 'email_changed', masked: 'al•••@example.com' },
  ];

  it('renders every AgentNotice variant in both tr and en with badge, preview, and callout parity', () => {
    for (const locale of ['tr', 'en'] as const) {
      for (const notice of notices) {
        const m = agentMail(locale, 'agent@example.com', notice, 'https://saha.emanet.dev');
        expect(m.product).toBe('Saha');
        expect(m.badge).toBeTruthy();
        expect(m.preview).toBeTruthy();
        const outHtml = html(m);
        const outText = text(m);
        expect(outHtml).toContain(m.badge ?? '');
        if (m.callout) {
          expect(outHtml).toContain(m.callout.text);
          expect(outText).toContain(m.callout.text);
        }
      }
    }
  });
});

describe('Emanet Merkez staff templates', () => {
  it('renders all staff operational notices with badges, structured rows, and monospace identifiers', () => {
    const staffMails: Mail[] = [
      signedMail('ops@2earl.com', 'Örnek Banka', 'https://merkez.emanet.dev/onboarding/1'),
      opsAlertMail(
        'ops@2earl.com',
        ['webhook.failed (3)', 'mail.bounced (1)'],
        'https://merkez.emanet.dev/system',
      ),
      auditSealMail(
        'ops@2earl.com',
        { day: '2026-10-15', hash: 'abcdef0123456789abcdef0123456789', events: 420 },
        'https://merkez.emanet.dev/system',
      ),
      archiveOpenedMail(
        'ops@2earl.com',
        { kind: 'file', staffId: 'usr_staff_1', archiveId: 'arc_99', at: 1_760_000_000 },
        'https://merkez.emanet.dev/privacy/archive',
      ),
      lateRequestsMail(
        'ops@2earl.com',
        { late: 2, unanswered: 3, stalled: 1, calls_unrecorded: 4 },
        'https://merkez.emanet.dev/agents',
      ),
      callReplyMail('ops@2earl.com', 'confirmed', 'https://merkez.emanet.dev/agents/1'),
      callReplyMail('ops@2earl.com', 'another_time', 'https://merkez.emanet.dev/agents/1'),
      supportStaffMail(
        'ops@2earl.com',
        { kind: 'partner', fresh: true, category: 'billing' },
        'https://merkez.emanet.dev/support/1',
      ),
      invitationRequestStaffMail(
        'ops@2earl.com',
        'Örnek Varlık A.Ş.',
        'vys',
        'https://merkez.emanet.dev/invitations/requests',
      ),
    ];

    for (const m of staffMails) {
      expect(m.product).toBe('Merkez');
      expect(m.badge).toBeTruthy();
      const outHtml = html(m);
      const outText = text(m);
      expect(outHtml).toContain('Merkez');
      expect(outHtml).toContain(m.badge ?? '');
      expect(outText.length).toBeGreaterThan(20);
    }

    // Verify monospace formatting on audit seal hash and archive IDs
    const sealMail = staffMails[2];
    const archiveMail = staffMails[3];
    expect(sealMail).toBeDefined();
    expect(archiveMail).toBeDefined();
    if (!sealMail || !archiveMail) return;
    const sealHtml = html(sealMail);
    expect(sealHtml).toContain('abcdef0123456789abcdef0123456789');
    expect(sealHtml).toContain('word-break:break-all');
    const archiveHtml = html(archiveMail);
    expect(archiveHtml).toContain('usr_staff_1');
    expect(archiveHtml).toContain('arc_99');
  });
});
