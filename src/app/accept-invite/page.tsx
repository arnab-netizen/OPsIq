"use client";

import { Button } from "@/ui/primitives/button";
import { PasswordInput } from "@/ui/primitives/password-input";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";

export const dynamic = "force-dynamic";

export default function AcceptInvitePage() {
  return (
    <AcceptInviteForm />
  );
}

/** Presentation only: every decision (token validity, account state, consents, role) is made by POST /api/auth/accept-invite. */
function AcceptInviteForm() {
  const router = useRouter();
  // The credential travels in the URL FRAGMENT (never sent to servers, access logs, Referer headers or error reports).
  // Links issued before this change used ?token=; both are read once and then removed from the address bar/history entry.
  const [token, setToken] = useState<string | null>(null);
  const [tokenChecked, setTokenChecked] = useState(false);
  useEffect(() => {
    const fromHash = new URLSearchParams(window.location.hash.replace(/^#/, "")).get("token");
    const fromQuery = new URLSearchParams(window.location.search).get("token");
    // eslint-disable-next-line react-hooks/set-state-in-effect -- the fragment exists only in the browser, after mount
    setToken(fromHash ?? fromQuery);
    setTokenChecked(true);
    if (fromHash || fromQuery) window.history.replaceState(null, "", window.location.pathname);
  }, []);
  const [name, setName] = useState("");
  const [password, setPassword] = useState("");
  const [accept, setAccept] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [needsPassword, setNeedsPassword] = useState(false);

  if (!tokenChecked) return null;
  if (!token) {
    return (
      <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-6">
        <h1 className="text-xl font-semibold">Invitation link needed</h1>
        <p className="text-sm text-muted-foreground">Open the link from your invitation email, or ask the person who invited you to send a new one.</p>
        <Link href="/login" className="text-sm underline">Go to sign in</Link>
      </main>
    );
  }

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true); setError(null);
    try {
      const res = await fetch("/api/auth/accept-invite", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token, ...(name ? { name } : {}), ...(password ? { password } : {}), ...(accept ? { acceptTerms: true, acceptPrivacy: true, acceptBetaNotice: true } : {}) }),
      });
      const data = (await res.json().catch(() => ({}))) as { error?: string; code?: string; redirect?: string };
      if (res.ok) { router.push(data.redirect ?? "/login"); return; }
      if (data.code === "CONSENT_REQUIRED") setNeedsPassword(true);
      setError(data.error ?? "Something went wrong. Please try again.");
    } catch {
      setError("Something went wrong. Please try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <main className="mx-auto flex min-h-screen max-w-md flex-col justify-center gap-4 p-6">
      <h1 className="text-xl font-semibold">Join your team on OpsIQ</h1>
      <p className="text-sm text-muted-foreground">
        If you already have an OpsIQ account, just continue. Otherwise choose a password to create your account.
      </p>
      <form onSubmit={submit} className="flex flex-col gap-3" noValidate>
        <label className="flex flex-col gap-1 text-sm">Your name (optional)
          <input value={name} onChange={(e) => setName(e.target.value)} autoComplete="name" className="min-h-11 rounded-md border border-border bg-background px-3" />
        </label>
        {needsPassword && (
          <>
            <label className="flex flex-col gap-1 text-sm">Choose a password (10+ characters)
              <PasswordInput value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" />
            </label>
            <label className="flex items-start gap-2 text-sm">
              <input type="checkbox" checked={accept} onChange={(e) => setAccept(e.target.checked)} className="mt-1" />
              <span>I accept the <Link href="/terms" className="underline">Terms</Link>, the <Link href="/privacy" className="underline">Privacy Notice</Link> and the beta notice.</span>
            </label>
          </>
        )}
        {error && <p role="alert" className="m-0 text-sm text-destructive">{error}</p>}
        <Button type="submit" isLoading={busy} disabled={busy}>Accept invitation</Button>
      </form>
    </main>
  );
}
