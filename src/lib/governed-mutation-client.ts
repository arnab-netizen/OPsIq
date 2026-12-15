/**
 * Browser transport for governed owner/auth writes (POST/PUT/PATCH/DELETE) that need the SERVER'S refusal reason.
 *
 * Why this exists next to `useOperatorMutation`: that hook re-classifies every failure by message keywords, so a
 * governed route's deliberate 4xx text ("That person is outside your reporting line.") is replaced by a generic
 * sentence, and it needs a fixed URL per hook instance. These surfaces are per-row or multi-step and must show the
 * route's own safe refusal. This helper keeps the same governance guarantees the other clients in `src/lib/*-client.ts`
 * give: JSON in/out, the real HTTP status carried on the error (`HttpResponseError`, so 401/403/5xx are classified by
 * status and never mistaken for a dropped connection), and no raw error text -- callers render the thrown error only via
 * `toOperatorSafeError`. Transport only: authority, validation, state transitions and audit stay server-side.
 *
 * Duplicate protection: an IDENTICAL write (same method, URL and body) that is already in flight is not sent again; the
 * second caller shares the first call's result. Callers keep their own busy guards for distinct submissions.
 */
import { httpResponseErrorFromBody } from "@/lib/operator-safe-errors";

/**
 * The failure for a response whose body was already read: accepts both envelope shapes in use
 * (`{ error: "text" }` and `{ error: { message } }`) so it can be rendered through `toOperatorSafeError`.
 */
export function httpErrorFromEnvelope(status: number, body: unknown) {
  const raw = (body as { error?: unknown } | null)?.error;
  const nested = raw && typeof raw === "object" ? (raw as { message?: unknown }).message : undefined;
  return httpResponseErrorFromBody(status, typeof nested === "string" ? { ...(body as object), error: nested } : body);
}

export type GovernedMutationMethod = "POST" | "PUT" | "PATCH" | "DELETE";

const inFlight = new Map<string, Promise<unknown>>();

async function send(method: GovernedMutationMethod, url: string, serialized: string | undefined): Promise<unknown> {
  const res = await fetch(url, {
    method,
    headers: serialized === undefined ? undefined : { "Content-Type": "application/json" },
    body: serialized,
  });
  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) throw httpErrorFromEnvelope(res.status, data);
  return data;
}

/** Perform a governed write. Resolves with the parsed JSON body (or `{}`); rejects with an `HttpResponseError` on a non-2xx response. */
export function governedMutation<T = Record<string, unknown>>(method: GovernedMutationMethod, url: string, body?: unknown): Promise<T> {
  const serialized = body === undefined ? undefined : JSON.stringify(body);
  const key = `${method} ${url} ${serialized ?? ""}`;
  const existing = inFlight.get(key);
  if (existing) return existing as Promise<T>;
  const run = send(method, url, serialized).finally(() => { inFlight.delete(key); });
  inFlight.set(key, run);
  return run as Promise<T>;
}
