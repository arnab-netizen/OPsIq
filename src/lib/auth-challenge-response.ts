/**
 * Second-step sign-in refusal for a challenge that is unknown, expired or already used.
 *
 * The MFA / passkey challenge routes run BEFORE a session exists (the challenge is the credential), so
 * `withCanonicalEnforcement` cannot wrap them (it requires a verified actor). Each route used to build the same 401
 * literal inline; this is the single definition of that response: fixed operator-safe text (never the thrown error's
 * message, so nothing reveals which part of the challenge failed) and `no-store` so a refusal is never cached.
 * Callers pass only an `UnauthorizedError` they have just caught; every other failure keeps its own mapping.
 */
export const SIGN_IN_EXPIRED_TEXT = "This sign-in has expired. Sign in again.";

export function signInExpiredResponse(): Response {
  const headers = { "cache-control": "no-store" };
  return Response.json({ error: SIGN_IN_EXPIRED_TEXT }, { status: 401, headers });
}
