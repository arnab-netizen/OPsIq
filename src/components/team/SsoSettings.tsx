"use client";

/** /owner/sso — configure the workspace's OpenID Connect provider and link your own sign-in to it. Presentation only; the server validates, authorises and never returns the client secret. */
import { useCallback, useEffect, useState } from "react";
import { Button, ErrorState, PageContainer, PageHeader } from "@/ui/primitives";

interface Cfg { issuer: string; clientId: string; enabled: boolean }

export function SsoSettings() {
  const [cfg, setCfg] = useState<Cfg | null | undefined>(undefined);
  const [failed, setFailed] = useState(false);
  const [issuer, setIssuer] = useState("");
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [enabled, setEnabled] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const load = useCallback(async () => {
    try {
      const r = await fetch("/api/owner/sso"); if (!r.ok) throw new Error("load");
      const c = ((await r.json()) as { sso: Cfg | null }).sso;
      setCfg(c); setFailed(false);
      if (c) { setIssuer(c.issuer); setClientId(c.clientId); setEnabled(c.enabled); }
    } catch { setFailed(true); }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount
  useEffect(() => { void load(); }, [load]);
  async function post(url: string, init: RequestInit) {
    const r = await fetch(url, init);
    const d = (await r.json().catch(() => ({}))) as { error?: string; message?: string; url?: string };
    if (!r.ok) throw new Error(d.error ?? d.message ?? "Something went wrong. Please try again.");
    return d;
  }
  async function save() {
    if (busy) return;
    setBusy(true); setError(null); setSaved(false);
    try { await post("/api/owner/sso", { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ issuer: issuer.trim(), clientId: clientId.trim(), clientSecret, enabled }) }); setClientSecret(""); setSaved(true); await load(); }
    catch (e) { setError(e instanceof Error ? e.message : "Something went wrong. Please try again."); } finally { setBusy(false); }
  }
  async function link() {
    setError(null);
    try { const d = await post("/api/auth/sso/link", { method: "POST" }); if (d.url) window.location.assign(d.url); }
    catch (e) { setError(e instanceof Error ? e.message : "Something went wrong. Please try again."); }
  }
  if (failed) return <PageContainer><ErrorState title="Couldn't load single sign-on" message="Please try again." onRetry={() => void load()} /></PageContainer>;
  if (cfg === undefined) return <PageContainer><p className="text-sm text-muted-foreground">Loading…</p></PageContainer>;
  return (
    <PageContainer>
      <PageHeader title="Single sign-on (OpenID Connect)" description="Existing members can sign in through your identity provider once they link it to their account. It never creates accounts; people join by invitation." />
      {error && <p role="alert" data-testid="sso-error" className="text-sm text-destructive">{error}</p>}
      {saved && <p data-testid="sso-saved" className="text-sm">Saved. Anyone mid-sign-in will need to start again.</p>}
      <form noValidate className="flex max-w-xl flex-col gap-3" onSubmit={(e) => { e.preventDefault(); void save(); }}>
        <label className="flex flex-col gap-1 text-sm">Issuer URL
          <input value={issuer} onChange={(e) => setIssuer(e.target.value)} className="min-h-11 rounded-md border border-border bg-background px-3" />
        </label>
        <label className="flex flex-col gap-1 text-sm">Client ID
          <input value={clientId} onChange={(e) => setClientId(e.target.value)} className="min-h-11 rounded-md border border-border bg-background px-3" />
        </label>
        <label className="flex flex-col gap-1 text-sm">Client secret
          <input type="password" autoComplete="off" value={clientSecret} onChange={(e) => setClientSecret(e.target.value)} className="min-h-11 rounded-md border border-border bg-background px-3" />
        </label>
        <label className="flex items-center gap-2 text-sm"><input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} /> Enable single sign-on</label>
        <Button type="submit" isLoading={busy} disabled={busy || !issuer.trim() || !clientId.trim() || !clientSecret}>Save</Button>
      </form>
      {cfg && <div className="flex flex-col gap-2 text-sm"><p>Link your own account to this provider so you can sign in with it.</p><Button type="button" onClick={() => void link()} disabled={!cfg.enabled}>Link my sign-in</Button></div>}
    </PageContainer>
  );
}
