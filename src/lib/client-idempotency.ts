/**
 * Client-side idempotency key generation
 *
 * Generates unique idempotency keys for POST requests.
 * Safe for browser use - no Node.js dependencies.
 * No sensitive data included in key.
 */

/**
 * Generate a client-side idempotency key
 *
 * Format: prefix-uuid
 * Example: diagnosis-550e8400-e29b-41d4-a716-446655440000
 *
 * @param prefix - Operation prefix (e.g., "diagnosis", "evidence", "decision")
 * @returns Unique idempotency key
 */
export function createClientIdempotencyKey(prefix: string): string {
  // Prefer crypto.randomUUID if available (modern browsers)
  if (typeof crypto !== "undefined" && crypto.randomUUID) {
    return `${prefix}-${crypto.randomUUID()}`;
  }

  // Fallback for environments without crypto.randomUUID
  // Format: prefix-timestamp-random
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).slice(2);
  return `${prefix}-${timestamp}-${random}`;
}

/** Matches the server record lifetime (idempotency.ts default expirationMinutes = 24h). */
const UNRESOLVED_TTL_MS = 24 * 60 * 60 * 1000;
const STORE = "opsiq.idempotency.unresolved";
type Entry = { key: string; at: number };
const objectBodyKeys = new WeakMap<object, string>();
/** Requests currently in flight per key: a duplicate's refusal must not consume a key whose original is still running. */
const inflight = new Map<string, number>();

let mem: Record<string, Entry> | null = null;
function readStore(now: number): Record<string, Entry> {
  if (!mem) {
    try { mem = JSON.parse(globalThis.sessionStorage?.getItem(STORE) ?? "{}") as Record<string, Entry>; } catch { mem = {}; }
  }
  for (const [k, v] of Object.entries(mem)) if (!v || now - v.at > UNRESOLVED_TTL_MS) delete mem[k];
  return mem;
}
function writeStore(all: Record<string, Entry>): void {
  mem = all;
  try { globalThis.sessionStorage?.setItem(STORE, JSON.stringify(all)); } catch { /* best-effort (private mode / quota) */ }
}

/**
 * fetch that sends an `idempotency-key` header, retaining the key for as long as the operation is UNRESOLVED.
 * - Unresolved = no response received (network error, response lost, page refreshed mid-flight) or a retryable
 *   response (5xx, 408, 429): the server may or may not have executed it, so the same key is reused by any later
 *   identical submission (same prefix, method, URL, body) — up to the 24h server record lifetime, across refreshes
 *   (sessionStorage). The server then replays the recorded result instead of executing twice.
 * - A 2xx completes the operation and a definitive refusal (other 4xx) ends the attempt: the key is consumed, so
 *   an identical submission afterwards is a deliberate NEW operation, never swallowed as a retry.
 * - A different operation or payload always gets a distinct key. A non-string body (FormData) is keyed by object
 *   identity (a file input cannot survive a refresh, so it is not persisted).
 */
export function idempotentFetch(prefix: string, input: string, init: RequestInit = {}): Promise<Response> {
  const now = Date.now();
  let key: string;
  let forget: () => void;
  if (init.body && typeof init.body === "object") {
    const body = init.body;
    key = objectBodyKeys.get(body) ?? createClientIdempotencyKey(prefix);
    objectBodyKeys.set(body, key);
    forget = () => objectBodyKeys.delete(body);
  } else {
    const sig = `${prefix}|${init.method ?? "GET"}|${input}|${typeof init.body === "string" ? init.body : ""}`;
    const all = readStore(now);
    key = all[sig]?.key ?? createClientIdempotencyKey(prefix);
    // Persist BEFORE sending so a refresh/crash mid-flight still has the key.
    all[sig] = { key, at: all[sig]?.at ?? now };
    writeStore(all);
    forget = () => { const cur = readStore(Date.now()); delete cur[sig]; writeStore(cur); };
  }
  const headers = new Headers(init.headers);
  headers.set("idempotency-key", key);
  inflight.set(key, (inflight.get(key) ?? 0) + 1);
  const settle = () => {
    const left = (inflight.get(key) ?? 1) - 1;
    if (left > 0) inflight.set(key, left); else inflight.delete(key);
    return left === 0;
  };
  return fetch(input, { ...init, headers }).then(
    (res) => {
      const unresolved = res.status >= 500 || res.status === 408 || res.status === 429;
      if (settle() && !unresolved) forget();
      return res;
    },
    (err) => { settle(); throw err; },
  );
}
