/**
 * What 2earl staff see and decide in Emanet Merkez (docs/DESIGN.md §7), beyond the writes in
 * cases.ts, claims.ts and ledger.ts: lists for the console, the identity reviews that hold a
 * case back from agents (a missing VIN, a plate on another vehicle, a plate change, a vehicle
 * already in custody), and the vehicles themselves with every creditor's case on them.
 */
import { auditIfChanged, auditStatement, auditStatementIf, outboxStatement } from './audit';
import { custodyReview, reviewStatement } from './cases';
import { JOURNEY_COLUMNS, withJourney, type JourneyRow } from './journey';
import { normalizePlate, normalizeVin } from './normalize';
import { fail, newId, ok, type Result } from './result';
import { readSettings } from './settings';

export interface PartnerRow {
  id: string;
  org_id: string;
  kind: string;
  legal_name: string;
  vkn: string | null;
  tax_office: string | null;
  kep_address: string | null;
  e_invoice: number;
  status: string;
  reconfirm_days: number;
  /** KDV tevkifatı the partner applies to our invoices, in tenths (5 = 5/10). */
  kdv_withholding_tenths: number;
  created_at: number;
  active_cases: number;
  delivered_cases: number;
  contact_email: string | null;
  billing_email: string | null;
  mail_notices: number;
}

export async function listPartners(db: D1Database): Promise<PartnerRow[]> {
  const { results } = await db
    .prepare(
      `SELECT p.id, p.org_id, p.kind, p.legal_name, p.vkn, p.tax_office, p.kep_address, p.e_invoice,
         p.status, p.reconfirm_days, p.kdv_withholding_tenths, p.created_at, p.contact_email,
         p.billing_email, p.mail_notices,
         (SELECT count(*) FROM cases c WHERE c.partner_id = p.id AND c.status IN ('active', 'pending_identity')) AS active_cases,
         (SELECT count(*) FROM cases c WHERE c.partner_id = p.id AND c.status = 'delivered') AS delivered_cases
       FROM partners p ORDER BY p.legal_name`,
    )
    .all<PartnerRow>();
  return results;
}

export async function partnerDetail(
  db: D1Database,
  partnerId: string,
  at: number,
): Promise<
  Result<{
    partner: PartnerRow;
    priceList: unknown;
    priceListFrom: number | null;
    fields: unknown[];
  }>
> {
  const partner = (await listPartners(db)).find((p) => p.id === partnerId);
  if (!partner) return fail('not_found');
  const [price, fields] = await Promise.all([
    db
      .prepare(
        `SELECT rules, valid_from FROM price_lists WHERE partner_id = ? AND valid_from <= ?
         ORDER BY valid_from DESC, created_at DESC LIMIT 1`,
      )
      .bind(partnerId, at)
      .first<{ rules: string; valid_from: number }>(),
    db
      .prepare(
        `SELECT id, partner_id, entity, key, label_tr, label_en, type, enum_values, required, visibility, deprecated_at
         FROM field_definitions WHERE partner_id = ? OR partner_id IS NULL ORDER BY entity, position, key`,
      )
      .bind(partnerId)
      .all(),
  ]);
  return ok({
    partner,
    priceList: price ? (JSON.parse(price.rules) as unknown) : null,
    priceListFrom: price?.valid_from ?? null,
    fields: fields.results,
  });
}

export async function listAgents(db: D1Database, status: string | null): Promise<unknown[]> {
  const settings = await readSettings(db);
  const { results } = await db
    .prepare(
      `SELECT ${JOURNEY_COLUMNS}, a.call_at, a.user_id, a.status, a.legal_name, a.city, a.phone, a.iban, a.tax_profile, a.tax_regime, a.vkn,
         a.strikes, a.created_at, a.submitted_at, a.terms_version, a.birth_year, a.review_note, a.address,
         CASE WHEN a.email_verified_at IS NOT NULL THEN a.email END AS email,
         a.tckn_hash IS NOT NULL AS id_given,
         a.iban_verified_at IS NOT NULL AS iban_verified, a.erased_at,
         a.banned_at IS NOT NULL AS banned,
         (SELECT count(*) FROM erasure_archive ea WHERE ea.subject_kind = 'agent' AND ea.subject_ref = a.user_id) AS previous_erasures,
         (SELECT count(*) FROM agent_requests r WHERE r.agent_id = a.user_id AND r.status = 'open') AS requests_open,
         (SELECT count(*) FROM agent_requests r WHERE r.agent_id = a.user_id AND r.status = 'answered') AS requests_answered,
         (SELECT count(*) FROM claims c WHERE c.agent_id = a.user_id AND c.closed_at IS NULL) AS open_claims,
         (SELECT count(*) FROM claims c WHERE c.agent_id = a.user_id AND c.close_reason = 'delivered') AS deliveries
       FROM agents a WHERE (? IS NULL OR a.status = ?) ORDER BY a.created_at DESC LIMIT 500`,
    )
    .bind(status, status)
    .all<JourneyRow>();
  return results.map((row) => withJourney(row, settings.require_documents === 1));
}

