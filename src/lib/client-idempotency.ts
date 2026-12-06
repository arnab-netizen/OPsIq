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

const RECENT_WINDOW_MS = 30_000;
const recentKeys = new Map<string, { key: string; at: number }>();
const objectBodyKeys = new WeakMap<object, string>();

/**
 * fetch that sends an `idempotency-key` header. The same operation (same prefix, method, URL and body) re-submitted
 * within 30s (double click, retry after a network error) reuses one key, so the server de-duplicates it; a different
 * operation or payload gets a distinct key. A non-string body (FormData) is keyed by object identity.
 */
export function idempotentFetch(prefix: string, input: string, init: RequestInit = {}): Promise<Response> {
  const now = Date.now();
  let key: string | undefined;
  let forget: () => void = () => {};
  if (init.body && typeof init.body === "object") {
    const body = init.body;
    forget = () => objectBodyKeys.delete(body);
    key = objectBodyKeys.get(init.body) ?? createClientIdempotencyKey(prefix);
    objectBodyKeys.set(init.body, key);
  } else {
    const sig = `${prefix}|${init.method ?? "GET"}|${input}|${typeof init.body === "string" ? init.body : ""}`;
    for (const [k, v] of recentKeys) if (now - v.at > RECENT_WINDOW_MS) recentKeys.delete(k);
    const hit = recentKeys.get(sig);
    key = hit?.key ?? createClientIdempotencyKey(prefix);
    recentKeys.set(sig, { key, at: hit?.at ?? now });
    forget = () => recentKeys.delete(sig);
  }
  const headers = new Headers(init.headers);
  headers.set("idempotency-key", key);
  // A completed operation consumes its key: an intentional identical submission afterwards is a NEW operation,
  // not a retry. Failures (network error, non-2xx) keep the key so a retry within the window is deduplicated.
  return fetch(input, { ...init, headers }).then((res) => {
    if (res.ok) forget();
    return res;
  });
}
