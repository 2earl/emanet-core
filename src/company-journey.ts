/**
 * A company joining Emanet, as one line both sides read (docs/DESIGN.md §5), the way an agent's
 * application is (src/journey.ts). Six steps, in order:
 *
 *   staff:   1 invitation
 *   company: 2 organization → 3 company details → 4 documents → 5 the agreement
 *   staff:   6 approval (by another admin)
 *
 * The first step not done is the one in hand. The agreement can't be accepted while 2earl's own
 * company details are missing: that is staff's move, though the step is the company's. Sending
 * the agreement back clears the acceptance, so the line returns to step 5 with the reason.
 */
import type { OnboardingStatus } from './onboarding';

export const COMPANY_STEPS = [
  'invite',
  'org',
  'details',
  'documents',
  'agreement',
  'approve',
] as const;
export type CompanyStepKey = (typeof COMPANY_STEPS)[number];

export type CompanyPhase =
  | 'open_link'
  | 'org'
  | 'details'
  | 'documents'
  | 'agreement'
  /** The company is at the agreement, but 2earl's own details aren't set: staff's move. */
  | 'agreement_waits'
  | 'approve'
  | 'active'
  | 'closed';

export interface CompanyFacts {
  status: OnboardingStatus;
  org: boolean;
  details: boolean;
  /** The documents staff require are all uploaded. */
  documents: boolean;
  signed: boolean;
  /** 2earl's company details are set, so the agreement can be accepted. */
  provider: boolean;
}

export interface CompanyJourney {
  steps: {
    key: CompanyStepKey;
    owner: 'company' | 'staff';
    state: 'done' | 'now' | 'todo';
  }[];
  phase: CompanyPhase;
  turn: 'company' | 'staff' | null;
}

export function companyJourneyOf(f: CompanyFacts): CompanyJourney {
  const closed = f.status === 'rejected' || f.status === 'cancelled' || f.status === 'expired';
  const active = f.status === 'approved';
  const claimed = f.status !== 'invited';
  const done: Record<CompanyStepKey, boolean> = {
    invite: true,
    org: f.org,
    details: f.details,
    documents: f.documents,
    agreement: f.signed,
    approve: active,
  };
  const current = closed || active ? null : (COMPANY_STEPS.find((key) => !done[key]) ?? null);
  const steps = COMPANY_STEPS.map((key): CompanyJourney['steps'][number] => ({
    key,
    owner: key === 'invite' || key === 'approve' ? 'staff' : 'company',
    state: active || done[key] ? 'done' : key === current ? 'now' : 'todo',
  }));
  let phase: CompanyPhase;
  if (closed) phase = 'closed';
  else if (active) phase = 'active';
  else if (!claimed) phase = 'open_link';
  else if (current === 'agreement' && !f.provider) phase = 'agreement_waits';
  else phase = current === null || current === 'invite' ? 'approve' : current;
  const turn =
    phase === 'closed' || phase === 'active'
      ? null
      : phase === 'approve' || phase === 'agreement_waits'
        ? 'staff'
        : 'company';
  return { steps, phase, turn };
}
