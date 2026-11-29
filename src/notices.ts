/**
 * Email notices to partners (docs/DESIGN.md §5): the operations contact given at onboarding hears
 * when vehicles reach custody and when cases are about to expire, so a company without webhooks
 * misses neither. At most one delivery mail an hour and one expiry mail a day per partner; each
 * delivery is mailed once. Run by the cron.
 */
import {
  deliveredMail,
  expiringMail,
  monthlyReportMail,
  type MailLocale,
  type MonthSummary,
  type Send,
} from './mail';
import { readSettings } from './settings';

const HOUR = 3600;
const DAY = 24 * HOUR;
export const EXPIRY_WARNING = 3 * DAY;

interface Target {
  id: string;
  legal_name: string;
  org_id: string;
  contact_email: string;
  locale: MailLocale | null;
  delivered_through: number | null;
  delivered_mailed_at: number | null;
  expiring_mailed_at: number | null;
  monthly_mailed_for: string | null;
}

/** Turkey is UTC+3 all year. */
const TR = 3 * HOUR;

/** The month before the one `at` falls in (Turkey time), and its bounds in unix seconds. */
export function previousMonth(at: number): { month: string; from: number; to: number } {
  const local = new Date((at + TR) * 1000);
  const y = local.getUTCFullYear();
  const m = local.getUTCMonth(); // this month, 0-based
  const from = Date.UTC(y, m - 1, 1) / 1000 - TR;
  const to = Date.UTC(y, m, 1) / 1000 - TR;
  return { month: new Date((from + TR) * 1000).toISOString().slice(0, 7), from, to };
}

export async function monthSummary(
  db: D1Database,
  partnerId: string,
  from: number,
  to: number,
  month: string,
): Promise<MonthSummary> {
  const row = await db
    .prepare(
      `SELECT
         (SELECT count(*) FROM cases WHERE partner_id = ?1 AND created_at >= ?2 AND created_at < ?3) AS added,
         (SELECT count(*) FROM cases WHERE partner_id = ?1 AND status = 'delivered'
            AND delivered_at >= ?2 AND delivered_at < ?3) AS delivered,
         (SELECT COALESCE(sum(fee_kurus), 0) FROM cases WHERE partner_id = ?1 AND status = 'delivered'
            AND delivered_at >= ?2 AND delivered_at < ?3) AS fees_kurus,
         (SELECT avg((delivered_at - created_at) / 86400.0) FROM cases WHERE partner_id = ?1
            AND status = 'delivered' AND delivered_at >= ?2 AND delivered_at < ?3) AS days_to_custody,
         (SELECT count(*) FROM cases WHERE partner_id = ?1 AND status = 'withdrawn'
            AND updated_at >= ?2 AND updated_at < ?3) AS withdrawn,
         (SELECT count(*) FROM cases WHERE partner_id = ?1 AND status = 'expired'
            AND updated_at >= ?2 AND updated_at < ?3) AS expired,
         (SELECT count(*) FROM cases WHERE partner_id = ?1
            AND status IN ('active', 'pending_identity')) AS open_now,
         (SELECT count(*) FROM cases WHERE partner_id = ?1
            AND status IN ('active', 'pending_identity') AND standing = 1) AS standing_open`,
    )
    .bind(partnerId, from, to)
    .first<Omit<MonthSummary, 'month'>>();
  return {
    month,
    added: row?.added ?? 0,
    delivered: row?.delivered ?? 0,
    withdrawn: row?.withdrawn ?? 0,
    expired: row?.expired ?? 0,
    fees_kurus: row?.fees_kurus ?? 0,
    days_to_custody: row?.days_to_custody ?? null,
    open_now: row?.open_now ?? 0,
    standing_open: row?.standing_open ?? 0,
  };
}

