import { auditStatement } from './audit';
/**
 * Emanet's email to companies being onboarded, and to 2earl's staff about them. Cloudflare Email
 * Service (the MAILER binding), from noreply@emanet.dev; replies reach iletisim@emanet.dev, the
 * one address Emanet gives everyone.
 *
 * Plain text and a small HTML version, in the language chosen when the company was invited. No
 * images, no tracking. Links go only to Emanet's own sites. Sending never throws.
 */

export type MailLocale = 'tr' | 'en';
export type MailTone = 'brand' | 'good' | 'warn' | 'alert';

/** A line of a list in an email: a vehicle, an error, a fact. */
export interface MailRow {
  label: string;
  /** Shown as a Turkish number plate. */
  plate?: boolean;
  /** Secondary value: right-aligned on key-value rows, or inline beside a plate. */
  note?: string;
  /** Monospace rendering (for hashes, IDs, or codes). */
  mono?: boolean;
  url?: string;
}

/** A highlighted callout block: a reason, a scheduled time, a security notice, or a key rule. */
export interface MailCallout {
  label?: string;
  text: string;
  tone?: 'neutral' | 'good' | 'warn' | 'alert';
  mono?: boolean;
}

export interface Mail {
  to: string;
  subject: string;
  /** Optional inbox preheader snippet; defaults to the first paragraph. */
  preview?: string;
  /** Visual emphasis for the header accent and badge. */
  tone?: MailTone;
  /** Short category pill shown above the heading (e.g. ONAYLANDI, GÜVENLİK UYARISI). */
  badge?: string;
  paragraphs: string[];
  /** Which app the email speaks for; shown beside the name. */
  product?: 'Kurumsal' | 'Saha' | 'Merkez';
  /** The language of the frame around the text (footer, link hint). Turkish unless said. */
  locale?: MailLocale;
  /** A one-time code, set large. */
  code?: string;
  /** Highlighted callout box rendered between paragraphs and rows/action. */
  callout?: MailCallout;
  rows?: MailRow[];
  action?: { label: string; url: string };
  after?: string[];
}

export type Send = (mail: Mail) => Promise<boolean>;

const SENDER = { email: 'noreply@emanet.dev', name: 'Emanet' };
export const REPLY_TO = 'iletisim@emanet.dev';

/** The apps' palette (2earl Precision UI): petrol for actions, crisp cool ground, 2earl mark colors. */
const INK = '#16212b';
const MUTED = '#5b6875';
const GROUND = '#eef1f4';
const SURFACE = '#f6f8fa';
const LINE = '#d5dbe1';
const ACTION = '#0e4a5a';
const MARK = '#d8421d';
const FONT =
  "'Barlow',-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,'Helvetica Neue',Arial,sans-serif";
const MONO = "ui-monospace,'SF Mono',Menlo,Consolas,monospace";

const TONE_STYLE: Record<
  MailTone,
  { accent: string; badgeBg: string; badgeFg: string; badgeBorder: string }
> = {
  brand: { accent: ACTION, badgeBg: '#e6f1f4', badgeFg: '#0e4a5a', badgeBorder: '#b8d7df' },
  good: { accent: '#147d54', badgeBg: '#e6f4ee', badgeFg: '#0f5c3e', badgeBorder: '#b6dfc9' },
  warn: { accent: '#b45309', badgeBg: '#fef3e2', badgeFg: '#8a3d06', badgeBorder: '#f3d2a2' },
  alert: { accent: '#c8141b', badgeBg: '#fdecec', badgeFg: '#9e1015', badgeBorder: '#f4bcbc' },
};

const CALLOUT_STYLE: Record<
  NonNullable<MailCallout['tone']>,
  { bg: string; border: string; accent: string; labelFg: string }
> = {
  neutral: { bg: SURFACE, border: LINE, accent: ACTION, labelFg: MUTED },
  good: { bg: '#f0faf5', border: '#c4e6d4', accent: '#147d54', labelFg: '#0f5c3e' },
  warn: { bg: '#fff9ef', border: '#f2d9ad', accent: '#b45309', labelFg: '#8a3d06' },
  alert: { bg: '#fef2f2', border: '#f4c4c4', accent: '#c8141b', labelFg: '#9e1015' },
};

const FRAME = {
  tr: {
    about: 'Emanet özel bir hizmettir. Kamu kurumu değildir; icra işlemi yapmaz.',
    privacy: 'Aydınlatma metni',
    contact: 'İletişim',
    link: 'Düğme çalışmazsa bu adresi tarayıcınıza yapıştırın:',
    code: 'Kod',
  },
  en: {
    about:
      'Emanet is a private service. It is not a public authority and carries out no enforcement.',
    privacy: 'Privacy notice',
    contact: 'Contact',
    link: 'If the button doesn’t work, paste this address into your browser:',
    code: 'Code',
  },
} as const;

const esc = (value: string) =>
  value.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const rowText = (row: MailRow) =>
  [row.label, row.note, row.url].filter((part) => part !== undefined && part !== '').join(' · ');

export function text(mail: Mail): string {
  const frame = FRAME[mail.locale ?? 'tr'];
  const calloutLine = mail.callout
    ? mail.callout.label
      ? `${mail.callout.label}: ${mail.callout.text}`
      : mail.callout.text
    : null;
  return [
    ...mail.paragraphs,
    ...(mail.code ? [`${frame.code}: ${mail.code}`] : []),
    ...(calloutLine ? [calloutLine] : []),
    ...(mail.rows?.length ? [mail.rows.map(rowText).join('\n')] : []),
    ...(mail.action ? [`${mail.action.label}: ${mail.action.url}`] : []),
    ...(mail.after ?? []),
    `—\nEmanet · emanet.dev · ${REPLY_TO}\n${frame.about}\n${frame.privacy}: https://emanet.dev/gizlilik`,
  ].join('\n\n');
}

/** Four-colour brand stripe matching 2earl's visual identity. */
function brandStripe(): string {
  const cell = (color: string) =>
    `<td height="4" style="height:4px;line-height:4px;font-size:0;background:${color}">&nbsp;</td>`;
  return (
    '<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse">' +
    `<tr>${cell('#ed1c24')}${cell('#f15a24')}${cell('#f7931e')}${cell('#fbb03b')}</tr></table>`
  );
}

/**
 * The HTML part: tables and inline styles for universal client rendering (Apple Mail, Gmail,
 * Outlook), dark-mode media queries, semantic tone badges, callouts, Turkish plate chips, and
 * key-value tables. Zero remote images, zero tracking.
 */
export function html(mail: Mail): string {
  const locale = mail.locale ?? 'tr';
  const frame = FRAME[locale];
  const tone = TONE_STYLE[mail.tone ?? 'brand'];
  const p = (t: string) =>
    `<p class="fg" style="margin:0 0 15px;font-size:15px;line-height:1.6;color:${INK}">${esc(t)}</p>`;
  const small = (t: string) =>
    `<p class="muted" style="margin:0 0 9px;font-size:13px;line-height:1.55;color:${MUTED}">${esc(t)}</p>`;

  const badge = mail.badge
    ? `<p style="margin:0 0 12px"><span class="badge" style="display:inline-block;padding:4px 10px;border-radius:999px;background:${tone.badgeBg};border:1px solid ${tone.badgeBorder};font-family:${FONT};font-size:11px;font-weight:700;letter-spacing:0.06em;text-transform:uppercase;color:${tone.badgeFg}">${esc(mail.badge)}</span></p>`
    : '';

  const code = mail.code
    ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:6px 0 22px"><tr><td align="center" class="surface rule" style="background:${SURFACE};border:1px solid ${LINE};border-radius:10px;padding:18px 14px;font-family:${MONO};font-size:32px;font-weight:700;letter-spacing:8px;color:${INK}">${esc(mail.code)}</td></tr></table>`
    : '';

  const callout = mail.callout
    ? (() => {
        const cs = CALLOUT_STYLE[mail.callout.tone ?? 'neutral'];
        const labelHtml = mail.callout.label
          ? `<div style="margin:0 0 4px;font-size:11px;font-weight:700;letter-spacing:0.05em;text-transform:uppercase;color:${cs.labelFg}">${esc(mail.callout.label)}</div>`
          : '';
        const textStyle = mail.callout.mono
          ? `font-family:${MONO};font-size:14px;font-weight:600;word-break:break-all;color:${INK}`
          : `font-size:15px;font-weight:600;line-height:1.5;color:${INK}`;
        return `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="margin:6px 0 20px;border-collapse:separate"><tr><td class="callout" style="background:${cs.bg};border:1px solid ${cs.border};border-left:4px solid ${cs.accent};border-radius:8px;padding:14px 16px">${labelHtml}<div class="fg" style="${textStyle}">${esc(mail.callout.text)}</div></td></tr></table>`;
      })()
    : '';

  const rows = mail.rows?.length
    ? `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" class="surface rule" style="margin:6px 0 22px;background:${SURFACE};border:1px solid ${LINE};border-radius:10px;border-collapse:separate;overflow:hidden">${mail.rows
        .map((row, index) => {
          const border = index ? `;border-top:1px solid ${LINE}` : '';
          if (row.plate) {
            const plateSpan = `<span class="plate" style="display:inline-block;border:2px solid ${INK};border-left:10px solid #0b3d91;border-radius:5px;padding:2px 9px;font-family:${MONO};font-size:14px;font-weight:700;letter-spacing:1px;color:${INK};background:#ffffff">${esc(row.label)}</span>`;
            const note = row.note
              ? `<span class="muted" style="font-size:13px;color:${MUTED}"> &nbsp;${esc(row.note)}</span>`
              : '';
            const link = row.url
              ? `<td align="right" style="padding:12px 14px;white-space:nowrap${border}"><a href="${esc(row.url)}" class="link" style="display:inline-block;padding:5px 10px;border-radius:6px;border:1px solid ${LINE};font-size:13px;font-weight:600;color:${ACTION};text-decoration:none;background:#ffffff">${locale === 'tr' ? 'Aç →' : 'Open →'}</a></td>`
              : '';
            return `<tr><td style="padding:12px 14px${border}">${plateSpan}${note}</td>${link}</tr>`;
          }
          // Key-value row (label on left, note value right-aligned) when note is present and no URL.
          if (row.note !== undefined && row.note !== '' && !row.url) {
            const valStyle = row.mono
              ? `font-family:${MONO};font-size:13px;font-weight:600;word-break:break-all;color:${INK}`
              : `font-size:14px;font-weight:700;font-variant-numeric:tabular-nums;color:${INK}`;
            return `<tr><td class="muted" style="padding:11px 14px;font-size:14px;color:${MUTED}${border}">${esc(row.label)}</td><td align="right" class="fg" style="padding:11px 14px;${valStyle}${border}">${esc(row.note)}</td></tr>`;
          }
          const labelStyle = row.mono
            ? `font-family:${MONO};font-size:12px;font-weight:600;word-break:break-all;color:${INK}`
            : `font-size:14px;font-weight:600;color:${INK}`;
          const link = row.url
            ? `<td align="right" style="padding:11px 14px;white-space:nowrap${border}"><a href="${esc(row.url)}" class="link" style="font-size:13px;font-weight:600;color:${ACTION};text-decoration:underline">${locale === 'tr' ? 'Aç' : 'Open'}</a></td>`
            : '';
          return `<tr><td class="fg" style="padding:11px 14px;${labelStyle}${border}">${esc(row.label)}</td>${link}</tr>`;
        })
        .join('')}</table>`
    : '';

  const button = mail.action
    ? `<table role="presentation" cellpadding="0" cellspacing="0" style="margin:8px 0 18px"><tr><td bgcolor="${ACTION}" style="background:${ACTION};border-radius:8px"><a href="${esc(mail.action.url)}" style="display:inline-block;padding:13px 24px;font-family:${FONT};font-size:15px;font-weight:600;color:#ffffff;text-decoration:none;border-radius:8px">${esc(mail.action.label)}</a></td></tr></table><p class="muted" style="margin:0 0 18px;font-size:12px;line-height:1.5;color:${MUTED}">${frame.link}<br><a href="${esc(mail.action.url)}" class="link" style="word-break:break-all;color:${ACTION};text-decoration:underline">${esc(mail.action.url)}</a></p>`
    : '';

  const after = mail.after?.length
    ? `<div class="rule-top" style="border-top:1px solid ${LINE};margin-top:10px;padding-top:16px">${mail.after.map(small).join('')}</div>`
    : '';

  const product = mail.product
    ? `<span class="product-pill" style="display:inline-block;margin-left:8px;vertical-align:middle;padding:2px 8px;border-radius:999px;background:#e4e9ee;font-family:${FONT};font-size:12px;font-weight:600;color:${MUTED}">${mail.product}</span>`
    : '';

  const preheader = mail.preview ?? mail.paragraphs[0] ?? mail.subject;
  const topAccent =
    mail.tone && mail.tone !== 'brand'
      ? `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border-collapse:collapse"><tr><td height="4" style="height:4px;line-height:4px;font-size:0;background:${tone.accent}">&nbsp;</td></tr></table>`
      : brandStripe();

  return (
    `<!doctype html><html lang="${locale}"><head><meta charset="utf-8">` +
    '<meta name="viewport" content="width=device-width,initial-scale=1">' +
    '<meta name="color-scheme" content="light dark"><meta name="supported-color-schemes" content="light dark">' +
    `<title>${esc(mail.subject)}</title>` +
    '<style>' +
    '@media (prefers-color-scheme:dark){' +
    '.bg{background:#0f1419!important}' +
    '.card{background:#182028!important;border-color:#2a3642!important}' +
    '.surface{background:#121920!important;border-color:#2a3642!important}' +
    '.fg{color:#eef2f6!important}' +
    '.muted{color:#9aa8b6!important}' +
    '.link{color:#67c4d6!important}' +
    '.rule,.rule-top{border-color:#2a3642!important}' +
    '.product-pill{background:#23303d!important;color:#c2ced9!important}' +
    '.callout{background:#121920!important;border-color:#2a3642!important}' +
    '.badge{background:#23303d!important;border-color:#334454!important;color:#e4edf5!important}' +
    '.plate{background:#10171f!important;border-color:#d5dbe1!important;color:#eef2f6!important}' +
    '}' +
    '@media (max-width:600px){.card-body{padding:22px 18px 16px!important}}' +
    '</style></head>' +
    `<body class="bg" style="margin:0;padding:0;background:${GROUND};font-family:${FONT};color:${INK};-webkit-text-size-adjust:100%">` +
    `<div style="display:none;max-height:0;overflow:hidden;opacity:0;mso-hide:all">${esc(preheader)}${'&#8199;&#847;'.repeat(40)}</div>` +
    `<table role="presentation" cellpadding="0" cellspacing="0" width="100%" class="bg" style="background:${GROUND}"><tr><td align="center" style="padding:28px 12px 32px">` +
    '<table role="presentation" cellpadding="0" cellspacing="0" width="100%" style="max-width:580px">' +
    '<tr><td style="padding:0 4px 16px"><table role="presentation" cellpadding="0" cellspacing="0"><tr>' +
    `<td valign="middle" style="width:26px;height:26px;background:${MARK};border-radius:7px;font-size:0;line-height:0">&nbsp;</td>` +
    `<td valign="middle" class="fg" style="padding-left:10px;font-family:${FONT};font-size:19px;font-weight:700;letter-spacing:-0.01em;color:${INK}">Emanet${product}</td>` +
    '</tr></table></td></tr>' +
    `<tr><td class="card" style="background:#ffffff;border:1px solid ${LINE};border-radius:12px;overflow:hidden;padding:0">` +
    topAccent +
    `<div class="card-body" style="padding:28px 28px 20px">${badge}<h1 class="fg" style="margin:0 0 16px;font-family:${FONT};font-size:21px;line-height:1.3;font-weight:700;letter-spacing:-0.01em;color:${INK}">${esc(mail.subject)}</h1>${mail.paragraphs.map(p).join('')}${code}${callout}${rows}${button}${after}</div>` +
    '</td></tr>' +
    `<tr><td class="muted" style="padding:18px 4px 0;font-size:12px;line-height:1.65;color:${MUTED}">${frame.about}<br><a href="https://emanet.dev" class="muted" style="color:${MUTED};text-decoration:underline">emanet.dev</a> &nbsp;·&nbsp; <a href="https://emanet.dev/gizlilik" class="muted" style="color:${MUTED};text-decoration:underline">${frame.privacy}</a> &nbsp;·&nbsp; <a href="mailto:${REPLY_TO}" class="muted" style="color:${MUTED};text-decoration:underline">${frame.contact}</a></td></tr>` +
    '</table></td></tr></table></body></html>'
  );
}