export async function listPayouts(db: D1Database, status: string | null): Promise<unknown[]> {
  const { results } = await db
    .prepare(
      `SELECT p.id, p.agent_id, a.legal_name, p.case_id, p.gross_kurus, p.withholding_kurus,
         p.kdv_kurus, p.withholding_bp, p.withholding_basis, p.tax_class, p.document_kind,
         p.document_no, p.document_at, p.document_by, p.net_kurus, p.status, p.ordered_by, p.approved_by, p.confirmed_by, p.bank_ref, p.iban,
         (p.iban IS NOT NULL AND (p.iban IS NOT a.iban OR a.iban_verified_at IS NULL)) AS iban_changed,
         p.created_at, p.updated_at, p.vehicle_id,
         -- For gider-pusulası payments: this agent's such fees in the same calendar year (Turkey
         -- time), this one included, to compare with unregistered_yearly_limit_kurus.
         CASE WHEN p.document_kind = 'gider_pusulasi' THEN
           (SELECT sum(y.gross_kurus) FROM payouts y WHERE y.agent_id = p.agent_id
              AND y.document_kind = 'gider_pusulasi' AND y.status != 'cancelled'
              AND strftime('%Y', y.created_at + 10800, 'unixepoch')
                = strftime('%Y', p.created_at + 10800, 'unixepoch'))
         END AS year_unregistered_gross_kurus,
         (SELECT plate FROM vehicle_plates vp WHERE vp.vehicle_id = p.vehicle_id
            ORDER BY vp.valid_to IS NULL DESC, vp.valid_from DESC LIMIT 1) AS plate,
         -- The creditors billed for this delivery (one payout, one or more cases: DESIGN §4.3),
         -- and which of them have paid the invoice holding their case.
         (SELECT json_group_array(json_object('legal_name', pa.legal_name, 'fee_kurus', c.fee_kurus,
             'paid', EXISTS (SELECT 1 FROM invoice_lines il JOIN invoices i ON i.id = il.invoice_id
                             WHERE il.case_id = c.id AND i.status = 'paid')))
            FROM cases c JOIN partners pa ON pa.id = c.partner_id
            WHERE c.vehicle_id = p.vehicle_id AND c.status = 'delivered' AND c.delivered_at = p.created_at) AS creditors
       FROM payouts p LEFT JOIN agents a ON a.user_id = p.agent_id
       WHERE (? IS NULL OR p.status = ?) ORDER BY p.created_at DESC LIMIT 500`,
    )
    .bind(status, status)
    .all<Record<string, unknown> & { creditors: string | null }>();
  return results.map((row) => ({
    ...row,
    creditors: JSON.parse(row.creditors ?? '[]') as unknown[],
  }));
}

export async function listInvoices(db: D1Database, partnerId: string | null): Promise<unknown[]> {
  const { results } = await db
    .prepare(
      `SELECT i.id, i.partner_id, p.legal_name, i.number, i.issued_at, i.net_kurus, i.kdv_kurus,
         i.kdv_withholding_tenths, i.kdv_withheld_kurus, i.total_kurus, i.paid_kurus, i.status,
         i.created_by, i.payment_notice_at, i.payment_notice_ref, i.payment_notice_amount_kurus,
         i.payment_notice_value_date, i.payment_notice_note,
         (SELECT count(*) FROM invoice_lines l WHERE l.invoice_id = i.id) AS cases
       FROM invoices i JOIN partners p ON p.id = i.partner_id
       WHERE (? IS NULL OR i.partner_id = ?) ORDER BY i.issued_at DESC LIMIT 500`,
    )
    .bind(partnerId, partnerId)
    .all();
  return results;
}

/** Delivered cases per partner that have no invoice yet, oldest delivery first (VUK: 7 days). */
export async function uninvoiced(db: D1Database): Promise<unknown[]> {
  const { results } = await db
    .prepare(
      `SELECT p.id AS partner_id, p.legal_name, count(*) AS cases, sum(c.fee_kurus) AS net_kurus,
         min(c.delivered_at) AS oldest_delivery
       FROM cases c JOIN partners p ON p.id = c.partner_id
       WHERE c.status = 'delivered' AND NOT EXISTS (SELECT 1 FROM invoice_lines l WHERE l.case_id = c.id)
       GROUP BY p.id ORDER BY oldest_delivery`,
    )
    .all();
  return results;
}

