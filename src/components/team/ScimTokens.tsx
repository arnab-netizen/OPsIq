"use client";

/** /owner/scim — issue and revoke the bearer tokens an identity provider uses for SCIM deprovisioning. Presentation only; the server decides who may do what. */
import { useCallback, useEffect, useState } from "react";
import { Button, EmptyState, ErrorState, PageContainer, PageHeader } from "@/ui/primitives";

interface Token { id: string; name: string; createdAt: string; lastUsedAt: string | null }

export function ScimTokens() {
  const [rows, setRows] = useState<Token[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [fresh, setFresh] = useState<string | null>(null);
  const load = useCallback(async () => {
    try { const r = await fetch("/api/owner/scim-tokens"); if (!r.ok) throw new Error("load"); setRows(((await r.json()) as { tokens: Token[] }).tokens); setFailed(false); }
    catch { setFailed(true); }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount
  useEffect(() => { void load(); }, [load]);
  async function call(url: string, init: RequestInit): Promise<Response> {
    const r = await fetch(url, init);
    if (!r.ok) { const d = (await r.json().catch(() => ({}))) as { error?: string; message?: string }; throw new Error(d.error ?? d.message ?? "Something went wrong. Please try again."); }
    return r;
  }
  async function create() {
    if (busy || !name.trim()) return;
    setBusy(true); setError(null);
    try { const d = (await (await call("/api/owner/scim-tokens", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: name.trim() }) })).json()) as { token: string }; setFresh(d.token); setName(""); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Something went wrong. Please try again."); } finally { setBusy(false); }
  }
  async function revoke(id: string) {
    setError(null);
    try { await call(`/api/owner/scim-tokens/${id}`, { method: "DELETE" }); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Something went wrong. Please try again."); }
  }
  return (
    <PageContainer>
      <PageHeader title="Identity provider access (SCIM)" description="Lets your identity provider suspend or remove people here when they leave. It cannot create accounts; people join by invitation." />
      {error && <p role="alert" data-testid="scim-error" className="text-sm text-destructive">{error}</p>}
      {fresh && <p data-testid="scim-fresh" className="rounded-lg border border-border p-3 text-sm [overflow-wrap:anywhere]">Copy this token now; it is shown only once: <code>{fresh}</code></p>}
      <form noValidate className="flex flex-wrap items-end gap-2" onSubmit={(e) => { e.preventDefault(); void create(); }}>
        <label className="flex flex-col gap-1 text-sm">Token name
          <input value={name} onChange={(e) => setName(e.target.value)} className="min-h-11 rounded-md border border-border bg-background px-3" />
        </label>
        <Button type="submit" isLoading={busy} disabled={busy || !name.trim()}>Create token</Button>
      </form>
      {failed ? <ErrorState title="Couldn't load tokens" message="Please try again." onRetry={() => void load()} />
        : rows === null ? <p className="text-sm text-muted-foreground">Loading…</p>
        : rows.length === 0 ? <EmptyState title="No tokens yet" description="Create one to connect your identity provider." />
        : <ul data-testid="scim-token-list" className="m-0 flex list-none flex-col gap-2 p-0">{rows.map((t) => (
            <li key={t.id} data-testid="scim-token-item" className="flex items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
              <span className="[overflow-wrap:anywhere]">{t.name} <span className="text-muted-foreground">{t.lastUsedAt ? `last used ${new Date(t.lastUsedAt).toLocaleDateString()}` : "never used"}</span></span>
              <Button type="button" onClick={() => void revoke(t.id)}>Revoke</Button>
            </li>))}</ul>}
    </PageContainer>
  );
}
