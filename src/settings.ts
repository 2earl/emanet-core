/**
 * Settings staff change in Emanet Merkez (docs/DESIGN.md §7). A row in `settings` wins over the
 * default here. Every setting is a whole number with a range a person could mean, a unit, and a
 * group; Merkez shows them with their explanation (its handbook has the long form).
 */

export type SettingUnit = 'hours' | 'days' | 'minutes' | 'count' | 'bp' | 'kurus' | 'switch';
export type SettingGroup =
  'search' | 'review' | 'agents' | 'partners' | 'money' | 'privacy' | 'operations';

interface SettingSpec {
  default: number;
  min: number;
  max: number;
  unit: SettingUnit;
  group: SettingGroup;
}

const spec = (
  group: SettingGroup,
  unit: SettingUnit,
  fallback: number,
  min: number,
  max: number,
): SettingSpec => ({ default: fallback, min, max, unit, group });

export const SETTINGS = {
  // ---- Searching ----
  /** How long a claim lasts while the agent searches. */
  claim_hours: spec('search', 'hours', 24, 1, 24 * 14),
  /** How long a claim lasts once the agent has found the vehicle and called the police. */
  reporting_hours: spec('search', 'hours', 12, 1, 24 * 7),
  /** After a claim ends without a delivery, how long its agent can't claim that vehicle again. */
  cooldown_hours: spec('search', 'hours', 72, 0, 24 * 90),
  /** Open claims an agent may hold at once, unless set on the agent. */
  max_active_claims: spec('search', 'count', 3, 1, 50),
  /** Photos and documents an agent may attach to one claim. */
  max_evidence_per_claim: spec('search', 'count', 40, 5, 200),

  // ---- Reviews and service levels ----
  /** A reported delivery should be decided within this time. */
  review_sla_hours: spec('review', 'hours', 24, 1, 24 * 14),
  /** A vehicle-identity question (no chassis number, plate conflict) should be decided within this. */
  identity_sla_hours: spec('review', 'hours', 48, 1, 24 * 14),
  /** Whether confirming a delivery needs every point of the checklist ticked. */
  review_checklist: spec('review', 'switch', 1, 0, 1),

  // ---- Agents ----
  /** A sent application should be decided within this time. */
  agent_sla_hours: spec('agents', 'hours', 72, 1, 24 * 30),
  /** Strikes at which an agent is suspended automatically; 0 switches this off. */
  strike_limit: spec('agents', 'count', 3, 0, 20),
  /** How long an emailed verification code works. */
  email_code_minutes: spec('agents', 'minutes', 15, 5, 120),
  /** Days an agent is given to answer when staff ask for a detail or a document. */
  agent_request_days: spec('agents', 'days', 14, 1, 90),
  /** Whether agents are emailed about decisions on their application, deliveries and payouts. */
  agent_mail: spec('agents', 'switch', 1, 0, 1),
  /** Whether an application needs the two e-Devlet documents, and activation needs them verified. */
  require_documents: spec('agents', 'switch', 1, 0, 1),

  // ---- Partners ----
  /** How long an invitation to a company works. */
  invitation_days: spec('partners', 'days', 14, 1, 90),
  /** A signed agreement should be approved or returned within this time. */
  onboarding_sla_hours: spec('partners', 'hours', 48, 1, 24 * 30),
  /** How long before its cases expire a partner is warned. */
  expiry_warning_days: spec('partners', 'days', 3, 1, 30),
  /** Failed deliveries in a row after which a partner's webhook is switched off. */
  webhook_disable_after: spec('partners', 'count', 20, 3, 200),
  /** Webhooks one organization may have. */
  max_webhooks: spec('partners', 'count', 5, 1, 20),

  // ---- Money ----
  /** VAT on our invoices to partners, in basis points (2000 = 20 %). */
  kdv_bp: spec('money', 'bp', 2000, 0, 5000),
  /** Days after a delivery by which its invoice must be issued (VUK 231/5: seven). */
  invoice_days: spec('money', 'days', 7, 1, 7),
  /**
   * KDV tevkifatı is not applied when an invoice's total with VAT does not exceed this (KDV GUT
   * I/C-2.1.3.4.1: the invoice limit of VUK 232 for the year; 12,000 TL in 2026). Update it each
   * January. 0: every invoice to a withholding buyer has tevkifat.
   */
  kdv_withholding_min_kurus: spec('money', 'kurus', 1_200_000, 0, 1_000_000_000_00),
  /** Payouts at or above this need a second admin's approval. */
  dual_approval_kurus: spec('money', 'kurus', 2_500_000, 0, 1_000_000_000_00),
  /**
   * Income-tax withholding on payments to agents, on the fee before VAT, per tax class (src/tax.ts;
   * the accountant confirms each): not registered, GVK 94/2-b; esnaf muafiyeti, GVK 94/13-d;
   * profession (e-SMM), GVK 94/2-b; commercial and companies, none.
   */
  withholding_non_taxpayer_bp: spec('money', 'bp', 2000, 0, 5000),
  withholding_esnaf_exempt_bp: spec('money', 'bp', 1000, 0, 5000),
  withholding_professional_bp: spec('money', 'bp', 2000, 0, 5000),
  withholding_commercial_bp: spec('money', 'bp', 0, 0, 5000),
  withholding_company_bp: spec('money', 'bp', 0, 0, 5000),
  /**
   * Fees in a calendar year (Turkey time) above which staff and the agent are told that someone
   * paid on a gider pusulası should consider registering for tax. 0: no such warning. The
   * accountant sets it; nothing is refused.
   */
  unregistered_yearly_limit_kurus: spec('money', 'kurus', 0, 0, 1_000_000_000_00),
  /** VAT an agent registered for VAT adds to the fee on their invoice or e-SMM. */
  agent_kdv_bp: spec('money', 'bp', 2000, 0, 5000),
  /** Corporate tax (KVK 32: 25 %), for the estimate of provisional tax (src/dues.ts). */
  corporate_tax_bp: spec('money', 'bp', 2500, 0, 5000),
  /**
   * Stamp duty on each VAT return and each muhtasar ve prim hizmet return, paid with it (2026:
   * 791.00 and 949.70 TL). The amounts change every January: update them then.
   */
  return_stamp_vat_kurus: spec('money', 'kurus', 79_100, 0, 100_000_000),
  return_stamp_withholding_kurus: spec('money', 'kurus', 94_970, 0, 100_000_000),

  // ---- Privacy and retention ----
  /** How long the photos of a delivery, and a partner's documents, are kept (TTK 82: ten years). */
  evidence_retention_days: spec('privacy', 'days', 3650, 365, 7300),
  /** How long the photos of a claim that ended without a delivery are kept. */
  failed_claim_evidence_days: spec('privacy', 'days', 30, 7, 365),
  /** How long after a case closes its addresses and notes are kept. */
  place_retention_days: spec('privacy', 'days', 30, 1, 365),
  support_retention_days: spec('privacy', 'days', 730, 90, 3650),
  /** How long a handled request to be invited (invited or declined) is kept. Open ones stay. */
  invitation_request_days: spec('privacy', 'days', 365, 30, 3650),
  /** How long the documents of an onboarding that wasn't completed are kept. */
  abandoned_onboarding_days: spec('privacy', 'days', 90, 7, 365),
  /** How long the sealed copy of erased personal data is kept before it is destroyed. */
  erasure_archive_days: spec('privacy', 'days', 3650, 180, 3650),
  /** Days to answer a data subject's request (KVKK 13: thirty at most). */
  privacy_request_days: spec('privacy', 'days', 30, 1, 30),

  // ---- Operations ----
  /** The shortest time between two alert emails to staff. */
  alert_interval_minutes: spec('operations', 'minutes', 60, 15, 24 * 60),
  /** How long recorded errors are kept. */
  ops_keep_days: spec('operations', 'days', 30, 7, 365),
  /** Whether admitting a company or an agent needs the lawyer's and accountant's sign-offs. */
  require_signoffs: spec('operations', 'switch', 1, 0, 1),
  /**
   * Development mode (docs/DESIGN.md §15): while on, staff-side gates that slow testing are lifted.
   * It switches itself off after DEV_MODE_SECONDS and is changed only by `setDevMode`.
   */
  dev_mode: spec('operations', 'switch', 0, 0, 1),
} as const satisfies Record<string, SettingSpec>;

