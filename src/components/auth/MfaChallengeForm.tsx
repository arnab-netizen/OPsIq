"use client";

/** Second step of sign-in. Presentation only: the server validates the challenge, the code and the attempt cap. */
import { useState } from "react";
import { startAuthentication } from "@simplewebauthn/browser";
import { Button } from "@/ui/primitives/button";
import { Input } from "@/ui/primitives/input";

export function MfaChallengeForm({ challenge, onDone, methods = { totp: true, passkey: false } }: { challenge: string; onDone: () => void; methods?: { totp: boolean; passkey: boolean } }) {
  const [useRecovery, setUseRecovery] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const res = await fetch("/api/auth/mfa/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(useRecovery ? { challenge, recoveryCode: value } : { challenge, code: value }) });
      if (res.ok) { onDone(); return; }
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? "Something went wrong. Please try again.");
    } catch { setError("Something went wrong. Please try again."); }
    finally { setBusy(false); }
  }

  /** Passkey: the browser asks the authenticator to sign the server's challenge; the server verifies origin, user verification and counter. */
  async function signInWithPasskey() {
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const o = await fetch("/api/auth/mfa/passkey/options", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ challenge }) });
      if (!o.ok) { const d = (await o.json().catch(() => ({}))) as { error?: string }; throw new Error(d.error ?? "Something went wrong. Please try again."); }
      const response = await startAuthentication({ optionsJSON: await o.json() });
      const res = await fetch("/api/auth/mfa/passkey/verify", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ challenge, response }) });
      if (res.ok) { onDone(); return; }
      const data = (await res.json().catch(() => ({}))) as { error?: string };
      setError(data.error ?? "Something went wrong. Please try again.");
    } catch (e) { setError(e instanceof Error && e.name !== "NotAllowedError" ? e.message : "The passkey was not used. Try again or use another method."); }
    finally { setBusy(false); }
  }

  const passkeyButton = methods.passkey && (
    <Button type="button" variant={methods.totp ? "outline" : "primary"} isLoading={busy} disabled={busy} className="w-full" onClick={() => void signInWithPasskey()} data-testid="mfa-passkey-button">Use a passkey</Button>
  );
  if (!methods.totp) return (
    <div className="space-y-4" data-testid="mfa-challenge-form">
      <p className="text-sm text-muted-foreground">Confirm it is you with the passkey on this device or your security key.</p>
      {error && <p role="alert" data-testid="mfa-error" className="text-sm text-destructive">{error}</p>}
      {passkeyButton}
    </div>
  );

  return (
    <form onSubmit={submit} className="space-y-4" data-testid="mfa-challenge-form" noValidate>
      <p className="text-sm text-muted-foreground">
        {useRecovery ? "Enter one of your saved recovery codes. Each works once." : "Enter the 6-digit code from your authenticator app."}
      </p>
      <label className="flex flex-col gap-1 text-sm">{useRecovery ? "Recovery code" : "Code"}
        <Input value={value} onChange={(e) => setValue(e.target.value)} inputMode={useRecovery ? "text" : "numeric"} autoComplete="one-time-code" autoFocus />
      </label>
      {error && <p role="alert" data-testid="mfa-error" className="text-sm text-destructive">{error}</p>}
      <Button type="submit" isLoading={busy} disabled={busy || value.trim() === ""} className="w-full">Verify</Button>
      {passkeyButton}
      <button type="button" className="w-full text-center text-xs underline" onClick={() => { setUseRecovery(!useRecovery); setValue(""); setError(null); }}>
        {useRecovery ? "Use my authenticator app instead" : "Use a recovery code instead"}
      </button>
    </form>
  );
}
