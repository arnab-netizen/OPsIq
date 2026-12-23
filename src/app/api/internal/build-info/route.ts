/**
 * Build provenance endpoint (owner decision F08, 2026-12-23: KEEP anonymous).
 *
 * The ONLY authorised public disclosure is:
 *   - `commit`      the exact deployed Git commit SHA (40 hex characters)
 *   - `environment` normalised classification: production | preview | development
 *
 * Nothing else is authorised: no timestamp, route version, branch, repository, URL, database, infrastructure,
 * dependency, authentication or customer information. The body is built field by field from these two validated
 * values; no environment object, configuration or diagnostic result is ever serialised.
 *
 * Missing or malformed provenance answers 503 with a fixed, non-disclosing body and NEVER a fabricated identity, so every
 * release/acceptance gate that reads this endpoint fails closed. Responses are never cached, so a release transition cannot
 * serve a stale identity. The handler has no side effects and reads no request data.
 *
 * This is the application-reported identity. The authenticated hosting-provider deployment API remains the independent
 * authority for deployment id, status and production alias; where both are required they must agree and a discrepancy blocks
 * release acceptance. The decision is to be reviewed again if repository visibility, infrastructure architecture or
 * security requirements materially change. It does not close A-01 or relax any diagnostic-credential restriction.
 */

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const NO_STORE = { "cache-control": "no-store, max-age=0", "x-content-type-options": "nosniff" } as const;
const SHA_PATTERN = /^[0-9a-f]{40}$/;
const ENVIRONMENTS = new Set(["production", "preview", "development"]);

export function resolveProvenance(env: Record<string, string | undefined>): { commit: string; environment: string } | null {
  const commit = (env.VERCEL_GIT_COMMIT_SHA ?? "").trim().toLowerCase();
  const environment = (env.VERCEL_ENV ?? "").trim().toLowerCase();
  if (!SHA_PATTERN.test(commit) || !ENVIRONMENTS.has(environment)) return null;
  return { commit, environment };
}

export const GET = async (): Promise<Response> => {
  const provenance = resolveProvenance(process.env);
  if (!provenance) {
    return Response.json({ error: "provenance_unavailable" }, { status: 503, headers: NO_STORE });
  }
  return Response.json({ commit: provenance.commit, environment: provenance.environment }, { status: 200, headers: NO_STORE });
};
