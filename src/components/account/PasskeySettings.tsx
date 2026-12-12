"use client";

/** Settings → passkeys (phishing-resistant sign-in). Presentation only: the server verifies every attestation and owns every rule. */
import { useCallback, useEffect, useState } from "react";
import { startRegistration } from "@simplewebauthn/browser";
import { Button } from "@/ui/primitives";

interface Passkey { id: string; name: string; createdAt: string; lastUsedAt: string | null }

async function api<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, init);
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!res.ok) throw new Error(data.error ?? data.message ?? "Something went wrong. Please try again.");
  return data;
}
const json = (body: unknown): RequestInit => ({ method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });

export function PasskeySettings() {
  const [rows, setRows] = useState<Passkey[] | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const load = useCallback(async () => {
    try { setRows((await api<{ passkeys: Passkey[] }>("/api/auth/passkeys")).passkeys); } catch (e) { setError(e instanceof Error ? e.message : "Something went wrong. Please try again."); setRows([]); }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount
  useEffect(() => { void load(); }, [load]);

  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(null);
    try { await fn(); await load(); } catch (e) { setError(e instanceof Error && e.name !== "NotAllowedError" ? e.message : "The passkey was not added. Try again."); } finally { setBusy(false); }
  }

  const add = () => run(async () => {
    const optionsJSON = await api<Parameters<typeof startRegistration>[0]["optionsJSON"]>("/api/auth/passkeys/register/options", json({}));
    const response = await startRegistration({ optionsJSON });
    await api("/api/auth/passkeys/register/verify", json({ name: name.trim() || "My passkey", response }));
    setName("");
  });

  return (
    <section className="space-y-3" data-testid="passkey-settings" aria-labelledby="passkeys-h">
      <h2 id="passkeys-h" className="text-lg font-semibold">Passkeys</h2>
      <p className="text-sm text-muted-foreground">A passkey signs you in with your device&rsquo;s PIN, fingerprint or face, and cannot be used on a look-alike site.</p>
      {error && <p role="alert" data-testid="passkey-error" className="text-sm text-destructive">{error}</p>}
      {rows === null ? <p className="text-sm text-muted-foreground">Loading…</p> : rows.length === 0 ? <p className="text-sm text-muted-foreground" data-testid="passkey-empty">No passkeys yet.</p> : (
        <ul className="m-0 flex list-none flex-col gap-2 p-0" data-testid="passkey-list">
          {rows.map((p) => (
            <li key={p.id} data-testid="passkey-item" className="flex items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
              <span className="[overflow-wrap:anywhere]">{p.name} <span className="text-muted-foreground">· added {new Date(p.createdAt).toLocaleDateString()}</span></span>
              <Button type="button" variant="outline" disabled={busy} onClick={() => void run(async () => { await api(`/api/auth/passkeys/${p.id}`, { method: "DELETE" }); })}>Remove</Button>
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
