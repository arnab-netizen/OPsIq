"use client";

/** Settings → passkeys (phishing-resistant sign-in). Presentation only: the server verifies every attestation and owns every rule. */
import { useCallback, useEffect, useState } from "react";
import { startRegistration } from "@simplewebauthn/browser";
import { Button } from "@/ui/primitives";
import { governedMutation } from "@/lib/governed-mutation-client";
import { httpResponseErrorFromBody, toOperatorSafeError } from "@/lib/operator-safe-errors";

interface Passkey { id: string; name: string; createdAt: string; lastUsedAt: string | null }

async function listPasskeys(): Promise<{ passkeys: Passkey[] }> {
  const res = await fetch("/api/auth/passkeys");
  const data: unknown = await res.json().catch(() => ({}));
  if (!res.ok) throw httpResponseErrorFromBody(res.status, data);
  return data as { passkeys: Passkey[] };
}

const NOT_ADDED_TEXT = "The passkey was not added. Try again.";

export function PasskeySettings() {
  const [rows, setRows] = useState<Passkey[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [declined, setDeclined] = useState(false);

  const load = useCallback(async () => {
    try { setRows((await listPasskeys()).passkeys); } catch (e) { setError(e); setRows([]); }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount
  useEffect(() => { void load(); }, [load]);

  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(null); setDeclined(false);
    try { await fn(); await load(); } catch (e) { if (e instanceof Error && e.name !== "NotAllowedError") setError(e); else setDeclined(true); } finally { setBusy(false); }
  }

  const add = () => run(async () => {
    const optionsJSON = await governedMutation<Parameters<typeof startRegistration>[0]["optionsJSON"]>("POST", "/api/auth/passkeys/register/options", {});
    const response = await startRegistration({ optionsJSON });
    await governedMutation("POST", "/api/auth/passkeys/register/verify", { name: name.trim() || "My passkey", response });
    setName("");
  });

  const message = declined ? NOT_ADDED_TEXT : error != null ? toOperatorSafeError(error, "action").error : null;
  return (
    <section className="space-y-3" data-testid="passkey-settings" aria-labelledby="passkeys-h">
      <h2 id="passkeys-h" className="text-lg font-semibold">Passkeys</h2>
      <p className="text-sm text-muted-foreground">A passkey signs you in with your device&rsquo;s PIN, fingerprint or face, and cannot be used on a look-alike site.</p>
      {message && <p role="alert" data-testid="passkey-error" className="text-sm text-destructive">{message}</p>}
      {rows === null ? <p className="text-sm text-muted-foreground">Loading…</p> : rows.length === 0 ? <p className="text-sm text-muted-foreground" data-testid="passkey-empty">No passkeys yet.</p> : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="passkey-list">
          {rows.map((p) => (
            <li key={p.id} data-testid="passkey-item" className="flex items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
              <span className="[overflow-wrap:anywhere]">{p.name} <span className="text-muted-foreground">· added {new Date(p.createdAt).toLocaleDateString()}</span></span>
              <Button type="button" variant="outline" disabled={busy} onClick={() => void run(async () => { await governedMutation("DELETE", `/api/auth/passkeys/${p.id}`); })}>Remove</Button>
            </li>
          ))}
        </ul>
      )}
      <form noValidate className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void add(); }}>
        <label className="flex flex-col gap-1 text-sm">Name (for example &ldquo;Work laptop&rdquo;)
          <input value={name} onChange={(e) => setName(e.target.value)} maxLength={60} className="min-h-11 rounded-md border border-border bg-background px-3" />
        </label>
        <Button type="submit" isLoading={busy} disabled={busy}>Add a passkey</Button>
      </form>
    </section>
  );
}