export type SettingKey = keyof typeof SETTINGS;
export type Settings = Record<SettingKey, number>;

const KEYS = Object.keys(SETTINGS) as SettingKey[];

export const SETTING_DEFAULTS = Object.fromEntries(
  KEYS.map((key) => [key, SETTINGS[key].default]),
) as Settings;

export const SETTING_LIMITS = Object.fromEntries(
  KEYS.map((key) => [key, [SETTINGS[key].min, SETTINGS[key].max] as const]),
) as Record<SettingKey, readonly [min: number, max: number]>;

/**
 * Whole numbers within the setting's range. A slip of the hand (a claim that lasts zero hours,
 * 2,000 % VAT) is refused here, whatever the form let through.
 */
export function settingAllowed(key: string, value: unknown): key is SettingKey {
  if (!Object.hasOwn(SETTINGS, key)) return false;
  const { min, max } = SETTINGS[key as SettingKey];
  return Number.isSafeInteger(value) && (value as number) >= min && (value as number) <= max;
}

/** How long development mode stays on once switched on. */
export const DEV_MODE_SECONDS = 12 * 3600;

const clock = (): number => Math.floor(Date.now() / 1000);

export async function readSettings(db: D1Database, at: number = clock()): Promise<Settings> {
  const { results } = await db
    .prepare('SELECT key, value, updated_at FROM settings')
    .all<{ key: string; value: string; updated_at: number | null }>();
  const settings: Settings = { ...SETTING_DEFAULTS };
  let devSince: number | null = null;
  for (const row of results) {
    if (Object.hasOwn(SETTINGS, row.key)) {
      const value = Number(row.value);
      // A stored value outside today's range (the range was narrowed since) falls back.
      if (settingAllowed(row.key, value)) settings[row.key] = value;
      if (row.key === 'dev_mode') devSince = row.updated_at;
    }
  }
  // Development mode ends by itself: a forgotten switch can't leave the gates open.
  if (settings.dev_mode === 1 && (devSince === null || at - devSince >= DEV_MODE_SECONDS)) {
    settings.dev_mode = 0;
  }
  if (settings.dev_mode === 1) {
    settings.require_signoffs = 0;
    settings.require_documents = 0;
  }
  return settings;
}