export async function sendNotices(
  db: D1Database,
  send: Send,
  kurumsal: string,
  at: number,
): Promise<{ delivered: number; expiring: number; monthly: number }> {
  const warning = (await readSettings(db)).expiry_warning_days * DAY;
  const { results: targets } = await db
    .prepare(
      `SELECT p.id, p.legal_name, p.org_id, p.contact_email, o.locale,
         n.delivered_through, n.delivered_mailed_at, n.expiring_mailed_at, n.monthly_mailed_for
       FROM partners p
       LEFT JOIN partner_notices n ON n.partner_id = p.id
       LEFT JOIN onboardings o ON o.id = p.onboarding_id
       WHERE p.status = 'active' AND p.mail_notices = 1 AND p.contact_email IS NOT NULL
       LIMIT 500`,
    )
    .all<Target>();
  let delivered = 0;
  let expiring = 0;
  let monthly = 0;
  // Last month's report goes out from 08:00 on the 1st (Turkey time), once per month.
  const local = new Date((at + TR) * 1000);
  const reportDay = local.getUTCDate() === 1 && local.getUTCHours() >= 8;
  const last = previousMonth(at);
  for (const t of targets) {
    const locale: MailLocale = t.locale ?? 'tr';
    const base = `${kurumsal}/o/${t.org_id}`;

    // Vehicles that reached custody since the last mail, at most hourly.
    if (t.delivered_mailed_at === null || at - t.delivered_mailed_at >= HOUR) {
      const { results: events } = await db
        .prepare(
          `SELECT o.created_at, c.id AS case_id, c.external_ref,
             json_extract(c.vehicle_snapshot, '$.plate') AS plate
           FROM outbox o JOIN cases c ON c.id = json_extract(o.payload, '$.case_id')
           WHERE o.partner_id = ? AND o.type = 'case.delivered' AND o.created_at > ?
           ORDER BY o.created_at LIMIT 100`,
        )
        .bind(t.id, t.delivered_through ?? 0)
        .all<{ created_at: number; case_id: string; external_ref: string; plate: string }>();
      const last = events.at(-1);
      if (last) {
        const sent = await send(
          deliveredMail(
            locale,
            t.contact_email,
            t.legal_name,
            events.map((e) => ({
              plate: e.plate,
              ref: e.external_ref,
              url: `${base}/cases/${e.case_id}`,
            })),
          ),
        );
        if (sent) {
          await db
            .prepare(
              `INSERT INTO partner_notices (partner_id, delivered_through, delivered_mailed_at)
               VALUES (?, ?, ?)
               ON CONFLICT (partner_id) DO UPDATE SET delivered_through = excluded.delivered_through,
                 delivered_mailed_at = excluded.delivered_mailed_at`,
            )
            .bind(t.id, last.created_at, at)
            .run();
          delivered++;
        }
      }
    }

    // Cases that expire within three days, at most daily.
    if (t.expiring_mailed_at === null || at - t.expiring_mailed_at >= DAY) {
      const soon = await db
        .prepare(
          `SELECT count(*) AS n, min(expires_at) AS first FROM cases
           WHERE partner_id = ? AND status = 'active' AND standing = 0 AND expires_at > ? AND expires_at <= ?`,
        )
        .bind(t.id, at, at + warning)
        .first<{ n: number; first: number | null }>();
      if (soon && soon.n > 0 && soon.first !== null) {
        const sent = await send(
          expiringMail(
            locale,
            t.contact_email,
            t.legal_name,
            soon.n,
            soon.first,
            base,
            warning / DAY,
          ),
        );
        if (sent) {
          await db
            .prepare(
              `INSERT INTO partner_notices (partner_id, expiring_mailed_at) VALUES (?, ?)
               ON CONFLICT (partner_id) DO UPDATE SET expiring_mailed_at = excluded.expiring_mailed_at`,
            )
            .bind(t.id, at)
            .run();
          expiring++;
        }
      }
    }

    if (reportDay && t.monthly_mailed_for !== last.month) {
      const summary = await monthSummary(db, t.id, last.from, last.to, last.month);
      // Nothing happened and nothing is open: no mail.
      const quiet =
        summary.added +
          summary.delivered +
          summary.withdrawn +
          summary.expired +
          summary.open_now ===
        0;
      const sent =
        quiet ||
        (await send(
          monthlyReportMail(locale, t.contact_email, t.legal_name, summary, `${base}/reports`),
        ));
      if (sent) {
        await db
          .prepare(
            `INSERT INTO partner_notices (partner_id, monthly_mailed_for) VALUES (?, ?)
             ON CONFLICT (partner_id) DO UPDATE SET monthly_mailed_for = excluded.monthly_mailed_for`,
          )
          .bind(t.id, last.month)
          .run();
        if (!quiet) monthly++;
      }
    }
  }
  return { delivered, expiring, monthly };
}
