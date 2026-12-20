/** Fixed identifiers/credentials for the governed financial execution acceptance (SYNTHETIC DATA ONLY). Shared by scripts/seed-e2e-financial-execution.ts. */
const PW = "password123";
const uid = (n: number) => `f0000000-0000-4000-8000-0000000000${String(n).padStart(2, "0")}`;
export const FX_WORKSPACE_ID = "f2000000-0000-0000-0000-000000000001";
export const FX_BUSINESS_ID = "f3000000-0000-4000-8000-000000000001";
export const FX = {
  owner: { email: "fx-owner@staging.local", password: PW, userId: uid(1) },
  worker: { email: "fx-worker@staging.local", password: PW, userId: uid(2) },
  verifier: { email: "fx-verifier@staging.local", password: PW, userId: uid(3) },
} as const;
export const FX_ACTION_KNOWN = "f1000000-0000-4000-8000-000000000001";
export const FX_ACTION_UNKNOWN = "f1000000-0000-4000-8000-000000000002";
export const FX_ACTION_PKG = "f1000000-0000-4000-8000-000000000003";
export const FX_PKG_EXPOSURE_CENTS = 20_000;
export const FX_EXPOSURE_CENTS = 25_000;
export const FX_WORKER_CEILING_CENTS = 50_000;