/**
 * Keeps track of addresses mail can't reach (Merkez → System shows them): a failure is counted
 * against the address, an accepted email clears it. Never stops a send itself.
 */
async function noteDelivery(db: D1Database, to: string, code: string | null): Promise<void> {
  const address = to.trim().toLowerCase();
  const at = Math.floor(Date.now() / 1000);
  try {
    if (code === null) {
      await db.prepare('DELETE FROM mail_failures WHERE address = ?').bind(address).run();
    } else {
      await db
        .prepare(
          `INSERT INTO mail_failures (address, code, failures, first_at, last_at) VALUES (?, ?, 1, ?, ?)
           ON CONFLICT (address) DO UPDATE SET code = excluded.code, failures = failures + 1,
             last_at = excluded.last_at`,
        )
        .bind(address, code.slice(0, 60), at, at)
        .run();
    }
  } catch {
    // The record is a convenience; the email's own outcome stands.
  }
}

/** Addresses mail couldn't reach, most recent first (Merkez → System). */
export async function mailFailures(
  db: D1Database,
): Promise<
  { address: string; code: string; failures: number; first_at: number; last_at: number }[]
> {
  const { results } = await db
    .prepare(
      'SELECT address, code, failures, first_at, last_at FROM mail_failures ORDER BY last_at DESC LIMIT 200',
    )
    .all<{ address: string; code: string; failures: number; first_at: number; last_at: number }>();
  return results;
}

/** Whether mail to these addresses is being refused: the first that is, or null. */
export async function mailProblem(
  db: D1Database,
  addresses: (string | null)[],
): Promise<{ address: string; code: string; since: number } | null> {
  const wanted = addresses.filter((a): a is string => !!a).map((a) => a.trim().toLowerCase());
  if (wanted.length === 0) return null;
  const row = await db
    .prepare(
      `SELECT address, code, first_at AS since FROM mail_failures
       WHERE address IN (${wanted.map(() => '?').join(', ')}) ORDER BY last_at DESC LIMIT 1`,
    )
    .bind(...wanted)
    .first<{ address: string; code: string; since: number }>();
  return row ?? null;
}

/** Cron: failures nobody saw again for 90 days are forgotten, and the deletion recorded. */
export async function purgeMailFailures(db: D1Database, at: number): Promise<number> {
  const result = await db
    .prepare('DELETE FROM mail_failures WHERE last_at < ?')
    .bind(at - 90 * 86_400)
    .run();
  const n = result.meta.changes;
  if (n > 0) {
    await auditStatement(db, at, 'system', 'retention.mail_failures_purged', 'mail_failures', {
      records: n,
    }).run();
  }
  return n;
}

export function mailer(env: Env): Send {
  return async (mail) => {
    try {
      await env.MAILER.send({
        to: mail.to,
        from: SENDER,
        replyTo: REPLY_TO,
        // A subject is one line whatever went into it (a company's name, say).
        // eslint-disable-next-line no-control-regex
        subject: mail.subject.replace(/[\u0000-\u001f\u007f]+/g, ' ').slice(0, 200),
        text: text(mail),
        html: html(mail),
      });
      await noteDelivery(env.DB, mail.to, null);
      return true;
    } catch (error) {
      const code = (error as { code?: unknown }).code;
      const name = typeof code === 'string' ? code : 'unknown';
      console.error('email failed', name);
      await noteDelivery(env.DB, mail.to, name);
      return false;
    }
  };
}

// ---- Messages ----------------------------------------------------------------------------------

export function invitationMail(
  locale: MailLocale,
  to: string,
  company: string,
  contactName: string,
  url: string,
  expiresAt: number,
  reminder: boolean,
): Mail {
  const until = new Date(expiresAt * 1000).toLocaleDateString(locale === 'tr' ? 'tr-TR' : 'en-GB', {
    timeZone: 'Europe/Istanbul',
    day: 'numeric',
    month: 'long',
    year: 'numeric',
  });
  return locale === 'tr'
    ? {
        to,
        locale: 'tr',
        product: 'Kurumsal',
        tone: reminder ? 'warn' : 'brand',
        badge: reminder ? 'HATIRLATMA' : 'DAVET',
        subject: `${reminder ? 'Hatırlatma: ' : ''}${company} için Emanet daveti`,
        paragraphs: [
          `Sayın ${contactName},`,
          `${company} Emanet’e davet edildi. Emanet, yakalama şerhli araçlarınızı doğrulanmış saha ajanlarıyla bulur, kolluğa bildirir ve yediemine teslim belgelerini size sunar; yalnızca yediemine ulaşan araçlar için ücret ödersiniz.`,
          'Başlamak için bağlantıyı açın, hesabınızla (bu e-posta adresiyle) giriş yapın, kurum bilgilerinizi girin ve sözleşmeyi inceleyip onaylayın.',
        ],
        rows: [
          { label: 'Kurum', note: company },
          { label: 'Son geçerlilik', note: until },
        ],
        action: { label: 'Davete git', url },
        after: [
          `Bağlantı ${until} tarihine kadar geçerlidir ve yalnızca bu e-posta adresiyle giriş yapan hesap için çalışır.`,
          'Bu daveti beklemiyorsanız bu e-postayı dikkate almayın veya yanıtlayarak bize bildirin.',
        ],
      }
    : {
        to,
        locale: 'en',
        product: 'Kurumsal',
        tone: reminder ? 'warn' : 'brand',
        badge: reminder ? 'REMINDER' : 'INVITATION',
        subject: `${reminder ? 'Reminder: ' : ''}Emanet invitation for ${company}`,
        paragraphs: [
          `Dear ${contactName},`,
          `${company} is invited to Emanet. Emanet finds your vehicles that carry seizure orders with verified field agents, reports them to the police and gives you the custodian’s documents; you pay only for vehicles that reach custody.`,
          'To start, open the link, sign in with your account (with this email address), enter your company’s details, and review and accept the agreement.',
        ],
        rows: [
          { label: 'Company', note: company },
          { label: 'Valid until', note: until },
        ],
        action: { label: 'Open the invitation', url },
        after: [
          `The link works until ${until}, and only for an account that signs in with this address.`,
          'If you didn’t expect this invitation, ignore this email or reply to tell us.',
        ],
      };
}

export function approvedMail(locale: MailLocale, to: string, company: string, url: string): Mail {
  return locale === 'tr'
    ? {
        to,
        locale: 'tr',
        product: 'Kurumsal',
        tone: 'good',
        badge: 'HESAP ETKİN',
        subject: `${company} Emanet’te etkin`,
        paragraphs: [
          `${company} için Emanet hesabı onaylandı. Artık araçlarınızı form, CSV veya API ile ekleyebilir, ekip arkadaşlarınızı davet edebilir ve bildirim adreslerinizi tanımlayabilirsiniz.`,
        ],
        rows: [
          { label: 'Araç ekleme', note: 'Form, CSV veya REST API' },
          { label: 'Bildirimler', note: 'E-posta ve imzalı webhook’lar' },
        ],
        action: { label: 'Emanet Kurumsal’a git', url },
        after: ['Sorularınız için bu e-postayı yanıtlayabilirsiniz.'],
      }
    : {
        to,
        locale: 'en',
        product: 'Kurumsal',
        tone: 'good',
        badge: 'ACCOUNT ACTIVE',
        subject: `${company} is active on Emanet`,
        paragraphs: [
          `Emanet is now active for ${company}. You can add your vehicles by form, CSV or API, invite your colleagues and set up your webhooks.`,
        ],
        rows: [
          { label: 'Add vehicles', note: 'Form, CSV or REST API' },
          { label: 'Notifications', note: 'Email and signed webhooks' },
        ],
        action: { label: 'Go to Emanet Kurumsal', url },
        after: ['Reply to this email with any questions.'],
      };
}

export function rejectedMail(
  locale: MailLocale,
  to: string,
  company: string,
  reason: string,
): Mail {
  return locale === 'tr'
    ? {
        to,
        locale: 'tr',
        product: 'Kurumsal',
        tone: 'alert',
        badge: 'BAŞVURU SONUCU',
        subject: `${company} için Emanet başvurusu`,
        paragraphs: [`${company} için Emanet başvurusunu şu anda onaylayamıyoruz.`],
        callout: { label: 'Gerekçe', text: reason, tone: 'alert' },
        after: ['Sorularınız için bu e-postayı yanıtlayabilirsiniz.'],
      }
    : {
        to,
        locale: 'en',
        product: 'Kurumsal',
        tone: 'alert',
        badge: 'APPLICATION DECISION',
        subject: `Emanet application for ${company}`,
        paragraphs: [`We can’t approve the Emanet application for ${company} at the moment.`],
        callout: { label: 'Reason', text: reason, tone: 'alert' },
        after: ['Reply to this email with any questions.'],
      };
}

