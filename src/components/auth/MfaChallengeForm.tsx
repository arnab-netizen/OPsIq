"use client";

/** Second step of sign-in. Presentation only: the server validates the challenge, the code and the attempt cap. */
import { useState } from "react";
import { Button } from "@/ui/primitives/button";
import { Input } from "@/ui/primitives/input";

export function MfaChallengeForm({ challenge, onDone }: { challenge: string; onDone: () => void }) {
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
      <button type="button" className="w-full text-center text-xs underline" onClick={() => { setUseRecovery(!useRecovery); setValue(""); setError(null); }}>
        {useRecovery ? "Use my authenticator app instead" : "Use a recovery code instead"}
      </button>
    </form>
  );
}
