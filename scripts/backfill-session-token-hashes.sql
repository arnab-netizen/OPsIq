-- OWNER-AUTHORISED PRODUCTION STEP ONLY. Do not run from an agent session.
-- Rewrites legacy raw session tokens to the hashed form used by new sessions (src/services/auth/session-token.ts:
-- 'h1:' + lower-case hex sha256 of the raw token). Idempotent. Live sessions stay valid: the cookie still holds the raw
-- token, and lookup tries its hash first. After this runs, drop the legacy key from sessionLookupKeys().
-- Rollback: not reversible by design (the raw token is no longer stored); rolling back the application build signs the
-- affected users out, nothing else.
UPDATE sessions
SET token = 'h1:' || encode(sha256(convert_to(token, 'UTF8')), 'hex')
WHERE token NOT LIKE 'h1:%';