export interface ReviewDetail {
  item: {
    id: string;
    kind: string;
    subject_id: string;
    detail: Record<string, unknown>;
    created_at: number;
  };
  /** For identity reviews: the case and its vehicle as recorded. */
  case?: unknown;
  vehicle?: unknown;
  /** For deliveries: the claim, its sightings and evidence, and the cases it would deliver. */
  claim?: unknown;
  sightings?: unknown[];
  evidence?: unknown[];
  cases?: unknown[];
  /** For deliveries: what to look at twice before confirming (docs/DESIGN.md §6, anti-fraud). */
  signals?: DeliverySignals;
  /** For a vehicle in custody: since when, and the deliveries that put it there. */
  custody?: {
    since: number | null;
    deliveries: { legal_name: string; external_ref: string; delivered_at: number }[];
  };
}

export interface DeliverySignals {
  /** From the claim to the first sighting; a report minutes after claiming deserves a look. */
  seconds_to_sighting: number | null;
  /** From the nearest sighting to the nearest place a creditor gave with coordinates. */
  nearest_place_m: number | null;
  agent_deliveries: number;
  agent_strikes: number;
}

/** Great-circle distance in metres. */
export function distanceMetres(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): number {
  const rad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return Math.round(2 * 6_371_000 * Math.asin(Math.min(1, Math.sqrt(h))));
}

export async function reviewDetail(
  db: D1Database,
  reviewId: string,
): Promise<Result<ReviewDetail>> {
  const item = await db
    .prepare(
      `SELECT id, kind, subject_id, detail, created_at FROM review_items WHERE id = ? AND status = 'open'`,
    )
    .bind(reviewId)
    .first<{ id: string; kind: string; subject_id: string; detail: string; created_at: number }>();
  if (!item) return fail('not_found');
  const base = { ...item, detail: JSON.parse(item.detail) as Record<string, unknown> };
  if (item.kind === 'delivery') {
    const claim = await db
      .prepare(
        `SELECT c.id, c.vehicle_id, c.agent_id, a.legal_name AS agent_name, c.state, c.claimed_at, c.expires_at,
           v.make, v.model, v.vin, (SELECT plate FROM vehicle_plates WHERE vehicle_id = v.id AND valid_to IS NULL) AS plate
         FROM claims c JOIN vehicles v ON v.id = c.vehicle_id LEFT JOIN agents a ON a.user_id = c.agent_id
         WHERE c.id = ?`,
      )
      .bind(item.subject_id)
      .first<{ vehicle_id: string; agent_id: string; claimed_at: number }>();
    if (!claim) return fail('not_found');
    const [sightings, evidence, cases, places, agent] = await Promise.all([
      db
        .prepare(
          'SELECT lat, lng, accuracy_m, taken_at, received_at FROM sightings WHERE claim_id = ? ORDER BY received_at',
        )
        .bind(item.subject_id)
        .all(),
      db
        .prepare(
          `SELECT e.id, e.kind, e.file_ref, e.sha256, e.exif_time, e.exif_lat, e.exif_lng, e.status, e.created_at,
             x.file_ref IS NOT NULL AS erased
           FROM evidence e LEFT JOIN erased_files x ON x.file_ref = e.file_ref
           WHERE e.claim_id = ? ORDER BY e.created_at`,
        )
        .bind(item.subject_id)
        .all(),
      db
        .prepare(
          `SELECT c.id, p.legal_name, c.external_ref, c.fee_kurus, c.icra_office, c.icra_file_no
           FROM cases c JOIN partners p ON p.id = c.partner_id WHERE c.vehicle_id = ? AND c.status = 'active'`,
        )
        .bind(claim.vehicle_id)
        .all(),
      db
        .prepare(
          `SELECT cp.lat, cp.lng FROM case_places cp JOIN cases c ON c.id = cp.case_id
           WHERE c.vehicle_id = ? AND c.status = 'active' AND cp.lat IS NOT NULL AND cp.lng IS NOT NULL`,
        )
        .bind(claim.vehicle_id)
        .all<{ lat: number; lng: number }>(),
      db
        .prepare(
          `SELECT a.strikes,
             (SELECT count(*) FROM claims c WHERE c.agent_id = a.user_id AND c.close_reason = 'delivered') AS deliveries
           FROM agents a WHERE a.user_id = ?`,
        )
        .bind(claim.agent_id)
        .first<{ strikes: number; deliveries: number }>(),
    ]);
    const seen = sightings.results as { lat: number; lng: number; received_at: number }[];
    let nearest: number | null = null;
    for (const sighting of seen) {
      for (const place of places.results) {
        const metres = distanceMetres(sighting, place);
        if (nearest === null || metres < nearest) nearest = metres;
      }
    }
    const first = seen[0];
    return ok({
      item: base,
      claim,
      sightings: sightings.results,
      evidence: evidence.results,
      cases: cases.results,
      signals: {
        seconds_to_sighting: first ? Math.max(0, first.received_at - claim.claimed_at) : null,
        nearest_place_m: nearest,
        agent_deliveries: agent?.deliveries ?? 0,
        agent_strikes: agent?.strikes ?? 0,
      },
    });
  }
  const row = await db
    .prepare(
      `SELECT c.id, c.partner_id, p.legal_name, c.vehicle_id, c.external_ref, c.vehicle_snapshot, c.status
       FROM cases c JOIN partners p ON p.id = c.partner_id WHERE c.id = ?`,
    )
    .bind(item.subject_id)
    .first<{ vehicle_id: string; vehicle_snapshot: string }>();
  if (!row) return fail('not_found');
  const vehicle = await db
    .prepare(
      `SELECT v.id, v.vin, v.make, v.model, v.year, v.colour,
         (SELECT plate FROM vehicle_plates WHERE vehicle_id = v.id AND valid_to IS NULL) AS plate
       FROM vehicles v WHERE v.id = ?`,
    )
    .bind(row.vehicle_id)
    .first();
  let custody: ReviewDetail['custody'];
  if (item.kind === 'in_custody') {
    const [since, deliveries] = await Promise.all([
      db
        .prepare('SELECT custody_since FROM vehicles WHERE id = ?')
        .bind(row.vehicle_id)
        .first<{ custody_since: number | null }>(),
      db
        .prepare(
          `SELECT p.legal_name, c.external_ref, c.delivered_at FROM cases c
           JOIN partners p ON p.id = c.partner_id
           WHERE c.vehicle_id = ? AND c.status = 'delivered' ORDER BY c.delivered_at DESC LIMIT 20`,
        )
        .bind(row.vehicle_id)
        .all<{ legal_name: string; external_ref: string; delivered_at: number }>(),
    ]);
    custody = { since: since?.custody_since ?? null, deliveries: deliveries.results };
  }
  return ok({
    item: base,
    case: { ...row, vehicle_snapshot: JSON.parse(row.vehicle_snapshot) as unknown },
    vehicle,
    ...(custody ? { custody } : {}),
  });
}

