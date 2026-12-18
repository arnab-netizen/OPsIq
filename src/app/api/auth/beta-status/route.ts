import { canAttemptSignupForm } from "@/domain/beta/admission";
import { getPublicAdmissionMode } from "@/services/beta/public-presentation.service";
import { isAdmissionMode } from "@/services/beta/platform-settings.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/**
 * Tells the signup UI whether public registration is currently open.
 *
 * This is display-only — it exists so the /signup page can show "beta
 * registration closed" instead of a blank/broken form. It carries no
 * authority: POST /api/auth/signup independently re-checks admission
 * server-side on every request via the same canAdmitSignup predicate, so a
 * client cannot spoof this endpoint's response (or skip calling it, or cache
 * a stale "enabled") to open a registration window the server has actually
 * closed.
 *
 * Administration V1 correction: this USED to read raw isPublicBetaEnabled()
 * directly — a second, un-migrated read of the legacy source that would
 * have gone stale the moment an operator changed the admission mode via
 * Administration (e.g. DB says CLOSED, this would still say enabled=true).
 * Now reads the same governed, DB-authoritative-once-bootstrapped settings
 * every other admission decision uses. `enabled` reflects
 * canAttemptSignupForm(mode) — true for INVITE_ONLY (an invited visitor
 * must be able to attempt the form; the server is the authority on whether
 * their specific email is admitted) and OPEN_BETA, false for
 * CLOSED/WAITLIST. This is also what makes the current, real INVITE_ONLY
 * production mode's signup form reachable at all — previously the page's
 * binary `enabled` boolean, driven by the same raw flag, hid the form and
 * disabled submission unconditionally under INVITE_ONLY.
 *
 * Bounded read (root cause of the 2026-12-18 "Task timed out after 300 seconds" on this route): this handler used the
 * shared-client readEffectiveSettings(), which has no pool-acquisition bound and no statement_timeout, so a starved pool
 * or a stale connection held the request until the platform's 300 s ceiling and left the signup form and every public
 * call to action waiting. It now uses the same bounded, route-scoped public read as the homepage
 * (getPublicAdmissionMode: 3 s acquisition bound, 2 s statement timeout, rollback-safe; worst case
 * PUBLIC_ADMISSION_READ_WORST_CASE_MS). If the mode cannot be read the route answers 503 with an explicit unknown
 * state; clients treat that as "unknown" (mode-neutral copy), never as open, invite-only or closed. The same
 * wrapper's value is validated again here so a malformed row can never be reported as a mode.
 */
export const GET = async () => {
  const mode = await getPublicAdmissionMode();
  if (!isAdmissionMode(mode)) {
    return Response.json({ enabled: null, admissionMode: null }, { status: 503, headers: { "Cache-Control": "no-store", "Retry-After": "5" } });
  }
  return Response.json({ enabled: canAttemptSignupForm(mode), admissionMode: mode }, { headers: { "Cache-Control": "no-store" } });
};
