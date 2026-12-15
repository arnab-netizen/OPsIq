/**
 * Fixed identifiers/credentials for the delegated-execution journey (management -> supervisor -> worker -> verifier).
 * ALL DATA IS SYNTHETIC: seeded accounts, a seeded business, seeded assignments/tasks, simulated evidence fingerprints and
 * synthetic outcomes. Nothing here is real-business or customer evidence. Shared by scripts/seed-e2e-delegated-journey.ts.
 */
const PW = "password123";
const uid = (n: number) => `d1000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
export const J_WORKSPACE_ID = "d2000000-0000-0000-0000-000000000001";
export const J_BUSINESS_ID = "d3000000-0000-4000-8000-000000000001";
export const J = {
  owner: { email: "journey-owner@staging.local", password: PW, userId: uid(1) },
  supervisor: { email: "journey-supervisor@staging.local", password: PW, userId: uid(2) },
  worker: { email: "journey-worker@staging.local", password: PW, userId: uid(3) },
  worker2: { email: "journey-worker2@staging.local", password: PW, userId: uid(4) },
  verifier: { email: "journey-verifier@staging.local", password: PW, userId: uid(5) },
  /** A second, independent owner-level member: the only person who can verify a final outcome the first owner took part in. */
  owner2: { email: "journey-owner2@staging.local", password: PW, userId: uid(6) },
} as const;
/** Routine operational action assigned to the worker (supervisor may decide up to the granted ceiling). */
export const J_ACTION_ROUTINE = "synthetic-action-routine";
/** Money action assigned to the worker (owner-reserved class). */
export const J_ACTION_FINANCE = "synthetic-action-finance";
export const J_TASK_RESUBMIT = "d4000000-0000-4000-8000-000000000001";
export const J_PROCESS_TASK_KEY = `cp:d3000000-0000-4000-8000-000000000001:synthetic_closing_checklist`;
export const J_PROCESS_TASK_ID = "d7000000-0000-4000-8000-000000000001";
export const J_TASK_REJECT = "d4000000-0000-4000-8000-000000000002";
export const J_TASK_REASSIGN = "d4000000-0000-4000-8000-000000000003";
export const J_SUPERVISOR_CEILING_CENTS = 5000;