/** To the signer: what they accepted, so they have their own record of it. */
export function receiptMail(
  locale: MailLocale,
  to: string,
  company: string,
  version: string,
  sha256: string,
  url: string,
): Mail {
  return locale === 'tr'
    ? {
        to,
        locale: 'tr',
        product: 'Kurumsal',
        tone: 'good',
        badge: 'SÖZLEŞME KAYDI',
        subject: `${company}: Emanet sözleşmesi onaylandı`,
        paragraphs: [
          `${company} adına Emanet Hizmet Sözleşmesi’ni onayladınız. Emanet kurum bilgilerinizi ve belgelerinizi inceleyip hesabınızı etkinleştirdiğinde size yeniden yazacağız.`,
        ],
        rows: [
          { label: 'Sözleşme sürümü', note: version },
          { label: 'SHA-256 özeti', note: sha256, mono: true },
        ],
        action: { label: 'Onaylanan metni gör', url },
        after: ['Bu onayı siz vermediyseniz hemen bu e-postayı yanıtlayın.'],
      }
    : {
        to,
        locale: 'en',
        product: 'Kurumsal',
        tone: 'good',
        badge: 'AGREEMENT RECORD',
        subject: `${company}: Emanet agreement accepted`,
        paragraphs: [
          `You accepted the Emanet service agreement for ${company}. We’ll write again once Emanet has checked your details and documents and activated your account.`,
        ],
        rows: [
          { label: 'Agreement version', note: version },
          { label: 'SHA-256 digest', note: sha256, mono: true },
        ],
        action: { label: 'See the accepted text', url },
        after: ['If you didn’t give this acceptance, reply to this email at once.'],
      };
}

/** Staff sent a signed onboarding back for changes; the earlier acceptance no longer counts. */
export function returnedMail(
  locale: MailLocale,
  to: string,
  company: string,
  reason: string,
  url: string,
): Mail {
  return locale === 'tr'
    ? {
        to,
        locale: 'tr',
        product: 'Kurumsal',
        tone: 'warn',
        badge: 'DÜZELTME GEREKİYOR',
        subject: `${company}: Emanet başvurusunda düzeltme gerekiyor`,
        paragraphs: [
          `${company} için Emanet başvurusunda bir düzeltme gerekiyor.`,
          'Bilgileri düzelttikten sonra sözleşmeyi yeniden onaylamanız gerekir; önceki onay geçersiz sayılmıştır.',
        ],
        callout: { label: 'İstenen düzeltme', text: reason, tone: 'warn' },
        action: { label: 'Başvuruya git', url },
      }
    : {
        to,
        locale: 'en',
        product: 'Kurumsal',
        tone: 'warn',
        badge: 'CHANGES REQUESTED',
        subject: `${company}: your Emanet application needs a change`,
        paragraphs: [
          `Your Emanet application for ${company} needs a change.`,
          'Once you’ve made it, accept the agreement again; the earlier acceptance no longer counts.',
        ],
        callout: { label: 'Requested change', text: reason, tone: 'warn' },
        action: { label: 'Open the application', url },
      };
}

const turkeyDay = (unix: number, locale: MailLocale) =>
  new Date(unix * 1000).toLocaleDateString(locale === 'tr' ? 'tr-TR' : 'en-GB', {
    timeZone: 'Europe/Istanbul',
    day: 'numeric',
    month: 'long',
  });

/** To a company waiting on the agreement: 2earl's details are in, it can be accepted now. */
export function agreementReadyMail(
  locale: MailLocale,
  to: string,
  company: string,
  url: string,
): Mail {
  return locale === 'tr'
    ? {
        to,
        locale: 'tr',
        product: 'Kurumsal',
        tone: 'brand',
        badge: 'ONAYA HAZIR',
        subject: `${company}: Emanet sözleşmesi onaya hazır`,
        paragraphs: [
          'Emanet sözleşmedeki kendi bilgilerini tamamladı. Emanet Hizmet Sözleşmesi’ni artık okuyup onaylayabilirsiniz.',
        ],
        action: { label: 'Sözleşmeye git', url },
      }
    : {
        to,
        locale: 'en',
        product: 'Kurumsal',
        tone: 'brand',
        badge: 'READY TO ACCEPT',
        subject: `${company}: the Emanet agreement is ready to accept`,
        paragraphs: [
          'Emanet has completed its own details in the agreement. You can read and accept the Emanet service agreement now.',
        ],
        action: { label: 'Open the agreement', url },
      };
}

/** To a company's operations contact: one of its webhooks was switched off after failing. */
export function webhookDisabledMail(
  locale: MailLocale,
  to: string,
  company: string,
  host: string,
  url: string,
): Mail {
  return locale === 'tr'
    ? {
        to,
        locale: 'tr',
        product: 'Kurumsal',
        tone: 'alert',
        badge: 'WEBHOOK KAPATILDI',
        subject: `${company}: Emanet webhook’u kapatıldı`,
        paragraphs: [
          `${host} adresindeki webhook’unuz art arda başarısız olduğu için kapatıldı. Yeni olaylar bu adrese gönderilmiyor.`,
          'Adresinizin yanıt verdiğini kontrol edin, ardından webhook’u Emanet Kurumsal’dan yeniden açın.',
        ],
        callout: {
          label: 'Yedek API erişimi',
          text: 'GET /api/v1/events',
          tone: 'warn',
          mono: true,
        },
        action: { label: 'Webhook’ları aç', url },
      }
    : {
        to,
        locale: 'en',
        product: 'Kurumsal',
        tone: 'alert',
        badge: 'WEBHOOK DISABLED',
        subject: `${company}: an Emanet webhook was switched off`,
        paragraphs: [
          `Your webhook at ${host} failed repeatedly and was switched off. New events are not being sent to it.`,
          'Check that your endpoint answers, then switch the webhook back on in Emanet Kurumsal.',
        ],
        callout: {
          label: 'Fallback API access',
          text: 'GET /api/v1/events',
          tone: 'warn',
          mono: true,
        },
        action: { label: 'Open webhooks', url },
      };
}

/** To 2earl's staff: a company accepted the agreement and waits for approval. */
export function signedMail(to: string, company: string, url: string): Mail {
  return {
    to,
    locale: 'tr',
    product: 'Merkez',
    tone: 'brand',
    badge: 'ONAY BEKLİYOR',
    subject: `Emanet: ${company} sözleşmeyi onayladı`,
    paragraphs: [
      `${company} Emanet Hizmet Sözleşmesi’ni onayladı. Bilgilerini ve belgelerini kontrol edin, ardından Emanet Merkez’de onaylayın, düzeltme isteyin ya da reddedin.`,
    ],
    action: { label: 'Emanet Merkez’de aç', url },
  };
}

const NOTICE_WHY = {
  tr: 'Bu bildirimleri kurumunuzun operasyon iletişim adresi olarak alıyorsunuz. Kapatmak için bu e-postayı yanıtlayın.',
  en: 'You get these notices as your company’s operations contact. Reply to this email to turn them off.',
} as const;

/** To a partner's operations contact: vehicles that reached custody. */
export function deliveredMail(
  locale: MailLocale,
  to: string,
  company: string,
  vehicles: { plate: string; ref: string; url: string }[],
): Mail {
  const one = vehicles.length === 1;
  const more = vehicles.length > 20 ? vehicles.length - 20 : 0;
  const rows: MailRow[] = vehicles
    .slice(0, 20)
    .map((v) => ({ label: v.plate, plate: true, note: v.ref, url: v.url }));
  return locale === 'tr'
    ? {
        to,
        locale,
        product: 'Kurumsal',
        tone: 'good',
        badge: 'YEDİEMİNE TESLİM',
        subject: one
          ? `${company}: ${vehicles[0]?.plate ?? ''} yedieminde`
          : `${company}: ${String(vehicles.length)} araç yedieminde`,
        paragraphs: [
          one
            ? 'Aşağıdaki araç kolluk tarafından yakalanarak yediemine teslim edildi. Teslim belgeleri dosyada.'
            : `${String(vehicles.length)} araç kolluk tarafından yakalanarak yediemine teslim edildi. Teslim belgeleri dosyalarda.`,
        ],
        rows,
        after: [...(more ? [`ve ${String(more)} araç daha.`] : []), NOTICE_WHY.tr],
      }
    : {
        to,
        locale,
        product: 'Kurumsal',
        tone: 'good',
        badge: 'IN CUSTODY',
        subject: one
          ? `${company}: ${vehicles[0]?.plate ?? ''} is in custody`
          : `${company}: ${String(vehicles.length)} vehicles in custody`,
        paragraphs: [
          one
            ? 'The police seized this vehicle and delivered it to a custodian car park. The documents are on the case.'
            : `The police seized ${String(vehicles.length)} vehicles and delivered them to a custodian car park. The documents are on the cases.`,
        ],
        rows,
        after: [...(more ? [`and ${String(more)} more.`] : []), NOTICE_WHY.en],
      };
}

/** Last month's numbers for one partner, as the monthly report mail shows them. */
export interface MonthSummary {
  month: string; // YYYY-MM
  added: number;
  delivered: number;
  withdrawn: number;
  expired: number;
  fees_kurus: number;
  /** Average days from adding a case to custody, for those delivered. */
  days_to_custody: number | null;
  open_now: number;
  /** Of the open cases, those marked as standing: they never expire, so only a withdrawal ends them. */
  standing_open: number;
}

const lira = (kurus: number, locale: MailLocale) =>
  `${(kurus / 100).toLocaleString(locale === 'tr' ? 'tr-TR' : 'en-GB', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  })} TL`;

const monthName = (month: string, locale: MailLocale) =>
  new Date(`${month}-15T12:00:00Z`).toLocaleDateString(locale === 'tr' ? 'tr-TR' : 'en-GB', {
    timeZone: 'Europe/Istanbul',
    month: 'long',
    year: 'numeric',
  });

/**
 * To a partner's operations contact on the 1st: last month in numbers, with the cost per vehicle
 * recovered. Fees are what Emanet billed for deliveries in that month, before VAT.
 */
export function monthlyReportMail(
  locale: MailLocale,
  to: string,
  company: string,
  m: MonthSummary,
  url: string,
): Mail {
  const tr = locale === 'tr';
  const perVehicle = m.delivered > 0 ? lira(Math.round(m.fees_kurus / m.delivered), locale) : '—';
  const days =
    m.days_to_custody === null ? '—' : m.days_to_custody.toFixed(1).replace('.', tr ? ',' : '.');
  const name = monthName(m.month, locale);
  const rows: MailRow[] = tr
    ? [
        { label: 'Yediemine teslim edilen araç', note: String(m.delivered) },
        { label: 'Ücret (KDV hariç)', note: lira(m.fees_kurus, locale) },
        { label: 'Araç başına maliyet', note: perVehicle },
        { label: 'Teslime kadar ortalama gün', note: days },
        { label: 'Eklenen dosya', note: String(m.added) },
        {
          label: 'Geri çekilen / süresi dolan',
          note: `${String(m.withdrawn)} / ${String(m.expired)}`,
        },
        { label: 'Şu an açık dosya', note: String(m.open_now) },
        ...(m.standing_open > 0
          ? [{ label: 'Bunlardan süresi dolmayan', note: String(m.standing_open) }]
          : []),
      ]
    : [
        { label: 'Vehicles delivered to custody', note: String(m.delivered) },
        { label: 'Fees (before VAT)', note: lira(m.fees_kurus, locale) },
        { label: 'Cost per vehicle', note: perVehicle },
        { label: 'Average days to custody', note: days },
        { label: 'Cases added', note: String(m.added) },
        { label: 'Withdrawn / expired', note: `${String(m.withdrawn)} / ${String(m.expired)}` },
        { label: 'Open now', note: String(m.open_now) },
        ...(m.standing_open > 0
          ? [{ label: 'Of which standing (no expiry)', note: String(m.standing_open) }]
          : []),
      ];
  return tr
    ? {
        to,
        locale,
        product: 'Kurumsal',
        tone: 'brand',
        badge: 'AYLIK RAPOR',
        subject: `${company}: ${name} raporu`,
        paragraphs: [`${name} ayında Emanet’te dosyalarınız:`],
        rows,
        action: { label: 'Raporları aç', url },
        after: [
          'Ücret, o ay teslim edilen araçlar için kesilen hizmet bedelidir; fatura dosyalarda.',
          ...(m.standing_open > 0
            ? [
                'Süresi dolmayan dosyalar kendiliğinden kapanmaz. Borç kapanır veya şerh kalkarsa dosyayı 24 saat içinde geri çekin; listesi Raporlar’da.',
              ]
            : []),
          NOTICE_WHY.tr,
        ],
      }
    : {
        to,
        locale,
        product: 'Kurumsal',
        tone: 'brand',
        badge: 'MONTHLY REPORT',
        subject: `${company}: report for ${name}`,
        paragraphs: [`Your cases on Emanet in ${name}:`],
        rows,
        action: { label: 'Open reports', url },
        after: [
          'Fees are the service fees for vehicles delivered that month; the invoices are on the cases.',
          ...(m.standing_open > 0
            ? [
                'Standing cases never close by themselves. When a debt is settled or the order lifted, withdraw the case within 24 hours; the list is under Reports.',
              ]
            : []),
          NOTICE_WHY.en,
        ],
      };
}