// ---------------------------------------------------------------------------------------------
// Vehicles, for staff: one row per physical vehicle with every creditor's case on it.

export interface VehicleRow {
  id: string;
  vin: string | null;
  make: string;
  model: string;
  year: number | null;
  colour: string | null;
  plate: string | null;
  custody_since: number | null;
  open_cases: number;
  waiting_cases: number;
  claimed: number;
  last_change: number;
}

const VEHICLE_ROW = `SELECT v.id, v.vin, v.make, v.model, v.year, v.colour, v.custody_since,
    (SELECT plate FROM vehicle_plates vp WHERE vp.vehicle_id = v.id
       ORDER BY vp.valid_to IS NULL DESC, vp.valid_from DESC LIMIT 1) AS plate,
    (SELECT count(*) FROM cases c WHERE c.vehicle_id = v.id AND c.status = 'active') AS open_cases,
    (SELECT count(*) FROM cases c WHERE c.vehicle_id = v.id AND c.status = 'pending_identity') AS waiting_cases,
    EXISTS (SELECT 1 FROM claims cl WHERE cl.vehicle_id = v.id AND cl.closed_at IS NULL) AS claimed,
    max(v.updated_at, ifnull((SELECT max(c.updated_at) FROM cases c WHERE c.vehicle_id = v.id), 0)) AS last_change
  FROM vehicles v`;

/**
 * Vehicles by plate (current or earlier) or chassis number, exact after normalising; with no
 * query, the most recently changed. Staff see every creditor's case; partners never do.
 */
export type VehicleState = 'custody' | 'waiting' | 'agents';

/** Which vehicles are in each state, for the list's tabs. */
const VEHICLE_STATE: Record<VehicleState, string> = {
  custody: 'v.custody_since IS NOT NULL',
  waiting: `EXISTS (SELECT 1 FROM cases c WHERE c.vehicle_id = v.id AND c.status = 'pending_identity')`,
  agents: `v.custody_since IS NULL AND EXISTS (SELECT 1 FROM cases c WHERE c.vehicle_id = v.id AND c.status = 'active')`,
};

export async function vehicleCounts(db: D1Database): Promise<Record<VehicleState, number>> {
  const row = await db
    .prepare(
      `SELECT ${(Object.keys(VEHICLE_STATE) as VehicleState[])
        .map((k) => `(SELECT count(*) FROM vehicles v WHERE ${VEHICLE_STATE[k]}) AS ${k}`)
        .join(', ')}`,
    )
    .first<Record<VehicleState, number>>();
  return row ?? { custody: 0, waiting: 0, agents: 0 };
}

