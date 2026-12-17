"use client";

/** Second step of sign-in. Presentation only: the server validates the challenge, the code and the attempt cap. */
import { useState } from "react";
import { startAuthentication } from "@simplewebauthn/browser";
import { Button } from "@/ui/primitives/button";
import { Input } from "@/ui/primitives/input";
import { governedMutation } from "@/lib/governed-mutation-client";
import { toOperatorSafeError } from "@/lib/operator-safe-errors";

const PASSKEY_NOT_USED_TEXT = "The passkey was not used. Try again or use another method.";

export function MfaChallengeForm({ challenge, onDone, methods = { totp: true, passkey: false } }: { challenge: string; onDone: () => void; methods?: { totp: boolean; passkey: boolean } }) {
  const [useRecovery, setUseRecovery] = useState(false);
  const [value, setValue] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);
  const [declined, setDeclined] = useState(false);

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(null); setDeclined(false);
    try {
      await governedMutation("POST", "/api/auth/mfa/verify", useRecovery ? { challenge, recoveryCode: value } : { challenge, code: value });
      onDone();
    } catch (e) { setError(e); }
    finally { setBusy(false); }
  }

  /** Passkey: the browser asks the authenticator to sign the server's challenge; the server verifies origin, user verification and counter. */
  async function signInWithPasskey() {
    if (busy) return;
    setBusy(true); setError(null); setDeclined(false);
    try {
      const optionsJSON = await governedMutation<Parameters<typeof startAuthentication>[0]["optionsJSON"]>("POST", "/api/auth/mfa/passkey/options", { challenge });
      const response = await startAuthentication({ optionsJSON });
      await governedMutation("POST", "/api/auth/mfa/passkey/verify", { challenge, response });
      onDone();
    } catch (e) { if (e instanceof Error && e.name !== "NotAllowedError") setError(e); else setDeclined(true); }
    finally { setBusy(false); }
  }

  const message = declined ? PASSKEY_NOT_USED_TEXT : error != null ? toOperatorSafeError(error, "action").error : null;
  const passkeyButton = methods.passkey && (
    <Button type="button" variant={methods.totp ? "outline" : "primary"} isLoading={busy} disabled={busy} className="w-full" onClick={() => void signInWithPasskey()} data-testid="mfa-passkey-button">Use a passkey</Button>
  );
  if (!methods.totp) return (
    <div className="space-y-4" data-testid="mfa-challenge-form">
      <p className="text-sm text-muted-foreground">Confirm it is you with the passkey on this device or your security key.</p>
      {message && <p role="alert" data-testid="mfa-error" className="text-sm text-destructive">{message}</p>}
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
      {message && <p role="alert" data-testid="mfa-error" className="text-sm text-destructive">{message}</p>}
      <Button type="submit" isLoading={busy} disabled={busy || value.trim() === ""} className="w-full">Verify</Button>
      {passkeyButton}
      <button type="button" className="w-full text-center text-xs underline" onClick={() => { setUseRecovery(!useRecovery); setValue(""); setError(null); setDeclined(false); }}>
        {useRecovery ? "Use my authenticator app instead" : "Use a recovery code instead"}
      </button>
    </form>
  );
}
