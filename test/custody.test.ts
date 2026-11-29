import { describe, expect, it } from 'vitest';
import { getCase, upsertCase } from '../src/cases';
import { addEvidence, claimVehicle, listHunts, recordSighting } from '../src/claims';
import {
  listPayouts,
  releaseCustody,
  resolveIdentity,
  reviewDetail,
  searchVehicles,
  vehicleCounts,
  vehicleDetail,
} from '../src/control';
import { confirmDelivery } from '../src/ledger';
import {
  activeAgent,
  activePartner,
  caseInput,
  db,
  payoutRule,
  randomPlate,
  randomVin,
  T0,
  unwrap,
} from './helpers';

const HOUR = 3600;
const hash = () =>
  Array.from(crypto.getRandomValues(new Uint8Array(32)), (b) =>
    b.toString(16).padStart(2, '0'),
  ).join('');

/** One creditor's vehicle, found and delivered to a custodian car park. */
async function inCustody() {
  await payoutRule(5000);
  const a = await activePartner({ default_kurus: 1_000_000, rules: [] });
  const vin = randomVin();
  const plate = randomPlate();
  const first = unwrap(
    await upsertCase(db(), a, caseInput({ vin, plate, external_ref: 'A-1' }), 'u', T0),
  );
  const vehicle = await db()
    .prepare('SELECT id FROM vehicles WHERE vin = ?')
    .bind(vin)
    .first<{ id: string }>();
  const vehicleId = vehicle?.id ?? '';
  const agent = await activeAgent();
  const claim = unwrap(await claimVehicle(db(), agent, vehicleId, T0));
  unwrap(
    await recordSighting(
      db(),
      agent,
      claim.id,
      { lat: 41, lng: 29, taken_at: T0 + HOUR },
      T0 + HOUR,
    ),
  );
  for (const kind of ['scene', 'yediemin_receipt'] as const) {
    unwrap(
      await addEvidence(
        db(),
        agent,
        claim.id,
        { kind, file_ref: `r2://${kind}`, sha256: hash() },
        T0 + 2 * HOUR,
      ),
    );
  }
  unwrap(await confirmDelivery(db(), 'staff-3', claim.id, T0 + 3 * HOUR));
  return { a, vin, plate, first, vehicleId, agent };
}

const openReview = async (caseId: string) =>
  db()
    .prepare(`SELECT id, kind FROM review_items WHERE subject_id = ? AND status = 'open'`)
    .bind(caseId)
    .first<{ id: string; kind: string }>();

const hunted = async (agent: string, vehicleId: string, at: number) =>
  unwrap(await listHunts(db(), agent, {}, at)).some((h) => h.vehicle_id === vehicleId);