export async function searchVehicles(
  db: D1Database,
  query: string,
  state: VehicleState | null = null,
): Promise<VehicleRow[]> {
  const q = typeof query === 'string' ? query.trim().slice(0, 40) : '';
  const where = state && state in VEHICLE_STATE ? VEHICLE_STATE[state] : null;
  if (!q) {
    const { results } = await db
      .prepare(
        `${VEHICLE_ROW}${where ? ` WHERE ${where}` : ''} ORDER BY last_change DESC LIMIT 100`,
      )
      .all<VehicleRow>();
    return results;
  }
  const plate = normalizePlate(q);
  const vin = normalizeVin(q);
  const { results } = await db
    .prepare(
      `${VEHICLE_ROW}
       WHERE v.id IN (SELECT vehicle_id FROM vehicle_plates WHERE plate = ?)
          OR v.vin = ? OR (length(?) >= 6 AND v.vin LIKE '%' || ?)
       ORDER BY last_change DESC LIMIT 25`,
    )
    .bind(plate ?? '', vin ?? '', q.toUpperCase(), q.toUpperCase())
    .all<VehicleRow>();
  return results;
}

export interface VehicleDetail {
  vehicle: VehicleRow;
  plates: { plate: string; valid_from: number; valid_to: number | null }[];
  cases: {
    id: string;
    partner_id: string;
    legal_name: string;
    external_ref: string;
    status: string;
    fee_kurus: number;
    created_at: number;
    /** Null for a standing case: it doesn't expire. */
    expires_at: number | null;
    standing: number;
    delivered_at: number | null;
    closed_reason: string | null;
    review_id: string | null;
    review_kind: string | null;
  }[];
  claims: {
    id: string;
    agent_name: string | null;
    state: string;
    claimed_at: number;
    expires_at: number;
    closed_at: number | null;
    close_reason: string | null;
    review_id: string | null;
  }[];
  payouts: { id: string; status: string; gross_kurus: number; created_at: number }[];
}

export async function vehicleDetail(
  db: D1Database,
  vehicleId: string,
): Promise<Result<VehicleDetail>> {
  const vehicle = await db
    .prepare(`${VEHICLE_ROW} WHERE v.id = ?`)
    .bind(vehicleId)
    .first<VehicleRow>();
  if (!vehicle) return fail('not_found');
  const [plates, cases, claims, payouts] = await Promise.all([
    db
      .prepare(
        'SELECT plate, valid_from, valid_to FROM vehicle_plates WHERE vehicle_id = ? ORDER BY valid_from DESC',
      )
      .bind(vehicleId)
      .all<VehicleDetail['plates'][number]>(),
    db
      .prepare(
        `SELECT c.id, c.partner_id, p.legal_name, c.external_ref, c.status, c.fee_kurus, c.created_at,
           CASE WHEN c.standing = 1 THEN NULL ELSE c.expires_at END AS expires_at, c.standing,
           c.delivered_at, c.closed_reason,
           (SELECT r.id FROM review_items r WHERE r.subject_id = c.id AND r.status = 'open' LIMIT 1) AS review_id,
           (SELECT r.kind FROM review_items r WHERE r.subject_id = c.id AND r.status = 'open' LIMIT 1) AS review_kind
         FROM cases c JOIN partners p ON p.id = c.partner_id
         WHERE c.vehicle_id = ? ORDER BY c.created_at DESC LIMIT 100`,
      )
      .bind(vehicleId)
      .all<VehicleDetail['cases'][number]>(),
    db
      .prepare(
        `SELECT cl.id, a.legal_name AS agent_name, cl.state, cl.claimed_at, cl.expires_at, cl.closed_at,
           cl.close_reason,
           (SELECT r.id FROM review_items r WHERE r.subject_id = cl.id AND r.kind = 'delivery' AND r.status = 'open') AS review_id
         FROM claims cl LEFT JOIN agents a ON a.user_id = cl.agent_id
         WHERE cl.vehicle_id = ? ORDER BY cl.claimed_at DESC LIMIT 50`,
      )
      .bind(vehicleId)
      .all<VehicleDetail['claims'][number]>(),
    db
      .prepare(
        'SELECT id, status, gross_kurus, created_at FROM payouts WHERE vehicle_id = ? ORDER BY created_at DESC',
      )
      .bind(vehicleId)
      .all<VehicleDetail['payouts'][number]>(),
  ]);
  return ok({
    vehicle,
    plates: plates.results,
    cases: cases.results,
    claims: claims.results,
    payouts: payouts.results,
  });
}

/**
 * Staff say a vehicle has left the custodian car park (released to its owner, sold at auction,
 * moved under another order): agents may look for it again. Every case that waited only because
 * of custody goes to agents; one still waiting for another check keeps waiting for it.
 */