/** To a partner's operations contact: cases that expire soon unless confirmed. */
export function expiringMail(
  locale: MailLocale,
  to: string,
  company: string,
  count: number,
  first: number,
  url: string,
  days = 3,
): Mail {
  const firstDay = turkeyDay(first, locale);
  return locale === 'tr'
    ? {
        to,
        locale,
        product: 'Kurumsal',
        tone: 'warn',
        badge: 'SÜRE UYARISI',
        subject: `${company}: ${String(count)} dosyanın süresi doluyor`,
        paragraphs: [
          `${String(count)} dosyanın süresi ${String(days)} gün içinde doluyor; ilki ${firstDay}. Süresi dolan dosyada saha görevlileri aramayı bırakır.`,
          'Yakalama şerhi hâlâ geçerli olanları Genel bakış sayfasında tek seferde onaylayabilirsiniz.',
        ],
        rows: [
          { label: 'Süresi dolacak dosya', note: String(count) },
          { label: 'İlk bitiş tarihi', note: firstDay },
        ],
        action: { label: 'Dosyaları onayla', url },
        after: [NOTICE_WHY.tr],
      }
    : {
        to,
        locale,
        product: 'Kurumsal',
        tone: 'warn',
        badge: 'EXPIRING SOON',
        subject: `${company}: ${String(count)} cases are about to expire`,
        paragraphs: [
          `${String(count)} cases expire within ${String(days)} days, the first on ${firstDay}. Agents stop looking when a case expires.`,
          'Confirm the ones whose seizure order still stands, all at once, on the Overview page.',
        ],
        rows: [
          { label: 'Cases expiring', note: String(count) },
          { label: 'First expiry date', note: firstDay },
        ],
        action: { label: 'Confirm cases', url },
        after: [NOTICE_WHY.en],
      };
}

// ---- To agents ----------------------------------------------------------------------------------

/** To an agent: the code that proves this address is theirs. */
export function emailCodeMail(locale: MailLocale, to: string, code: string, minutes = 15): Mail {
  return locale === 'tr'
    ? {
        to,
        locale,
        product: 'Saha',
        tone: 'brand',
        badge: 'DOĞRULAMA KODU',
        subject: `Emanet Saha doğrulama kodunuz: ${code}`,
        paragraphs: ['Emanet Saha başvurunuz için e-posta adresinizi bu kodla doğrulayın.'],
        code,
        after: [
          `Kod ${String(minutes)} dakika geçerlidir. Bu isteği siz yapmadıysanız bu e-postayı yok sayabilirsiniz.`,
        ],
      }
    : {
        to,
        locale,
        product: 'Saha',
        tone: 'brand',
        badge: 'VERIFICATION CODE',
        subject: `Your Emanet Saha code: ${code}`,
        paragraphs: ['Confirm your email address for your Emanet Saha application with this code.'],
        code,
        after: [
          `The code is valid for ${String(minutes)} minutes. If you didn’t ask for it, ignore this email.`,
        ],
      };
}

export type AgentNotice =
  | { kind: 'received'; days: number }
  /** Staff propose a time for the video call; the applicant confirms it or asks for another. */
  | { kind: 'call_booked'; at: number; rebooked: boolean; reminder?: boolean }
  /** A few hours before a confirmed call. */
  | { kind: 'call_reminder'; at: number }
  | { kind: 'approved' }
  | { kind: 'returned'; reason: string }
  | { kind: 'suspended'; reason: string }
  | { kind: 'banned'; reason: string }
  | { kind: 'reinstated' }
  | { kind: 'delivery_accepted'; plate: string | null }
  | { kind: 'delivery_refused'; plate: string | null; reason: string; strikes: number | null }
  | {
      kind: 'payout_sent';
      payoutId?: string | null;
      documentKind?: 'gider_pusulasi' | 'e_smm' | 'e_fatura' | null;
      documentNo?: string | null;
      netKurus?: number | null;
    }
  | {
      kind: 'gider_pusulasi_ready';
      payoutId: string;
      documentNo: string;
      grossKurus: number;
      withholdingKurus: number;
      netKurus: number;
      plate: string | null;
    }
  | {
      kind: 'payout_document_needed';
      payoutId: string;
      documentKind: 'e_fatura' | 'e_smm';
      taxClass: 'commercial' | 'professional' | 'company' | null;
      netKurus: number;
      plate: string | null;
    }
  /** Staff ask for details or documents: one line per thing asked, in staff's words. */
  | { kind: 'requested'; items: string[]; days: number }
  /** A request is nearly out of time. */
  | { kind: 'request_reminder'; items: string[]; days: number }
  | { kind: 'erasure_received'; days: number }
  | { kind: 'erasure_done'; years: number }
  | { kind: 'erasure_refused'; reason: string }
  /** Security notices: always sent, whatever the agent_mail setting. */
  | { kind: 'iban_changed'; masked: string }
  /** A change of IBAN (masked) or way of being paid was asked for, then decided by staff. */
  | { kind: 'payout_change_requested'; iban: string | null; tax: boolean }
  | {
      kind: 'payout_change_decided';
      approved: boolean;
      iban: string | null;
      tax: boolean;
      reason: string | null;
    }
  | { kind: 'email_changed'; masked: string };

const AGENT_WHY = {
  tr: 'Bu e-postayı Emanet Saha hesabınızla ilgili bir karar verildiği için alıyorsunuz. Sorularınız için bu e-postayı yanıtlayın.',
  en: 'You get this email because a decision was made on your Emanet Saha account. Reply to this email with any question.',
} as const;

