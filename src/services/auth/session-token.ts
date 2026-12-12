/**
 * Session token primitives — the ONLY place a raw session token is turned into the value stored in `sessions.token`.
 *
 * New sessions persist `h1:` + sha256(raw) so a database read cannot be replayed as a cookie. Sessions issued before
 * this change hold the raw token; they stay valid (no live session is invalidated) until an owner-approved backfill
 * rewrites them (`scripts/backfill-session-token-hashes.sql`), after which `sessionLookupKeys` drops the legacy key.
 */
import { createHash, randomBytes } from "node:crypto";

export const SESSION_TOKEN_HASH_PREFIX = "h1:";

export function newSessionToken(): string {
  return randomBytes(32).toString("hex");
}

export function hashSessionToken(raw: string): string {
  return SESSION_TOKEN_HASH_PREFIX + createHash("sha256").update(raw).digest("hex");
}

/**
 * Values a presented cookie may match in `sessions.token`: its hash, and (legacy raw rows only) itself.
 * A cookie that already looks like a stored hash is never matched literally — otherwise someone who read the
 * table could replay a hash as a legacy raw token.
 */
export function sessionLookupKeys(presented: string): string[] {
  const hashed = hashSessionToken(presented);
  return presented.startsWith(SESSION_TOKEN_HASH_PREFIX) ? [hashed] : [hashed, presented];
}