export async function releaseCustody(
  db: D1Database,
  staffId: string,
  vehicleId: string,
  reason: string,
  at: number,
): Promise<Result<{ cases: number }>> {
  const why = typeof reason === 'string' ? reason.trim() : '';
  if (!why || why.length > 200) return fail('invalid_reason');
  const vehicle = await db
    .prepare('SELECT custody_since FROM vehicles WHERE id = ?')
    .bind(vehicleId)
    .first<{ custody_since: number | null }>();
  if (!vehicle) return fail('not_found');
  if (vehicle.custody_since === null) return fail('not_in_custody');
  const results = await db.batch([
    db
      .prepare(
        'UPDATE vehicles SET custody_since = NULL, updated_at = ? WHERE id = ? AND custody_since IS NOT NULL',
      )
      .bind(at, vehicleId),
    db
      .prepare(
        `UPDATE cases SET status = 'active', updated_at = ?
         WHERE vehicle_id = ? AND status = 'pending_identity'
           AND EXISTS (SELECT 1 FROM review_items r WHERE r.subject_id = cases.id
                       AND r.kind = 'in_custody' AND r.status = 'open')
           AND NOT EXISTS (SELECT 1 FROM review_items r WHERE r.subject_id = cases.id
                           AND r.kind != 'in_custody' AND r.status = 'open')`,
      )
      .bind(at, vehicleId),
    db
      .prepare(
        `UPDATE review_items SET status = 'resolved', resolved_by = ?, resolved_at = ?
         WHERE kind = 'in_custody' AND status = 'open'
           AND subject_id IN (SELECT id FROM cases WHERE vehicle_id = ?)`,
      )
      .bind(staffId, at, vehicleId),
    auditStatementIf(
      db,
      at,
      `staff:${staffId}`,
      'vehicle.left_custody',
      `vehicle:${vehicleId}`,
      { reason: why, custody_since: vehicle.custody_since },
      'EXISTS (SELECT 1 FROM vehicles WHERE id = ? AND custody_since IS NULL AND updated_at = ?)',
      vehicleId,
      at,
    ),
  ]);
  if (results[0]?.meta.changes !== 1) return fail('conflict_retry');
  return ok({ cases: results[1]?.meta.changes ?? 0 });
}

/**
 * Staff settle an identity review.
 * - accept: the partner's account is right. The plate moves to the case's vehicle (closing it on
 *   any other); a missing VIN is set from `vin`, joining the vehicle that already has it. If that
 *   vehicle is in custody, the case waits for the custody decision next.
 *   For a vehicle in custody, accept means it has left the car park (`reason` says how staff
 *   know): see releaseCustody.
 * - reject: the case is closed as withdrawn and the partner told why.
 */