/** To an agent: what was decided about their application, a delivery or a payout. Never why in more words than staff wrote. */
export function agentMail(locale: MailLocale, to: string, notice: AgentNotice, saha: string): Mail {
  const tr = locale === 'tr';
  const base = { to, locale, product: 'Saha' as const, after: [AGENT_WHY[locale]] };
  const plate = (value: string | null): MailRow[] => (value ? [{ label: value, plate: true }] : []);
  switch (notice.kind) {
    case 'received':
      return {
        ...base,
        tone: 'brand',
        badge: tr ? 'BAŞVURU ALINDI' : 'APPLICATION RECEIVED',
        subject: tr ? 'Emanet Saha başvurunuz alındı' : 'We have your Emanet Saha application',
        preview: tr
          ? `Belgeleriniz doğrulandıktan sonra ${String(notice.days)} gün içinde görüntülü görüşme saati öneririz.`
          : `We will propose a video call time within ${String(notice.days)} days after verifying your documents.`,
        paragraphs: tr
          ? [
              'Başvurunuz bize ulaştı. Önce e-Devlet belgelerinizi doğrularız; ardından kısa bir görüntülü görüşme için size bir saat öneririz.',
              `Saat önerimiz ${String(notice.days)} gün içinde e-postanıza ve Emanet Saha’ya gelir. O zamana kadar bir şey yapmanız gerekmez.`,
            ]
          : [
              'Your application has reached us. First we verify your e-Devlet documents; then we propose a time for a short video call.',
              `Our proposal reaches your email and Emanet Saha within ${String(notice.days)} days. There is nothing you need to do until then.`,
            ],
        action: { label: tr ? 'Başvurumu gör' : 'See my application', url: `${saha}/status` },
      };
    case 'call_booked': {
      const when = callTime(notice.at, locale);
      return {
        ...base,
        tone: notice.reminder ? 'warn' : 'brand',
        badge: notice.reminder
          ? tr
            ? 'HATIRLATMA'
            : 'REMINDER'
          : tr
            ? 'GÖRÜNTÜLÜ GÖRÜŞME'
            : 'VIDEO CALL',
        subject: notice.reminder
          ? tr
            ? `Görüşme saatini yanıtlamanızı bekliyoruz: ${when}`
            : `Please answer the proposed call time: ${when}`
          : tr
            ? `Emanet Saha görüntülü görüşmeniz: ${when}`
            : `Your Emanet Saha video call: ${when}`,
        preview: tr
          ? `Önerilen görüşme saati: ${when}. Emanet Saha’dan onaylayın veya başka bir saat isteyin.`
          : `Proposed call time: ${when}. Confirm it or request another time in Emanet Saha.`,
        paragraphs: tr
          ? [
              notice.reminder
                ? 'Önerdiğimiz görüşme saatini henüz yanıtlamadınız:'
                : notice.rebooked
                  ? 'Görüntülü görüşmeniz için yeni bir saat önerdik:'
                  : 'Belgeleriniz doğrulandı. Görüntülü görüşmeniz için bir saat önerdik:',
              'Uygunsa Emanet Saha’da onaylayın; uymuyorsa size uyan zamanı yazarak başka bir saat isteyin. Görüşmede T.C. kimlik kartınızı ve bankanızın uygulamasını hazır bulundurun.',
            ]
          : [
              notice.reminder
                ? 'You haven’t answered the time we proposed yet:'
                : notice.rebooked
                  ? 'We have proposed a new time for your video call:'
                  : 'Your documents are verified. We have proposed a time for your video call:',
              'If it suits you, confirm it in Emanet Saha; if not, ask for another time and say when suits you. Have your Turkish ID card and your bank’s app ready for the call.',
            ],
        callout: {
          label: tr ? 'Önerilen görüşme saati' : 'Proposed call time',
          text: when,
          tone: notice.reminder ? 'warn' : 'neutral',
        },
        action: { label: tr ? 'Saati yanıtla' : 'Answer the time', url: `${saha}/status` },
      };
    }
    case 'call_reminder': {
      const when = callTime(notice.at, locale);
      return {
        ...base,
        tone: 'warn',
        badge: tr ? 'HATIRLATMA' : 'REMINDER',
        subject: tr
          ? `Hatırlatma: görüntülü görüşmeniz ${when}`
          : `Reminder: your video call ${when}`,
        preview: tr
          ? `Onayladığınız görüntülü görüşme yaklaşıyor: ${when}.`
          : `Your confirmed video call is coming up: ${when}.`,
        paragraphs: tr
          ? [
              'Onayladığınız görüntülü görüşme yaklaşıyor:',
              'T.C. kimlik kartınızı ve bankanızın uygulamasını hazır bulundurun; sessiz, aydınlık bir yerde olun. Bu saat artık uymuyorsa Emanet Saha’dan başka bir saat isteyin.',
            ]
          : [
              'The video call you confirmed is coming up:',
              'Have your Turkish ID card and your bank’s app ready, in a quiet, well-lit place. If the time no longer suits you, ask for another in Emanet Saha.',
            ],
        callout: {
          label: tr ? 'Görüşme saati' : 'Call time',
          text: when,
          tone: 'warn',
        },
        action: { label: tr ? 'Başvurumu gör' : 'See my application', url: `${saha}/status` },
      };
    }
    case 'approved':
      return {
        ...base,
        tone: 'good',
        badge: tr ? 'HESAP ETKİN' : 'ACCOUNT ACTIVE',
        subject: tr ? 'Emanet Saha hesabınız etkin' : 'Your Emanet Saha account is active',
        preview: tr
          ? 'Kimliğiniz doğrulandı. Artık şehrinizdeki araçları görebilir ve üstlenebilirsiniz.'
          : 'Your identity is confirmed. You can now see and claim vehicles in your city.',
        paragraphs: tr
          ? [
              'Kimliğiniz doğrulandı ve hesabınız etkinleştirildi. Artık şehrinizdeki araçları görebilir ve üstlenebilirsiniz.',
            ]
          : [
              'Your identity is confirmed and your account is active. You can now see and claim vehicles in your city.',
            ],
        callout: {
          label: tr ? 'Temel kural' : 'Core rule',
          text: tr
            ? 'Kural değişmez: araca dokunmazsınız, kimseyle borç konuşmazsınız; aracı görünce fotoğraflar ve 112’yi ararsınız.'
            : 'The rule doesn’t change: you never touch the vehicle or discuss the debt; when you see it, you photograph it and call 112.',
          tone: 'good',
        },
        action: { label: tr ? 'Araçları gör' : 'See vehicles', url: `${saha}/` },
      };
    case 'returned':
      return {
        ...base,
        tone: 'warn',
        badge: tr ? 'DÜZELTME GEREKİYOR' : 'CHANGES REQUESTED',
        subject: tr
          ? 'Emanet Saha başvurunuzda düzeltme gerekiyor'
          : 'Your Emanet Saha application needs a change',
        preview: tr
          ? 'Başvurunuzda devam edebilmemiz için küçük bir düzeltme gerekiyor.'
          : 'Your application needs a change before we can continue.',
        paragraphs: tr
          ? [
              'Başvurunuzu inceledik; devam edebilmemiz için bir düzeltme gerekiyor:',
              'Bilgilerinizi düzeltip başvurunuzu yeniden gönderebilirsiniz.',
            ]
          : [
              'We looked at your application and need one thing changed before we can go on:',
              'Correct your details and send the application again.',
            ],
        callout: {
          label: tr ? 'İstenen düzeltme' : 'Requested change',
          text: notice.reason,
          tone: 'warn',
        },
        action: {
          label: tr ? 'Başvuruyu düzelt' : 'Correct the application',
          url: `${saha}/apply`,
        },
      };
    case 'suspended':
    case 'banned': {
      const banned = notice.kind === 'banned';
      return {
        ...base,
        tone: 'alert',
        badge: banned
          ? tr
            ? 'HESAP KAPATILDI'
            : 'ACCOUNT CLOSED'
          : tr
            ? 'HESAP ASKIYA ALINDI'
            : 'ACCOUNT SUSPENDED',
        subject: tr
          ? banned
            ? 'Emanet Saha hesabınız kapatıldı'
            : 'Emanet Saha hesabınız askıya alındı'
          : banned
            ? 'Your Emanet Saha account was closed'
            : 'Your Emanet Saha account was suspended',
        preview: tr
          ? banned
            ? 'Emanet Saha hesabınız kapatıldı. Onaylanmış teslimlerinizin ödemesi bundan etkilenmez.'
            : 'Emanet Saha hesabınız askıya alındı. Onaylanmış teslimlerinizin ödemesi bundan etkilenmez.'
          : banned
            ? 'Your Emanet Saha account was closed. Payment for confirmed deliveries is not affected.'
            : 'Your Emanet Saha account was suspended. Payment for confirmed deliveries is not affected.',
        paragraphs: tr
          ? [
              banned
                ? 'Emanet Saha hesabınız kapatıldı. Yeni araç üstlenemezsiniz; üstlendiğiniz araçlar bırakıldı.'
                : 'Emanet Saha hesabınız askıya alındı. Bu sürede araç üstlenemezsiniz; üstlendiğiniz araçlar bırakıldı.',
              'Onaylanmış teslimlerinizin ödemesi bundan etkilenmez. Karara itiraz etmek için bu e-postayı yanıtlayın.',
            ]
          : [
              banned
                ? 'Your Emanet Saha account was closed. You can’t claim vehicles, and the ones you held were released.'
                : 'Your Emanet Saha account was suspended. Meanwhile you can’t claim vehicles, and the ones you held were released.',
              'Payment for deliveries already confirmed is not affected. To object, reply to this email.',
            ],
        callout: {
          label: tr ? 'Gerekçe' : 'Reason',
          text: notice.reason,
          tone: 'alert',
        },
      };
    }
    case 'reinstated':
      return {
        ...base,
        tone: 'good',
        badge: tr ? 'HESAP ETKİN' : 'ACCOUNT ACTIVE',
        subject: tr
          ? 'Emanet Saha hesabınız yeniden etkin'
          : 'Your Emanet Saha account is active again',
        preview: tr
          ? 'Hesabınız yeniden etkinleştirildi. Araçları görebilir ve üstlenebilirsiniz.'
          : 'Your account is active again. You can see and claim vehicles.',
        paragraphs: tr
          ? ['Hesabınız yeniden etkinleştirildi. Araçları görebilir ve üstlenebilirsiniz.']
          : ['Your account is active again. You can see and claim vehicles.'],
        action: { label: tr ? 'Araçları gör' : 'See vehicles', url: `${saha}/` },
      };
    case 'delivery_accepted':
      return {
        ...base,
        tone: 'good',
        badge: tr ? 'TESLİM ONAYLANDI' : 'DELIVERY CONFIRMED',
        subject: tr ? 'Tesliminiz onaylandı' : 'Your delivery was confirmed',
        preview: tr
          ? 'Bildirdiğiniz teslim onaylandı. Ödemeniz hazırlanıyor.'
          : 'Your reported delivery was confirmed. Your payment is being prepared.',
        paragraphs: tr
          ? [
              'Bildirdiğiniz teslim incelendi ve onaylandı. Ödemeniz hazırlanıyor; durumunu Kazançlar sayfasında görebilirsiniz.',
            ]
          : [
              'The delivery you reported was checked and confirmed. Your payment is being prepared; follow it on the Earnings page.',
            ],
        rows: plate(notice.plate),
        action: { label: tr ? 'Kazançlarım' : 'My earnings', url: `${saha}/earnings` },
      };
    case 'delivery_refused':
      return {
        ...base,
        tone: 'warn',
        badge: tr ? 'TESLİM ONAYLANMADI' : 'DELIVERY NOT CONFIRMED',
        subject: tr ? 'Tesliminiz onaylanmadı' : 'Your delivery was not confirmed',
        preview: tr
          ? 'Bildirdiğiniz teslim onaylanmadı. Gerekçeyi aşağıda görebilirsiniz.'
          : 'Your reported delivery was not confirmed. See the reason below.',
        paragraphs: tr
          ? [
              'Bildirdiğiniz teslim incelendi ve onaylanmadı. Bu teslim için ödeme yapılmayacak.',
              ...(notice.strikes !== null
                ? [
                    `Bu bildirim hesabınıza bir ihtar olarak işlendi (toplam ${String(notice.strikes)}). İhtarlar hesabın askıya alınmasına yol açabilir.`,
                  ]
                : []),
              'Kararın yanlış olduğunu düşünüyorsanız bu e-postayı yanıtlayın.',
            ]
          : [
              'The delivery you reported was checked and not confirmed. There will be no payment for it.',
              ...(notice.strikes !== null
                ? [
                    `This report was recorded as a strike on your account (${String(notice.strikes)} in total). Strikes can lead to suspension.`,
                  ]
                : []),
              'If you think the decision is wrong, reply to this email.',
            ],
        callout: {
          label: tr ? 'Gerekçe' : 'Reason',
          text: notice.reason,
          tone: 'warn',
        },
        rows: plate(notice.plate),
      };
    case 'payout_sent': {
      const hasGp =
        notice.documentKind === 'gider_pusulasi' &&
        Boolean(notice.documentNo) &&
        Boolean(notice.payoutId);
      const rows: MailRow[] = [];
      if (typeof notice.netKurus === 'number' && notice.netKurus > 0) {
        rows.push({
          label: tr ? 'Gönderilen net tutar' : 'Net amount sent',
          note: lira(notice.netKurus, locale),
        });
      }
      if (hasGp && notice.documentNo) {
        rows.push(
          { label: tr ? 'Vergi belgesi' : 'Tax document', note: 'Gider pusulası (VUK 234)' },
          { label: tr ? 'Belge numarası' : 'Document number', note: notice.documentNo, mono: true },
        );
      }
      return {
        ...base,
        tone: 'good',
        badge: tr ? 'ÖDEME GÖNDERİLDİ' : 'PAYMENT SENT',
        subject: hasGp
          ? tr
            ? `Ödemeniz gönderildi ve gider pusulanız hazır (${notice.documentNo ?? ''})`
            : `Your payment was sent and your gider pusulası is ready (${notice.documentNo ?? ''})`
          : tr
            ? 'Ödemeniz gönderildi'
            : 'Your payment was sent',
        preview: hasGp
          ? tr
            ? `Ödemeniz kayıtlı IBAN’ınıza gönderildi. Gider pusulanız (${notice.documentNo ?? ''}) Emanet Saha’da hazır.`
            : `Your payment was sent to your IBAN. Your gider pusulası (${notice.documentNo ?? ''}) is ready in Emanet Saha.`
          : tr
            ? 'Bir ödemeniz kayıtlı IBAN’ınıza gönderildi.'
            : 'A payment was sent to your registered IBAN.',
        paragraphs: tr
          ? [
              'Bir ödemeniz kayıtlı IBAN’ınıza gönderildi. Bankanıza göre hesabınıza geçmesi bir iş günü sürebilir.',
              ...(hasGp
                ? [
                    'Bu ödeme için gider pusulanız Emanet Merkez tarafından düzenlendi ve kayda alındı. Nüshanızı aşağıdaki bağlantıdan görüntüleyip yazdırabilirsiniz.',
                  ]
                : []),
            ]
          : [
              'A payment was sent to your registered IBAN. Depending on your bank it can take a working day to arrive.',
              ...(hasGp
                ? [
                    'Your gider pusulası for this payment was prepared and archived by Emanet. You can view and print your copy using the link below.',
                  ]
                : []),
            ],
        ...(rows.length ? { rows } : {}),
        action: hasGp
          ? {
              label: tr ? 'Gider pusulasını görüntüle' : 'View your gider pusulası',
              url: `${saha}/earnings/${notice.payoutId ?? ''}/gider-pusulasi`,
            }
          : { label: tr ? 'Kazançlarım' : 'My earnings', url: `${saha}/earnings` },
      };
    }
    case 'gider_pusulasi_ready':
      return {
        ...base,
        tone: 'brand',
        badge: tr ? 'GİDER PUSULASI HAZIR' : 'EXPENSE VOUCHER READY',
        subject: tr
          ? `Gider pusulanız hazır: ${notice.documentNo}`
          : `Your gider pusulası is ready: ${notice.documentNo}`,
        preview: tr
          ? `Emanet Merkez tarafından düzenlenen ${notice.documentNo} numaralı gider pusulanız görüntülemeye hazır.`
          : `Your gider pusulası (${notice.documentNo}) prepared by Emanet is ready to view.`,
        paragraphs: tr
          ? [
              'Ödemenize ait gider pusulası Emanet Merkez tarafından düzenlendi ve arşivlendi. Aşağıdaki bağlantıdan kendi nüshanızı görüntüleyebilir veya PDF olarak kaydedebilirsiniz.',
            ]
          : [
              'The gider pusulası for your payment has been prepared and archived by Emanet. Open the link below to view or save your copy as PDF.',
            ],
        rows: [
          ...(notice.plate ? [{ label: notice.plate, plate: true }] : []),
          { label: tr ? 'Belge numarası' : 'Document number', note: notice.documentNo, mono: true },
          { label: tr ? 'Brüt ücret' : 'Gross fee', note: lira(notice.grossKurus, locale) },
          {
            label: tr ? 'Gelir vergisi stopajı' : 'Income tax withheld',
            note: lira(notice.withholdingKurus, locale),
          },
          { label: tr ? 'Net tutar' : 'Net amount', note: lira(notice.netKurus, locale) },
        ],
        action: {
          label: tr ? 'Gider pusulasını aç' : 'Open gider pusulası',
          url: `${saha}/earnings/${notice.payoutId}/gider-pusulasi`,
        },
      };
    case 'payout_document_needed': {
      const docName =
        notice.documentKind === 'e_smm'
          ? 'e-SMM'
          : notice.taxClass === 'company'
            ? 'e-Fatura'
            : tr
              ? 'e-Fatura veya e-Arşiv fatura'
              : 'e-Fatura or e-Arşiv invoice';
      return {
        ...base,
        tone: 'warn',
        badge: tr ? 'BELGE BEKLENİYOR' : 'DOCUMENT NEEDED',
        subject: tr
          ? `Ödemeniz için ${docName} numaranızı girin`
          : `Enter your ${docName} number for your payment`,
        preview: tr
          ? `Ödemeniz (${lira(notice.netKurus, locale)}) hazır. Gönderilebilmesi için ${docName} numaranızı girin.`
          : `Your payment (${lira(notice.netKurus, locale)}) is ready. Enter your ${docName} number so we can send it.`,
        paragraphs: tr
          ? [
              `Onaylanan tesliminizin kurum tahsilatı tamamlandı ve ödemeniz hazır. Ödemeyi gönderebilmemiz için, Emanet Saha’da alıcı olarak gösterilen şirket adına ${docName} düzenleyip belge numarasını Emanet Saha’ya girmeniz gerekiyor.`,
            ]
          : [
              `The partner’s payment for your confirmed delivery has arrived and your payout is ready. Issue ${docName} to the company shown as the buyer in Emanet Saha, and enter its document number in Emanet Saha so we can send the payment.`,
            ],
        rows: [
          ...(notice.plate ? [{ label: notice.plate, plate: true }] : []),
          { label: tr ? 'İstenen belge' : 'Required document', note: docName },
          { label: tr ? 'Ödenecek net tutar' : 'Net payout', note: lira(notice.netKurus, locale) },
        ],
        action: {
          label: tr ? 'Belge numarasını gir' : 'Enter document number',
          url: `${saha}/earnings/${notice.payoutId}`,
        },
      };
    }
    case 'requested':
      return {
        ...base,
        tone: 'warn',
        badge: tr ? 'BELGE VEYA BİLGİ GEREKİYOR' : 'ACTION NEEDED',
        subject: tr
          ? 'Emanet Saha: sizden bilgi veya belge bekliyoruz'
          : 'Emanet Saha: we need something from you',
        preview: tr
          ? `Lütfen ${String(notice.days)} gün içinde Emanet Saha’dan yanıtlayın.`
          : `Please respond in Emanet Saha within ${String(notice.days)} days.`,
        paragraphs: tr
          ? [
              'Hesabınızla ilgili işleme devam edebilmemiz için aşağıdakilere ihtiyacımız var:',
              `Lütfen ${String(notice.days)} gün içinde Emanet Saha’da “Sizden beklenenler” bölümünden yanıtlayın. Belgeleri e-postayla göndermeyin.`,
            ]
          : [
              'To go on with your account we need the following from you:',
              `Please answer within ${String(notice.days)} days under “What we need from you” in Emanet Saha. Don’t send documents by email.`,
            ],
        rows: notice.items.map((item) => ({ label: item })),
        action: { label: tr ? 'Yanıtla' : 'Answer', url: `${saha}/requests` },
      };
    case 'request_reminder':
      return {
        ...base,
        tone: 'warn',
        badge: tr ? 'SÜRE AZALIYOR' : 'DEADLINE APPROACHING',
        subject: tr
          ? 'Emanet Saha: bekleyen isteğimiz için süre azalıyor'
          : 'Emanet Saha: time is running out on what we asked for',
        preview: tr
          ? `Bekleyen isteğimizi yanıtlamanız için en fazla ${String(notice.days)} gün kaldı.`
          : `You have ${String(notice.days)} days left to answer our request.`,
        paragraphs: tr
          ? [
              'Aşağıdakileri hâlâ bekliyoruz:',
              `Yanıtlamanız için en fazla ${String(notice.days)} gün kaldı. Süre dolarsa başvurunuz ya da hesabınız bu yüzden bekletilebilir.`,
            ]
          : [
              'We are still waiting for the following:',
              `You have ${String(notice.days)} days left to answer. If the time runs out, your application or account may be held for this reason.`,
            ],
        rows: notice.items.map((item) => ({ label: item })),
        action: { label: tr ? 'Yanıtla' : 'Answer', url: `${saha}/requests` },
      };
    case 'erasure_received':
      return {
        ...base,
        tone: 'brand',
        badge: tr ? 'KVKK TALEBİ ALINDI' : 'PRIVACY REQUEST RECEIVED',
        subject: tr ? 'Veri silme talebiniz alındı' : 'We have your request to erase your data',
        preview: tr
          ? `Talebinizi en geç ${String(notice.days)} gün içinde sonuçlandırıp bildireceğiz.`
          : `We will decide on your erasure request within ${String(notice.days)} days.`,
        paragraphs: tr
          ? [
              'Kişisel verilerinizin silinmesi talebiniz bize ulaştı.',
              `Talebinizi en geç ${String(notice.days)} gün içinde sonuçlandırıp size bildireceğiz. Karar verilene kadar talebinizi Emanet Saha’dan geri alabilirsiniz.`,
            ]
          : [
              'Your request to have your personal data erased has reached us.',
              `We will decide and tell you within ${String(notice.days)} days at the latest. Until then you can withdraw the request in Emanet Saha.`,
            ],
        action: { label: tr ? 'Talebimi gör' : 'See my request', url: `${saha}/privacy` },
      };
    case 'erasure_done':
      return {
        ...base,
        tone: 'good',
        badge: tr ? 'VERİLER SİLİNDİ' : 'DATA ERASED',
        subject: tr ? 'Kişisel verileriniz silindi' : 'Your personal data was erased',
        preview: tr
          ? 'Talebiniz üzerine kişisel verileriniz silindi ve hesabınız kapatıldı.'
          : 'Your personal data was erased and your account closed as requested.',
        paragraphs: tr
          ? [
              'Talebiniz üzerine Emanet Saha hesabınızdaki kişisel verileriniz silindi ve hesabınız kapatıldı.',
              'Mevzuat gereği saklanması zorunlu olan ödeme ve muhasebe kayıtları süresi dolana kadar tutulur.',
              `Silinen verilerin şifreli bir kopyası, yalnızca hukuki yükümlülükler ve olası uyuşmazlıklar için, erişimi kısıtlı ve kayıt altında olacak biçimde en çok ${String(notice.years)} yıl saklanır; süre sonunda yok edilir. Bu e-posta, bu adrese göndereceğimiz son e-postadır.`,
            ]
          : [
              'As you asked, the personal data in your Emanet Saha account was erased and the account closed.',
              'Payment and accounting records the law requires us to keep stay until their period ends.',
              `A sealed copy of what was erased is kept for at most ${String(notice.years)} years, only for legal obligations and possible disputes, with restricted and recorded access; it is destroyed when the period ends. This is the last email we send to this address.`,
            ],
      };
    case 'erasure_refused':
      return {
        ...base,
        tone: 'warn',
        badge: tr ? 'KVKK KARARI' : 'PRIVACY DECISION',
        subject: tr
          ? 'Veri silme talebiniz hakkında karar'
          : 'A decision on your request to erase your data',
        preview: tr
          ? 'Kişisel verilerinizin silinmesi talebiniz şu an yerine getirilemedi.'
          : 'Your request to erase your personal data could not be carried out now.',
        paragraphs: tr
          ? [
              'Kişisel verilerinizin silinmesi talebiniz şu an yerine getirilemedi.',
              'Karara itiraz etmek için bu e-postayı yanıtlayabilir veya Kişisel Verileri Koruma Kurulu’na şikâyette bulunabilirsiniz.',
            ]
          : [
              'Your request to have your personal data erased could not be carried out now.',
              'To object, reply to this email; you can also complain to the Personal Data Protection Board.',
            ],
        callout: {
          label: tr ? 'Gerekçe' : 'Reason',
          text: notice.reason,
          tone: 'warn',
        },
        action: { label: tr ? 'Talebimi gör' : 'See my request', url: `${saha}/privacy` },
      };
    case 'iban_changed':
      return {
        ...base,
        tone: 'alert',
        badge: tr ? 'GÜVENLİK UYARISI' : 'SECURITY ALERT',
        subject: tr ? 'Emanet Saha: IBAN’ınız değişti' : 'Emanet Saha: your IBAN changed',
        preview: tr
          ? `Hesabınızdaki IBAN ${notice.masked} olarak değiştirildi.`
          : `The IBAN on your account was changed to ${notice.masked}.`,
        paragraphs: tr
          ? [
              'Hesabınızdaki IBAN değiştirildi. Yeni IBAN sizin adınıza olduğu doğrulanana kadar ödeme yapılmaz.',
              'Bu değişikliği siz yapmadıysanız hemen bu e-postayı yanıtlayın ve hesabınızın parolasını değiştirin.',
            ]
          : [
              'The IBAN on your account was changed. No payout is made until the new IBAN is confirmed to be in your name.',
              'If you didn’t make this change, reply to this email at once and change your password.',
            ],
        callout: {
          label: tr ? 'Yeni IBAN' : 'New IBAN',
          text: notice.masked,
          tone: 'alert',
          mono: true,
        },
        action: { label: tr ? 'Hesabımı gör' : 'See my account', url: `${saha}/account` },
        after: [SECURITY_WHY[locale]],
      };
    case 'payout_change_requested': {
      const what = payoutChangeWords(locale, notice);
      return {
        ...base,
        tone: 'alert',
        badge: tr ? 'GÜVENLİK UYARISI' : 'SECURITY ALERT',
        subject: tr
          ? 'Emanet Saha: ödeme bilgisi değişikliği talebiniz alındı'
          : 'Emanet Saha: we have your request to change your payment details',
        preview: tr ? `Onay bekliyor: ${what}.` : `Waiting for approval: ${what}.`,
        paragraphs: tr
          ? [
              `Hesabınızdan bir değişiklik istendi: ${what}. Emanet Merkez onaylayana kadar hiçbir şey değişmez; ödemeleriniz kayıtlı IBAN’ınıza yapılır.`,
              'Bu talebi siz yapmadıysanız hemen bu e-postayı yanıtlayın ve hesabınızın parolasını değiştirin.',
            ]
          : [
              `A change was asked for from your account: ${what}. Nothing changes until Emanet Merkez approves it; your payments go to the IBAN on record.`,
              'If you didn’t ask for this, reply to this email at once and change your password.',
            ],
        ...(notice.iban
          ? {
              callout: {
                label: tr ? 'İstenen IBAN' : 'IBAN asked for',
                text: notice.iban,
                tone: 'alert' as const,
                mono: true,
              },
            }
          : {}),
        action: { label: tr ? 'Talebi gör' : 'See the request', url: `${saha}/account#payment` },
        after: [SECURITY_WHY[locale]],
      };
    }
    case 'payout_change_decided': {
      const what = payoutChangeWords(locale, notice);
      return {
        ...base,
        tone: notice.approved ? 'good' : 'warn',
        badge: notice.approved
          ? tr
            ? 'DEĞİŞİKLİK ONAYLANDI'
            : 'CHANGE APPROVED'
          : tr
            ? 'DEĞİŞİKLİK ONAYLANMADI'
            : 'CHANGE NOT APPROVED',
        subject: notice.approved
          ? tr
            ? 'Emanet Saha: ödeme bilgileriniz güncellendi'
            : 'Emanet Saha: your payment details were updated'
          : tr
            ? 'Emanet Saha: ödeme bilgisi değişikliğiniz onaylanmadı'
            : 'Emanet Saha: your payment details were not changed',
        preview: notice.approved
          ? tr
            ? `Onaylandı: ${what}.`
            : `Approved: ${what}.`
          : tr
            ? `Onaylanmadı: ${what}.`
            : `Not approved: ${what}.`,
        paragraphs: notice.approved
          ? tr
            ? [
                `Emanet Merkez istediğiniz değişikliği onayladı: ${what}. Bundan sonraki ödemelerde geçerlidir.`,
                'Bu değişikliği siz istemediyseniz hemen bu e-postayı yanıtlayın.',
              ]
            : [
                `Emanet Merkez approved the change you asked for: ${what}. It applies to payments from now on.`,
                'If you didn’t ask for this change, reply to this email at once.',
              ]
          : tr
            ? [
                `Emanet Merkez istediğiniz değişikliği onaylamadı: ${what}. Kayıtlı bilgileriniz aynı kaldı.`,
              ]
            : [
                `Emanet Merkez did not approve the change you asked for: ${what}. Your details stay as they were.`,
              ],
        ...(notice.reason
          ? {
              callout: {
                label: tr ? 'Gerekçe' : 'Reason',
                text: notice.reason,
                tone: 'warn' as const,
              },
            }
          : notice.iban
            ? {
                callout: {
                  label: tr ? 'Yeni IBAN' : 'New IBAN',
                  text: notice.iban,
                  tone: 'good' as const,
                  mono: true,
                },
              }
            : {}),
        action: { label: tr ? 'Hesabımı gör' : 'See my account', url: `${saha}/account#payment` },
        after: [SECURITY_WHY[locale]],
      };
    }
    case 'email_changed':
      return {
        ...base,
        tone: 'alert',
        badge: tr ? 'GÜVENLİK UYARISI' : 'SECURITY ALERT',
        subject: tr
          ? 'Emanet Saha: e-posta adresiniz değişti'
          : 'Emanet Saha: your email address changed',
        preview: tr
          ? `Emanet Saha e-posta adresiniz ${notice.masked} olarak değiştirildi.`
          : `Your Emanet Saha email address was changed to ${notice.masked}.`,
        paragraphs: tr
          ? [
              'Emanet Saha hesabınızın e-posta adresi değiştirildi. Bundan sonraki e-postalar yeni adrese gider.',
              'Bu değişikliği siz yapmadıysanız hemen bu e-postayı yanıtlayın ve hesabınızın parolasını değiştirin.',
            ]
          : [
              'The email address of your Emanet Saha account was changed. Emails go to the new address from now on.',
              'If you didn’t make this change, reply to this email at once and change your password.',
            ],
        callout: {
          label: tr ? 'Yeni e-posta' : 'New email',
          text: notice.masked,
          tone: 'alert',
          mono: true,
        },
        action: { label: tr ? 'Hesabımı gör' : 'See my account', url: `${saha}/account` },
        after: [SECURITY_WHY[locale]],
      };
  }
}