/** Whether development mode is on now, and until when. */
export async function devModeStatus(
  db: D1Database,
  at: number = clock(),
): Promise<{ active: boolean; until: number | null }> {
  const row = await db
    .prepare(`SELECT updated_at FROM settings WHERE key = 'dev_mode' AND value = '1'`)
    .first<{ updated_at: number }>();
  const until = row ? row.updated_at + DEV_MODE_SECONDS : null;
  return until !== null && until > at ? { active: true, until } : { active: false, until: null };
}

export interface SettingInfo {
  key: SettingKey;
  value: number;
  default: number;
  min: number;
  max: number;
  unit: SettingUnit;
  group: SettingGroup;
  /** Who last changed it and when; null while it is the default. */
  updated_by: string | null;
  updated_at: number | null;
}

/** Every setting with its value, range and last change, in the order of the list above. */
export async function settingsInfo(db: D1Database): Promise<SettingInfo[]> {
  const { results } = await db
    .prepare('SELECT key, value, updated_by, updated_at FROM settings')
    .all<{ key: string; value: string; updated_by: string | null; updated_at: number | null }>();
  const stored = new Map(results.map((row) => [row.key, row]));
  return KEYS.map((key) => {
    const row = stored.get(key);
    const value = row ? Number(row.value) : NaN;
    const valid = row !== undefined && settingAllowed(key, value);
    if (
      key === 'dev_mode' &&
      valid &&
      value === 1 &&
      clock() - (row.updated_at ?? 0) >= DEV_MODE_SECONDS
    ) {
      return { key, ...SETTINGS[key], value: 0, updated_by: null, updated_at: null };
    }
    return {
      key,
      ...SETTINGS[key],
      value: valid ? value : SETTINGS[key].default,
      updated_by: valid ? (row.updated_by ?? null) : null,
      updated_at: valid ? (row.updated_at ?? null) : null,
    };
  });
}

export function writeSetting(
  db: D1Database,
  key: SettingKey,
  value: number,
  by: string,
  at: number,
): D1PreparedStatement {
  return db
    .prepare(
      `INSERT INTO settings (key, value, updated_by, updated_at) VALUES (?, ?, ?, ?)
       ON CONFLICT (key) DO UPDATE SET value = excluded.value, updated_by = excluded.updated_by,
         updated_at = excluded.updated_at`,
    )
    .bind(key, String(value), by, at);
}

/** Back to the default: the row goes, so a later change of the default applies. */
export function resetSetting(db: D1Database, key: SettingKey): D1PreparedStatement {
  return db.prepare('DELETE FROM settings WHERE key = ?').bind(key);
}