export async function resolveIdentity(
  db: D1Database,
  staffId: string,
  reviewId: string,
  decision:
    { action: 'accept'; vin?: string; reason?: string } | { action: 'reject'; reason: string },
  at: number,
): Promise<Result<{ case_status: string }>> {
  const item = await db
    .prepare(`SELECT id, kind, subject_id FROM review_items WHERE id = ? AND status = 'open'`)
    .bind(reviewId)
    .first<{ id: string; kind: string; subject_id: string }>();
  if (!item || item.kind === 'delivery') return fail('not_found');
  const kase = await db
    .prepare(
      'SELECT id, partner_id, vehicle_id, external_ref, vehicle_snapshot, status FROM cases WHERE id = ?',
    )
    .bind(item.subject_id)
    .first<{
      id: string;
      partner_id: string;
      vehicle_id: string;
      external_ref: string;
      vehicle_snapshot: string;
      status: string;
    }>();
  if (kase?.status !== 'pending_identity') return fail('case_not_pending');
  if (item.kind === 'in_custody' && decision.action === 'accept') {
    const released = await releaseCustody(db, staffId, kase.vehicle_id, decision.reason ?? '', at);
    if (!released.ok) return released;
    const after = await db
      .prepare('SELECT status FROM cases WHERE id = ?')
      .bind(kase.id)
      .first<{ status: string }>();
    return ok({ case_status: after?.status ?? 'active' });
  }
  const resolve = db
    .prepare(
      `UPDATE review_items SET status = 'resolved', resolved_by = ?, resolved_at = ? WHERE id = ?`,
    )
    .bind(staffId, at, reviewId);

  if (decision.action === 'reject') {
    const reason = decision.reason.trim();
    if (!reason || reason.length > 200) return fail('invalid_reason');
    await db.batch([
      db
        .prepare(
          `UPDATE cases SET status = 'withdrawn', closed_reason = ?, updated_at = ? WHERE id = ?`,
        )
        .bind(
          `${item.kind === 'in_custody' ? 'in custody' : 'identity rejected'}: ${reason}`,
          at,
          kase.id,
        ),
      // The case is closed: nothing else about it is left to check.
      db
        .prepare(
          `UPDATE review_items SET status = 'resolved', resolved_by = ?, resolved_at = ? WHERE subject_id = ? AND status = 'open'`,
        )
        .bind(staffId, at, kase.id),
      outboxStatement(db, at, kase.partner_id, 'case.rejected', {
        case_id: kase.id,
        external_ref: kase.external_ref,
        reason,
      }),
      auditStatement(db, at, `staff:${staffId}`, 'identity.rejected', `case:${kase.id}`, {
        reason,
      }),
    ]);
    return ok({ case_status: 'withdrawn' });
  }

  const snapshot = JSON.parse(kase.vehicle_snapshot) as {
    vin: string | null;
    plate: string;
    make: string;
    model: string;
    year: number | null;
    colour: string | null;
  };
  const statements: D1PreparedStatement[] = [];
  const current = await db
    .prepare('SELECT vin FROM vehicles WHERE id = ?')
    .bind(kase.vehicle_id)
    .first<{ vin: string | null }>();
  // The VIN staff confirm: theirs, else the partner's, else the one the vehicle already has.
  const vin = normalizeVin(decision.vin ?? snapshot.vin ?? current?.vin ?? '');
  if (!vin) return fail('invalid_vin');
  let vehicleId: string;
  const holder = await db
    .prepare('SELECT id FROM vehicles WHERE vin = ?')
    .bind(vin)
    .first<{ id: string }>();
  if (holder) {
    // The vehicle is known under this VIN: the case joins it.
    vehicleId = holder.id;
  } else if (!current?.vin) {
    vehicleId = kase.vehicle_id;
    statements.push(
      db
        .prepare('UPDATE vehicles SET vin = ?, updated_at = ? WHERE id = ?')
        .bind(vin, at, vehicleId),
    );
  } else {
    // Linked by plate to another vehicle, but staff say it is a different one.
    vehicleId = newId();
    statements.push(
      db
        .prepare(
          'INSERT INTO vehicles (id, vin, make, model, year, colour, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
        )
        .bind(
          vehicleId,
          vin,
          snapshot.make,
          snapshot.model,
          snapshot.year,
          snapshot.colour,
          at,
          at,
        ),
    );
  }
  // The plate goes to this vehicle, and off any other, unless it is already there.
  const plateHere = await db
    .prepare(
      'SELECT 1 AS yes FROM vehicle_plates WHERE vehicle_id = ? AND plate = ? AND valid_to IS NULL',
    )
    .bind(vehicleId, snapshot.plate)
    .first();
  if (!plateHere) {
    statements.push(
      db
        .prepare(
          'UPDATE vehicle_plates SET valid_to = ? WHERE valid_to IS NULL AND (plate = ? OR vehicle_id = ?)',
        )
        .bind(at, snapshot.plate, vehicleId),
      db
        .prepare('INSERT INTO vehicle_plates (vehicle_id, plate, valid_from) VALUES (?, ?, ?)')
        .bind(vehicleId, snapshot.plate, at),
    );
  }
  // Known now, the vehicle may be one already in a custodian car park: then custody is next.
  const custody = await custodyReview(db, vehicleId);
  const status = custody ? 'pending_identity' : 'active';
  statements.push(
    db
      .prepare(`UPDATE cases SET vehicle_id = ?, status = ?, updated_at = ? WHERE id = ?`)
      .bind(vehicleId, status, at, kase.id),
    resolve,
    // Other reviews of the same case are settled by the same decision.
    db
      .prepare(
        `UPDATE review_items SET status = 'resolved', resolved_by = ?, resolved_at = ? WHERE subject_id = ? AND status = 'open'`,
      )
      .bind(staffId, at, kase.id),
    ...(custody ? [reviewStatement(db, custody.kind, kase.id, custody.detail, at)] : []),
    auditStatement(db, at, `staff:${staffId}`, 'identity.accepted', `case:${kase.id}`, {
      vehicle: vehicleId,
      ...(custody ? { in_custody: true } : {}),
    }),
  );
  try {
    await db.batch(statements);
  } catch (error) {
    if (error instanceof Error && /UNIQUE constraint failed/.test(error.message)) {
      // The partner already has an open case on the vehicle this one would join.
      return fail('duplicate_case');
    }
    throw error;
  }
  return ok({ case_status: status });
}

/** Partner details staff keep up to date: tax data for invoices, the re-confirm window. */
export async function updatePartner(
  db: D1Database,
  staffId: string,
  partnerId: string,
  input: {
    legalName: string;
    vkn: string | null;
    taxOffice: string | null;
    kepAddress: string | null;
    eInvoice: boolean;
    reconfirmDays: number;
    /** Left out, unchanged. */
    kdvWithholdingTenths?: number;
  },
  at: number,
): Promise<Result<null>> {
  if (!input.legalName.trim()) return fail('missing_legal_name');
  const tenths = input.kdvWithholdingTenths;
  if (tenths !== undefined && !(Number.isInteger(tenths) && tenths >= 0 && tenths <= 10)) {
    return fail('invalid_kdv_withholding');
  }
  if (input.vkn !== null && !/^\d{10,11}$/.test(input.vkn)) return fail('invalid_vkn');
  // One partner per tax number, as at approval.
  if (input.vkn !== null) {
    const other = await db
      .prepare('SELECT 1 AS yes FROM partners WHERE vkn = ? AND id != ?')
      .bind(input.vkn, partnerId)
      .first();
    if (other) return fail('vkn_exists');
  }
  if (!(
    Number.isInteger(input.reconfirmDays) &&
    input.reconfirmDays >= 1 &&
    input.reconfirmDays <= 90
  )) {
    return fail('invalid_reconfirm_days');
  }
  const result = await db.batch([
    db
      .prepare(
        `UPDATE partners SET legal_name = ?, vkn = ?, tax_office = ?, kep_address = ?, e_invoice = ?,
           reconfirm_days = ?, kdv_withholding_tenths = coalesce(?, kdv_withholding_tenths),
           updated_at = ? WHERE id = ?`,
      )
      .bind(
        input.legalName.trim(),
        input.vkn,
        input.taxOffice,
        input.kepAddress,
        input.eInvoice ? 1 : 0,
        input.reconfirmDays,
        tenths ?? null,
        at,
        partnerId,
      ),
    auditIfChanged(db, at, `staff:${staffId}`, 'partner.updated', `partner:${partnerId}`, {
      ...(tenths === undefined ? {} : { kdv_withholding_tenths: tenths }),
    }),
  ]);
  return result[0]?.meta.changes === 1 ? ok(null) : fail('not_found');
}