/** What a change of payment details touches: "IBAN", "ödeme şekli", or both. */
const payoutChangeWords = (locale: MailLocale, what: { iban: string | null; tax: boolean }) =>
  [what.iban ? 'IBAN' : '', what.tax ? (locale === 'tr' ? 'ödeme şekli' : 'how you are paid') : '']
    .filter(Boolean)
    .join(locale === 'tr' ? ' ve ' : ' and ');

const SECURITY_WHY = {
  tr: 'Bu e-postayı Emanet Saha hesabınızda güvenlikle ilgili bir değişiklik yapıldığı için alıyorsunuz. Bu bildirimler kapatılamaz.',
  en: 'You get this email because a security-related change was made on your Emanet Saha account. These notices can’t be switched off.',
} as const;

/** The end of an IBAN or the shape of an address: enough to recognise, not enough to use. */
export const maskIban = (iban: string) => `${iban.slice(0, 4)} •••• ${iban.slice(-4)}`;
export const maskEmail = (email: string) => {
  const [name = '', domain = ''] = email.split('@');
  return `${name.slice(0, 2)}•••@${domain}`;
};

// ---- To staff -----------------------------------------------------------------------------------

/** To a partner's billing/operations contact: a new invoice was issued for delivered vehicles. */
export function invoiceIssuedPartnerMail(
  locale: MailLocale,
  to: string,
  company: string,
  info: {
    number: string | null;
    cases: number;
    netKurus: number;
    kdvKurus: number;
    withheldKurus: number;
    totalKurus: number;
  },
  url: string,
): Mail {
  const tr = locale === 'tr';
  const rows: MailRow[] = [
    ...(info.number
      ? [{ label: tr ? 'e-Fatura numarası' : 'e-Invoice number', note: info.number, mono: true }]
      : []),
    {
      label: tr ? 'Yediemine teslim edilen araç' : 'Vehicles delivered to custody',
      note: String(info.cases),
    },
    {
      label: tr ? 'Hizmet bedeli (KDV hariç)' : 'Service fee (before VAT)',
      note: lira(info.netKurus, locale),
    },
    { label: tr ? 'KDV' : 'VAT', note: lira(info.kdvKurus, locale) },
    ...(info.withheldKurus > 0
      ? [
          {
            label: tr ? 'KDV tevkifatı' : 'VAT withheld',
            note: `− ${lira(info.withheldKurus, locale)}`,
          },
        ]
      : []),
    {
      label: tr ? 'Emanet’e ödenecek tutar' : 'Total payable to Emanet',
      note: lira(info.totalKurus, locale),
    },
  ];
  return tr
    ? {
        to,
        locale: 'tr',
        product: 'Kurumsal',
        tone: 'brand',
        badge: 'YENİ FATURA',
        subject: `${company}: ${lira(info.totalKurus, 'tr')} tutarında Emanet faturası oluşturuldu`,
        preview: `${String(info.cases)} teslim edilen araç için ${lira(info.totalKurus, 'tr')} tutarında fatura oluşturuldu.`,
        paragraphs: [
          `${company} adına yediemine teslim edilen ${String(info.cases)} araç için yeni bir fatura oluşturuldu. Ödemeyi gerçekleştirdikten sonra Emanet Kurumsal’dan (veya API üzerinden) ödeme bildirimi gönderebilirsiniz; banka kaydı doğrulandığında fatura Emanet Merkez tarafından ödendi olarak işaretlenir.`,
        ],
        rows,
        action: { label: 'Faturayı görüntüle', url },
        after: [NOTICE_WHY.tr],
      }
    : {
        to,
        locale: 'en',
        product: 'Kurumsal',
        tone: 'brand',
        badge: 'NEW INVOICE',
        subject: `${company}: Emanet invoice issued for ${lira(info.totalKurus, 'en')}`,
        preview: `An invoice for ${lira(info.totalKurus, 'en')} covering ${String(info.cases)} delivered vehicle(s) was issued.`,
        paragraphs: [
          `A new invoice has been issued for ${company} covering ${String(info.cases)} vehicle(s) delivered to custody. Once paid, you can submit a payment notice in Emanet Kurumsal (or via API); Emanet Merkez marks the invoice as paid after verifying the bank receipt.`,
        ],
        rows,
        action: { label: 'View invoice', url },
        after: [NOTICE_WHY.en],
      };
}

