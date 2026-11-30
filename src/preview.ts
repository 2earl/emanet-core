/**
 * Preview (docs/DESIGN.md §23). Until the lawyer and the accountant have signed off, the company
 * details are set and the sign-off gate is on, Emanet is a preview: every app says so on every
 * page, and nobody new is taken in. An agent can't start an application and a company can't ask
 * for an invitation, because there is no legal entity yet to name in the privacy notice, the
 * agreement or an invoice. Development mode lifts the second rule for staff testing with test data.
 */
import { readiness } from './readiness';
import { devModeStatus } from './settings';

export interface ServiceStatus {
  /** True until Emanet is cleared to serve customers. */
  preview: boolean;
  /** Development mode is on: staff are testing, and new people may be taken in. */
  testing: boolean;
}

export async function serviceStatus(
  db: D1Database,
  hasPiiKey: boolean,
  at: number,
): Promise<ServiceStatus> {
  const [ready, dev] = await Promise.all([readiness(db, hasPiiKey), devModeStatus(db, at)]);
  const live = ready.enforced && ready.partners_ready && ready.agents_ready;
  return { preview: !live, testing: dev.active };
}

/** Whether someone new (an agent's application, a company's request) may start now. */
export const takesNewPeople = (status: ServiceStatus): boolean => !status.preview || status.testing;