/** A field is never deleted (stored values keep their meaning); it is retired. */
export async function deprecateField(
  db: D1Database,
  staffId: string,
  fieldId: string,
  at: number,
): Promise<Result<null>> {
  const result = await db.batch([
    db
      .prepare(
        'UPDATE field_definitions SET deprecated_at = ? WHERE id = ? AND deprecated_at IS NULL',
      )
      .bind(at, fieldId),
    auditIfChanged(db, at, `staff:${staffId}`, 'field.deprecated', `field:${fieldId}`),
  ]);
  return result[0]?.meta.changes === 1 ? ok(null) : fail('not_found');
}

/**
 * Staff confirm the agent's IBAN is in the agent's own name (bank name check, or a test transfer
 * the agent read back). Payouts are ordered only to a verified IBAN.
 */
export async function verifyAgentIban(
  db: D1Database,
  staffId: string,
  agentId: string,
  iban: string,
  at: number,
): Promise<Result<null>> {
  // The IBAN the staff member checked: if the agent changed it meanwhile, nothing is verified.
  const results = await db.batch([
    db
      .prepare(
        `UPDATE agents SET iban_verified_at = ?, updated_at = ?
         WHERE user_id = ? AND iban = ? AND iban IS NOT NULL`,
      )
      .bind(at, at, agentId, iban),
    auditIfChanged(db, at, `staff:${staffId}`, 'agent.iban_verified', `agent:${agentId}`),
  ]);
  return results[0]?.meta.changes === 1 ? ok(null) : fail('iban_changed');
}

export interface AuditRow {
  id: string;
  at: number;
  actor: string;
  action: string;
  subject: string;
  detail: Record<string, unknown>;
}

const AUDIT_FILTER = /^[A-Za-z0-9_.:/@-]{1,120}$/;

/**
 * The audit log, newest first: who did what to what (docs/DESIGN.md §7, Audit). Filter by the
 * exact subject ("partner:<id>", "claim:<id>") or actor ("staff:<id>", "agent:<id>"); page with
 * `before`, the `at` of the last row seen.
 */
export async function auditLog(
  db: D1Database,
  query: { subject?: string; actor?: string; before?: number; limit?: number },
): Promise<Result<{ events: AuditRow[]; next_before: number | null }>> {
  const subject = query.subject?.trim() ? query.subject.trim() : null;
  const actor = query.actor?.trim() ? query.actor.trim() : null;
  if (
    (subject !== null && !AUDIT_FILTER.test(subject)) ||
    (actor !== null && !AUDIT_FILTER.test(actor))
  ) {
    return fail('invalid_filter');
  }
  const before =
    query.before !== undefined && Number.isFinite(query.before) ? Math.floor(query.before) : null;
  const limit = Math.min(Math.max(Math.floor(query.limit ?? 100) || 100, 1), 200);
  const { results } = await db
    .prepare(
      `SELECT id, at, actor, action, subject, detail FROM audit_events
       WHERE (? IS NULL OR subject = ?) AND (? IS NULL OR actor = ?) AND (? IS NULL OR at < ?)
       ORDER BY at DESC, id LIMIT ?`,
    )
    .bind(subject, subject, actor, actor, before, before, limit + 1)
    .all<Omit<AuditRow, 'detail'> & { detail: string }>();
  const page = results.slice(0, limit);
  const parse = (text: string): Record<string, unknown> => {
    try {
      const value = JSON.parse(text) as unknown;
      return typeof value === 'object' && value !== null ? (value as Record<string, unknown>) : {};
    } catch {
      return {};
    }
  };
  return ok({
    events: page.map((row) => ({ ...row, detail: parse(row.detail) })),
    next_before: results.length > limit ? (page.at(-1)?.at ?? null) : null,
  });
}