/** To a partner's billing/operations contact: Emanet Merkez verified payment and marked the invoice paid. */
export function invoicePaidPartnerMail(
  locale: MailLocale,
  to: string,
  company: string,
  info: { number: string | null; totalKurus: number; bankRef: string },
  url: string,
): Mail {
  const tr = locale === 'tr';
  return tr
    ? {
        to,
        locale: 'tr',
        product: 'Kurumsal',
        tone: 'good',
        badge: 'FATURA ÖDENDİ',
        subject: `${company}: faturanız ödendi olarak onaylandı${info.number ? ` (${info.number})` : ''}`,
        preview: `${lira(info.totalKurus, 'tr')} tutarındaki ödemeniz doğrulandı ve faturanız ödendi olarak işaretlendi.`,
        paragraphs: [
          `${company} adına yapılan ödeme Emanet Merkez tarafından banka kayıtlarıyla doğrulandı ve faturanız “Ödendi” olarak işaretlendi.`,
        ],
        rows: [
          ...(info.number ? [{ label: 'e-Fatura numarası', note: info.number, mono: true }] : []),
          { label: 'Onaylanan tutar', note: lira(info.totalKurus, 'tr') },
          { label: 'Banka referansı', note: info.bankRef, mono: true },
        ],
        action: { label: 'Faturayı aç', url },
        after: [NOTICE_WHY.tr],
      }
    : {
        to,
        locale: 'en',
        product: 'Kurumsal',
        tone: 'good',
        badge: 'INVOICE PAID',
        subject: `${company}: your invoice is confirmed paid${info.number ? ` (${info.number})` : ''}`,
        preview: `Your payment of ${lira(info.totalKurus, 'en')} has been verified and your invoice is marked paid.`,
        paragraphs: [
          `Payment for ${company} has been verified against the bank statement by Emanet Merkez and your invoice is now marked as Paid.`,
        ],
        rows: [
          ...(info.number ? [{ label: 'e-Invoice number', note: info.number, mono: true }] : []),
          { label: 'Confirmed total', note: lira(info.totalKurus, 'en') },
          { label: 'Bank reference', note: info.bankRef, mono: true },
        ],
        action: { label: 'Open invoice', url },
        after: [NOTICE_WHY.en],
      };
}

/** For 2earl's staff: a partner company created an invoice from Kurumsal (UI or API). */
export function invoiceCreatedStaffMail(
  to: string,
  info: { company: string; number: string | null; cases: number; totalKurus: number },
  url: string,
): Mail {
  return {
    to,
    locale: 'tr',
    product: 'Merkez',
    tone: 'brand',
    badge: 'KURUM FATURA OLUŞTURDU',
    subject: `Emanet: ${info.company} yeni fatura oluşturdu (${lira(info.totalKurus, 'tr')})`,
    preview: `${info.company}, ${String(info.cases)} teslim edilen araç için fatura oluşturdu.`,
    paragraphs: [
      `${info.company}, Emanet Kurumsal üzerinden yediemine teslim edilen ${String(info.cases)} araç için yeni bir fatura oluşturdu. Tahsilat gerçekleştiğinde ödemeyi Emanet Merkez’den onaylayabilirsiniz.`,
    ],
    rows: [
      { label: 'Kurum', note: info.company },
      ...(info.number ? [{ label: 'e-Fatura numarası', note: info.number, mono: true }] : []),
      { label: 'Araç sayısı', note: String(info.cases) },
      { label: 'Toplam tutar', note: lira(info.totalKurus, 'tr') },
    ],
    action: { label: 'Faturaları aç', url },
  };
}

/** For 2earl's staff: a partner reported paying an invoice from Kurumsal (UI or API). */
export function invoicePaymentNotifiedStaffMail(
  to: string,
  info: {
    company: string;
    number: string | null;
    bankRef: string;
    amountKurus: number;
    valueDate: string;
    note: string | null;
  },
  url: string,
): Mail {
  return {
    to,
    locale: 'tr',
    product: 'Merkez',
    tone: 'warn',
    badge: 'ÖDEME BİLDİRİMİ',
    subject: `Emanet: ${info.company} fatura ödemesi bildirdi (${lira(info.amountKurus, 'tr')})`,
    preview: `${info.company} ${info.bankRef} referansıyla ${lira(info.amountKurus, 'tr')} ödeme bildirdi. Bankadan doğrulayıp Ödendi işaretleyin.`,
    paragraphs: [
      `${info.company}, açık bir faturası için ödeme bildirimi gönderdi. Ödemeyi banka ekstresinden doğruladıktan sonra Emanet Merkez → Para sayfasından tek tıkla “Ödendi” olarak onaylayabilirsiniz.`,
    ],
    ...(info.note
      ? { callout: { label: 'Kurum notu', text: info.note, tone: 'neutral' as const } }
      : {}),
    rows: [
      { label: 'Kurum', note: info.company },
      ...(info.number ? [{ label: 'e-Fatura numarası', note: info.number, mono: true }] : []),
      { label: 'Bildirilen tutar', note: lira(info.amountKurus, 'tr') },
      { label: 'Valör tarihi', note: info.valueDate },
      { label: 'Banka referansı', note: info.bankRef, mono: true },
    ],
    action: { label: 'Doğrula ve Ödendi işaretle', url },
  };
}

/** For 2earl's staff: an active agent asked for another IBAN or way of being paid. */
export function payoutChangeStaffMail(
  to: string,
  what: { iban: string | null; tax: boolean },
  url: string,
): Mail {
  const words = payoutChangeWords('tr', what);
  return {
    to,
    locale: 'tr',
    product: 'Merkez',
    tone: 'warn',
    badge: 'ONAY BEKLİYOR',
    subject: `Emanet: görevli değişiklik istedi (${words})`,
    preview: `Bir saha görevlisinin değişiklik talebi onayınızı bekliyor: ${words}.`,
    paragraphs: [
      `Etkin bir saha görevlisi ödeme bilgilerinde değişiklik istedi: ${words}. Siz karar verene kadar ödemeler kayıtlı IBAN’a yapılır.`,
    ],
    ...(what.iban ? { rows: [{ label: 'İstenen IBAN', note: what.iban, mono: true }] } : {}),
    action: { label: 'Talebi incele', url },
  };
}

/** For 2earl's staff: an agent entered their e-Fatura, e-Arşiv, or e-SMM number for a payout. */
export function payoutDocumentSubmittedMail(
  to: string,
  info: { documentKind: 'e_fatura' | 'e_smm'; taxClass: string | null; documentNo: string },
  url: string,
): Mail {
  const kindLabel =
    info.documentKind === 'e_smm'
      ? 'e-SMM'
      : info.taxClass === 'company'
        ? 'e-Fatura'
        : 'e-Fatura / e-Arşiv';
  return {
    to,
    locale: 'tr',
    product: 'Merkez',
    tone: 'good',
    badge: 'ÖDEME BELGESİ GELDİ',
    subject: `Emanet: görevli ${kindLabel} belgesini girdi (${info.documentNo})`,
    preview: `Görevli ${info.documentNo} numaralı ${kindLabel} belgesini kaydetti; ödeme talimata hazır.`,
    paragraphs: [
      `Bir saha görevlisi ödemesi için ${kindLabel} belgesini Emanet Saha’dan kaydetti. Belge Emanet Merkez’e işlendi; ödemeyi Para sayfasından kontrol edip talimat verebilirsiniz.`,
    ],
    rows: [
      { label: 'Belge türü', note: kindLabel },
      { label: 'Belge numarası', note: info.documentNo, mono: true },
    ],
    action: { label: 'Ödemeleri aç', url },
  };
}

/** To 2earl's staff: something failed and nobody has been told yet. Names of events, never data. */
export function opsAlertMail(to: string, lines: string[], url: string): Mail {
  return {
    to,
    locale: 'tr',
    product: 'Merkez',
    tone: 'alert',
    badge: 'SİSTEM UYARISI',
    subject: `Emanet: ${String(lines.length)} konuda uyarı`,
    preview: `Son uyarıdan bu yana ${String(lines.length)} konuda sistem uyarısı kaydedildi.`,
    paragraphs: ['Son uyarıdan bu yana kaydedilenler:'],
    rows: lines.map((label) => ({ label })),
    action: { label: 'Sistem sayfasını aç', url },
  };
}