describe('a vehicle already in custody', () => {
  it('holds a new case for staff instead of sending it to nobody', async () => {
    const { a, vin, plate, vehicleId, agent } = await inCustody();
    const b = await activePartner({ default_kurus: 1_500_000, rules: [] });

    // Another creditor, and the same creditor again under a new reference.
    const other = unwrap(await upsertCase(db(), b, caseInput({ vin, plate }), 'u', T0 + 5 * HOUR));
    const again = unwrap(
      await upsertCase(db(), a, caseInput({ vin, plate, external_ref: 'A-2' }), 'u', T0 + 5 * HOUR),
    );
    for (const view of [other, again]) {
      // To the partner: being checked, as for any identity question (no oracle, DESIGN §4.3).
      expect(view.status).toBe('pending_identity');
      expect(await openReview(view.id)).toMatchObject({ kind: 'in_custody' });
    }
    expect(await hunted(agent, vehicleId, T0 + 5 * HOUR)).toBe(false);

    // Staff see why, with the delivery that put it there.
    const review = unwrap(await reviewDetail(db(), (await openReview(other.id))?.id ?? ''));
    expect(review.custody?.since).toBe(T0 + 3 * HOUR);
    expect(review.custody?.deliveries.map((d) => d.external_ref)).toEqual(['A-1']);
  });

  it('closes the case when staff say it is still there', async () => {
    const { vin, plate } = await inCustody();
    const b = await activePartner({ default_kurus: 1_500_000, rules: [] });
    const view = unwrap(await upsertCase(db(), b, caseInput({ vin, plate }), 'u', T0 + 5 * HOUR));
    const review = await openReview(view.id);
    expect(
      unwrap(
        await resolveIdentity(
          db(),
          'staff-1',
          review?.id ?? '',
          { action: 'reject', reason: 'We can’t search for this vehicle now.' },
          T0 + 6 * HOUR,
        ),
      ),
    ).toEqual({ case_status: 'withdrawn' });
    expect(unwrap(await getCase(db(), b.id, view.id)).status).toBe('withdrawn');
    const told = await db()
      .prepare(`SELECT payload FROM outbox WHERE partner_id = ? AND type = 'case.rejected'`)
      .bind(b.id)
      .first<{ payload: string }>();
    expect(told?.payload).toContain('We can’t search for this vehicle now.');
  });

  it('goes back to agents when staff say it has left the car park', async () => {
    const { a, vin, plate, vehicleId, agent } = await inCustody();
    const b = await activePartner({ default_kurus: 1_500_000, rules: [] });
    const other = unwrap(await upsertCase(db(), b, caseInput({ vin, plate }), 'u', T0 + 5 * HOUR));
    const again = unwrap(
      await upsertCase(db(), a, caseInput({ vin, plate, external_ref: 'A-2' }), 'u', T0 + 5 * HOUR),
    );
    const review = await openReview(other.id);
    // How staff know is part of the record.
    expect(
      await resolveIdentity(db(), 'staff-1', review?.id ?? '', { action: 'accept' }, T0 + 6 * HOUR),
    ).toMatchObject({ error: 'invalid_reason' });
    expect(
      unwrap(
        await resolveIdentity(
          db(),
          'staff-1',
          review?.id ?? '',
          { action: 'accept', reason: 'Released to the owner by the icra office' },
          T0 + 6 * HOUR,
        ),
      ),
    ).toEqual({ case_status: 'active' });
    // Both waiting cases go to agents together; the vehicle is a hunt again.
    expect(unwrap(await getCase(db(), a.id, again.id)).status).toBe('active');
    expect(await openReview(again.id)).toBeNull();
    expect(await hunted(agent, vehicleId, T0 + 6 * HOUR)).toBe(true);
    expect(await releaseCustody(db(), 'staff-1', vehicleId, 'again', T0 + 7 * HOUR)).toMatchObject({
      error: 'not_in_custody',
    });
  });

  it('sends a case staff identify onto it to the custody decision next', async () => {
    const { plate } = await inCustody();
    const b = await activePartner({ default_kurus: 1_500_000, rules: [] });
    // No VIN: linked by plate, held for staff.
    const view = unwrap(
      await upsertCase(db(), b, caseInput({ vin: '', plate }), 'u', T0 + 5 * HOUR),
    );
    const review = await openReview(view.id);
    expect(review?.kind).toBe('missing_vin');
    expect(
      unwrap(
        await resolveIdentity(
          db(),
          'staff-1',
          review?.id ?? '',
          { action: 'accept' },
          T0 + 6 * HOUR,
        ),
      ),
    ).toEqual({ case_status: 'pending_identity' });
    expect(await openReview(view.id)).toMatchObject({ kind: 'in_custody' });
  });

  it('shows staff the vehicle with every creditor’s case', async () => {
    const { vin, plate, vehicleId } = await inCustody();
    const b = await activePartner({ default_kurus: 1_500_000, rules: [] });
    unwrap(await upsertCase(db(), b, caseInput({ vin, plate }), 'u', T0 + 5 * HOUR));
    const found = await searchVehicles(db(), plate.toLowerCase());
    expect(found.map((v) => v.id)).toEqual([vehicleId]);
    expect(found[0]).toMatchObject({ custody_since: T0 + 3 * HOUR, waiting_cases: 1 });
    expect((await searchVehicles(db(), vin)).map((v) => v.id)).toEqual([vehicleId]);
    // The tabs: in custody (and waiting for staff), not with agents.
    expect((await searchVehicles(db(), '', 'custody')).map((v) => v.id)).toContain(vehicleId);
    expect((await searchVehicles(db(), '', 'waiting')).map((v) => v.id)).toContain(vehicleId);
    expect((await searchVehicles(db(), '', 'agents')).map((v) => v.id)).not.toContain(vehicleId);
    const counts = await vehicleCounts(db());
    expect(counts.custody).toBeGreaterThan(0);
    const detail = unwrap(await vehicleDetail(db(), vehicleId));
    expect(detail.cases.map((c) => [c.status, c.review_kind]).sort()).toEqual([
      ['delivered', null],
      ['pending_identity', 'in_custody'],
    ]);
    expect(detail.claims[0]?.close_reason).toBe('delivered');
    // A standing case shows no expiry to staff either.
    const waiting = detail.cases.find((c) => c.status === 'pending_identity');
    await db().prepare('UPDATE cases SET standing = 1 WHERE id = ?').bind(waiting?.id).run();
    const after = unwrap(await vehicleDetail(db(), vehicleId)).cases.find(
      (c) => c.id === waiting?.id,
    );
    expect(after).toMatchObject({ standing: 1, expires_at: null });
    expect(detail.payouts).toHaveLength(1);
    // The payout says which vehicle and which creditors it waits on.
    const payout = (await listPayouts(db(), null)).find(
      (p) => (p as { id: string }).id === detail.payouts[0]?.id,
    );
    expect(payout).toMatchObject({
      plate,
      creditors: [{ fee_kurus: 1_000_000, paid: 0 }],
    });
  });
});
