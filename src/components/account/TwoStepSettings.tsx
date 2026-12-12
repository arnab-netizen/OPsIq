"use client";

/** Settings → two-step verification (authenticator app). Presentation only: every check is server-side. */
import { useState } from "react";
import { Button, PageContainer, PageHeader } from "@/ui/primitives";

type Phase = "idle" | "scan" | "codes" | "disable";
async function post<T>(url: string, body?: unknown): Promise<T> {
  const res = await fetch(url, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body ?? {}) });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!res.ok) throw new Error(data.error ?? data.message ?? "Something went wrong. Please try again.");
  return data;
}

export function TwoStepSettings() {
  const [phase, setPhase] = useState<Phase>("idle");
  const [secret, setSecret] = useState("");
  const [uri, setUri] = useState("");
  const [code, setCode] = useState("");
  const [codes, setCodes] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  async function run(fn: () => Promise<void>) {
    if (busy) return;
    setBusy(true); setError(null);
    try { await fn(); } catch (e) { setError(e instanceof Error ? e.message : "Something went wrong. Please try again."); } finally { setBusy(false); }
  }

  return (
    <PageContainer>
      <PageHeader title="Two-step verification" description="Add a code from an authenticator app to your password sign-in." />
      {error && <p role="alert" data-testid="twostep-error" className="text-sm text-destructive">{error}</p>}
      {done && <p role="status" data-testid="twostep-done" className="text-sm">{done}</p>}

      {phase === "idle" && (
        <div className="flex gap-2">
          <Button type="button" disabled={busy} onClick={() => void run(async () => { const r = await post<{ secret: string; otpauthUri: string }>("/api/auth/mfa/enroll"); setSecret(r.secret); setUri(r.otpauthUri); setCode(""); setDone(null); setPhase("scan"); })}>Turn on</Button>
          <Button type="button" variant="outline" disabled={busy} onClick={() => { setPhase("disable"); setCode(""); setError(null); }}>Turn off</Button>
        </div>
      )}

      {phase === "scan" && (
        <form className="flex flex-col gap-3 sm:max-w-md" noValidate onSubmit={(e) => { e.preventDefault(); void run(async () => { const r = await post<{ recoveryCodes: string[] }>("/api/auth/mfa/confirm", { code }); setCodes(r.recoveryCodes); setSecret(""); setUri(""); setPhase("codes"); }); }}>
          <p className="text-sm">In your authenticator app choose “enter a setup key” and type this key, then enter the 6-digit code it shows.</p>
          <code data-testid="twostep-secret" className="rounded bg-muted p-2 text-sm [overflow-wrap:anywhere]">{secret}</code>
          <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">Or open: {uri}</p>
          <label className="flex flex-col gap-1 text-sm">6-digit code
            <input value={code} onChange={(e) => setCode(e.target.value)} inputMode="numeric" autoComplete="one-time-code" className="min-h-11 rounded-md border border-border bg-background px-3" />
          </label>
          <div><Button type="submit" isLoading={busy} disabled={busy || code.trim() === ""}>Confirm and turn on</Button></div>
        </form>
      )}

      {phase === "codes" && (
        <div className="flex flex-col gap-3 sm:max-w-md">
          <p className="text-sm font-medium">Save these recovery codes now. Each works once, and they will not be shown again.</p>
          <ul data-testid="twostep-recovery" className="m-0 grid list-none grid-cols-2 gap-1 p-0 font-mono text-sm">{codes.map((c) => <li key={c}>{c}</li>)}</ul>
          <div><Button type="button" onClick={() => { setCodes([]); setDone("Two-step verification is on."); setPhase("idle"); }}>I have saved them</Button></div>
        </div>
      )}

      {phase === "disable" && (
        <form className="flex flex-col gap-3 sm:max-w-md" noValidate onSubmit={(e) => { e.preventDefault(); void run(async () => { await post("/api/auth/mfa/disable", /^\d{6}$/.test(code.trim()) ? { code: code.trim() } : { recoveryCode: code.trim() }); setDone("Two-step verification is off."); setPhase("idle"); }); }}>
          <label className="flex flex-col gap-1 text-sm">Current 6-digit code, or a recovery code
            <input value={code} onChange={(e) => setCode(e.target.value)} autoComplete="one-time-code" className="min-h-11 rounded-md border border-border bg-background px-3" />
          </label>
          <div className="flex gap-2"><Button type="submit" isLoading={busy} disabled={busy || code.trim() === ""}>Turn off</Button><Button type="button" variant="outline" onClick={() => setPhase("idle")}>Cancel</Button></div>
        </form>
      )}
    </PageContainer>
  );
}