/**
 * To 2earl's staff, once a week: the audit log's latest seal. Kept in a mailbox, it is a copy of
 * the hash outside the database, so a rewritten log can be told from the one sealed.
 */
export function auditSealMail(
  to: string,
  seal: { day: string; hash: string; events: number },
  url: string,
): Mail {
  return {
    to,
    locale: 'tr',
    product: 'Merkez',
    tone: 'brand',
    badge: 'HAFTALIK MÜHÜR',
    subject: `Emanet: denetim kaydı mührü (${seal.day})`,
    preview: `Denetim kaydının haftalık mührü (${seal.day} · ${String(seal.events)} kayıt).`,
    paragraphs: [
      'Denetim kaydının haftalık mührü aşağıda. Bu e-postayı silmeyin: kayıt sonradan değiştirilirse bu değer artık tutmaz ve Sistem sayfası bunu gösterir.',
    ],
    rows: [
      { label: 'Son mühürlü gün', note: seal.day },
      { label: 'Kayıt sayısı', note: `${String(seal.events)} kayıt` },
      { label: 'SHA-256 mührü', note: seal.hash, mono: true },
    ],
    action: { label: 'Sistem sayfasını aç', url },
  };
}

/**
 * To 2earl's staff: someone opened a sealed archive record or file. Who, when and which one; never
 * the reason, and never anything from the record.
 */
export function archiveOpenedMail(
  to: string,
  what: { kind: 'record' | 'file'; staffId: string; archiveId: string; at: number },
  url: string,
): Mail {
  const when = new Intl.DateTimeFormat('tr-TR', {
    dateStyle: 'short',
    timeStyle: 'short',
    timeZone: 'Europe/Istanbul',
  }).format(new Date(what.at * 1000));
  return {
    to,
    locale: 'tr',
    product: 'Merkez',
    tone: 'alert',
    badge: 'ARŞİV ERİŞİMİ',
    subject: 'Emanet: mühürlü arşivden bir kayıt açıldı',
    preview: `Mühürlü arşivden bir ${what.kind === 'file' ? 'belge dosyası' : 'kayıt'} açıldı (${when}).`,
    paragraphs: [
      'Mühürlü arşivden bir kayıt açıldı. Bunu siz ya da bir yönetici yaptıysa bir işlem gerekmez; tanımadığınız bir açılışsa Merkez’de Gizlilik → Mühürlü arşiv altındaki kayda bakın ve hesabı kontrol edin.',
    ],
    rows: [
      { label: 'Tür', note: what.kind === 'file' ? 'Belge dosyası' : 'Kayıt' },
      { label: 'Personel kimliği', note: what.staffId, mono: true },
      { label: 'Zaman', note: `${when} (İstanbul)` },
      { label: 'Arşiv kaydı', note: what.archiveId, mono: true },
    ],
    action: { label: 'Mühürlü arşivi aç', url },
  };
}

/** To 2earl's staff, once a day: what agents or staff have left waiting too long. Counts only. */
export function lateRequestsMail(
  to: string,
  counts: { late: number; unanswered: number; stalled?: number; calls_unrecorded?: number },
  url: string,
): Mail {
  const rows: MailRow[] = [];
  if (counts.late > 0) {
    rows.push({ label: `${String(counts.late)} istek süresini aştı ve görevli yanıtlamadı` });
  }
  if (counts.unanswered > 0) {
    rows.push({
      label: `${String(counts.unanswered)} yanıt iki günden uzun süredir sizi bekliyor`,
    });
  }
  if ((counts.stalled ?? 0) > 0) {
    rows.push({
      label: `${String(counts.stalled)} başvuru iki günden uzun süredir sizde bekliyor`,
    });
  }
  if ((counts.calls_unrecorded ?? 0) > 0) {
    rows.push({
      label: `${String(counts.calls_unrecorded)} görüntülü görüşmenin saati geçti, sonucu kaydedilmedi`,
    });
  }
  return {
    to,
    locale: 'tr',
    product: 'Merkez',
    tone: 'warn',
    badge: 'BEKLEYEN İŞLER',
    subject: 'Emanet: sizi bekleyen görevli işleri',
    preview: 'Görevli başvurularında ve isteklerde sizi bekleyen işler var.',
    paragraphs: [
      'Görevli başvurularında ve isteklerde sizi bekleyenler var. Görevliler listesinde “Sıra kimde” sütunu sizde olanları gösterir.',
    ],
    rows,
    action: { label: 'Görevlileri aç', url },
  };
}

/** The day and time of a video call in Turkey's time, e.g. "3 Aralık Perşembe 14:30". */
export function callTime(unix: number, locale: MailLocale): string {
  return new Date(unix * 1000).toLocaleString(locale === 'tr' ? 'tr-TR' : 'en-GB', {
    timeZone: 'Europe/Istanbul',
    weekday: 'long',
    day: 'numeric',
    month: 'long',
    hour: '2-digit',
    minute: '2-digit',
  });
}

/** An applicant answered the proposed call time. Names nobody: staff read it in Merkez. */
export function callReplyMail(to: string, reply: 'confirmed' | 'another_time', url: string): Mail {
  return {
    to,
    locale: 'tr',
    product: 'Merkez',
    tone: reply === 'confirmed' ? 'good' : 'warn',
    badge: 'GÖRÜŞME YANITI',
    subject:
      reply === 'confirmed'
        ? 'Emanet: bir başvuran görüşme saatini onayladı'
        : 'Emanet: bir başvuran başka bir görüşme saati istedi',
    preview:
      reply === 'confirmed'
        ? 'Önerdiğiniz görüntülü görüşme saati onaylandı.'
        : 'Başvuran yeni bir görüntülü görüşme saati istedi.',
    paragraphs: [
      reply === 'confirmed'
        ? 'Önerdiğiniz görüntülü görüşme saati onaylandı. Görüşmeyi o saatte yapın ve sonucu başvurunun sayfasına kaydedin.'
        : 'Başvuran önerdiğiniz saatin uymadığını yazdı ve kendisine uyan zamanı belirtti. Başvurunun sayfasından yeni bir saat önerin.',
    ],
    action: { label: 'Başvuruyu aç', url },
  };
}

/** Staff wrote back on a ticket. Never carries the text: the requester reads it signed in. */
export function supportReplyMail(
  locale: MailLocale,
  to: string,
  url: string,
  product: 'Saha' | 'Kurumsal',
): Mail {
  return locale === 'tr'
    ? {
        to,
        locale: 'tr',
        product,
        tone: 'brand',
        badge: 'DESTEK YANITI',
        subject: 'Emanet: destek talebinize yanıt verildi',
        preview: 'Destek talebinize ekibimiz yanıt yazdı. Görmek için giriş yapın.',
        paragraphs: [
          'Destek talebinize ekibimiz yanıt yazdı. Yanıtı görmek için hesabınızla giriş yapın.',
        ],
        action: { label: 'Yanıtı oku', url },
      }
    : {
        to,
        locale: 'en',
        product,
        tone: 'brand',
        badge: 'SUPPORT REPLY',
        subject: 'Emanet: we replied to your support request',
        preview: 'Our team replied to your support request. Sign in to read it.',
        paragraphs: ['Our team replied to your support request. Sign in to read the answer.'],
        action: { label: 'Read the reply', url },
      };
}

/** For staff: someone opened a ticket or wrote on one. Who and where, never what. */
export function supportStaffMail(
  to: string,
  what: { kind: 'agent' | 'partner'; fresh: boolean; category: string },
  url: string,
): Mail {
  return {
    to,
    locale: 'tr',
    product: 'Merkez',
    tone: 'brand',
    badge: 'DESTEK',
    subject: what.fresh ? 'Emanet: yeni destek talebi' : 'Emanet: destek talebine yeni mesaj',
    preview: what.fresh
      ? `Yeni bir destek talebi açıldı (${what.kind === 'agent' ? 'görevli' : 'şirket'}).`
      : `Açık bir destek talebine yeni mesaj geldi (${what.kind === 'agent' ? 'görevli' : 'şirket'}).`,
    paragraphs: [
      what.fresh
        ? 'Yeni bir destek talebi açıldı. Metni Merkez’de, Destek altında okuyun.'
        : 'Açık bir destek talebine yeni mesaj geldi. Metni Merkez’de, Destek altında okuyun.',
    ],
    rows: [
      { label: 'Gönderen', note: what.kind === 'agent' ? 'Görevli' : 'Şirket' },
      { label: 'Konu türü', note: what.category },
    ],
    action: { label: 'Destek kutusunu aç', url },
  };
}

const KIND_TR: Record<string, string> = {
  bank: 'Banka',
  vys: 'Varlık yönetim şirketi',
  law_firm: 'Hukuk bürosu',
  leasing: 'Finansal kiralama',
  other: 'Diğer',
};

/** For 2earl's team: a company asked to be invited. Which company and where to decide; the person's details stay in Merkez. */
export function invitationRequestStaffMail(
  to: string,
  company: string,
  kind: string,
  url: string,
): Mail {
  return {
    to,
    locale: 'tr',
    product: 'Merkez',
    tone: 'brand',
    badge: 'DAVET İSTEĞİ',
    subject: `Emanet: ${company} davet istiyor`,
    preview: `${company} (${KIND_TR[kind] ?? kind}) Emanet’e davet edilmek istiyor.`,
    paragraphs: [
      'Bir kurum Emanet’e davet edilmek istiyor. Başvuranın bilgileri ve mesajı Merkez’de, Katılım → Davet istekleri altında.',
    ],
    rows: [
      { label: 'Kurum', note: company },
      { label: 'Tür', note: KIND_TR[kind] ?? kind },
    ],
    action: { label: 'İsteği aç', url },
  };
}

/** To the person who asked: we have it, and what happens next. */
export function invitationRequestReceiptMail(
  locale: MailLocale,
  to: string,
  contactName: string,
  company: string,
): Mail {
  return locale === 'tr'
    ? {
        to,
        locale: 'tr',
        product: 'Kurumsal',
        tone: 'brand',
        badge: 'İSTEK ALINDI',
        subject: 'Emanet: davet isteğinizi aldık',
        preview: `${company} için Emanet davet isteğinizi aldık. Ekibimiz inceleyip size yazacak.`,
        paragraphs: [
          `Sayın ${contactName},`,
          `${company} için Emanet davet isteğinizi aldık. Ekibimiz isteğinizi inceleyip size bu adresten yazacak; gerekirse sizi arayacağız.`,
          'Davet gönderdiğimizde, bağlantıyla kurum bilgilerinizi girer ve sözleşmeyi inceleyip onaylarsınız.',
        ],
        after: ['Bu isteği siz göndermediyseniz bu e-postayı yanıtlayarak bize bildirin.'],
      }
    : {
        to,
        locale: 'en',
        product: 'Kurumsal',
        tone: 'brand',
        badge: 'REQUEST RECEIVED',
        subject: 'Emanet: we received your request for an invitation',
        preview: `We received your request to invite ${company} to Emanet.`,
        paragraphs: [
          `Dear ${contactName},`,
          `We received your request to invite ${company} to Emanet. Our team will review it and write to you at this address; we may call you if we need more.`,
          'When we send the invitation, you use its link to enter your company’s details and review and accept the agreement.',
        ],
        after: ['If you didn’t send this request, reply to this email to tell us.'],
      };
}

/** To the person who asked: not now. No reason given here; staff may write separately. */
export function invitationRequestDeclinedMail(
  locale: MailLocale,
  to: string,
  contactName: string,
  company: string,
): Mail {
  return locale === 'tr'
    ? {
        to,
        locale: 'tr',
        product: 'Kurumsal',
        tone: 'brand',
        badge: 'DAVET İSTEĞİ',
        subject: 'Emanet: davet isteğiniz hakkında',
        preview: `${company} için Emanet davet isteğiniz hakkında bilgilendirme.`,
        paragraphs: [
          `Sayın ${contactName},`,
          `${company} için davet isteğiniz için teşekkür ederiz. Şu an Emanet’i ${company} kurumuna sunamıyoruz.`,
          'Durumunuz değişirse yeniden istekte bulunabilir ya da bu e-postayı yanıtlayarak bize yazabilirsiniz.',
        ],
      }
    : {
        to,
        locale: 'en',
        product: 'Kurumsal',
        tone: 'brand',
        badge: 'INVITATION REQUEST',
        subject: 'Emanet: about your request for an invitation',
        preview: `Update on your request to invite ${company} to Emanet.`,
        paragraphs: [
          `Dear ${contactName},`,
          `Thank you for asking us to invite ${company}. We can’t offer Emanet to ${company} at the moment.`,
          'If things change, you can ask again, or reply to this email to write to us.',
        ],
      };
}
