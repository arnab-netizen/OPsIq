"use client";

import { Button } from "@/ui/primitives/button";
import { Input } from "@/ui/primitives/input";
import { PasswordInput } from "@/ui/primitives/password-input";
import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { useOperatorMutation } from "@/hooks/useOperatorMutation";
import { MfaChallengeForm } from "@/components/auth/MfaChallengeForm";

export const dynamic = "force-dynamic";

// The exact operator-safe message useOperatorMutation/toOperatorSafeError produces
// for an AbortError (client timeout). Login creates a Session row unconditionally on
// success, so — unlike the hook's other retryable error classes, which never actually
// trigger its internal auto-retry — this is the one case that DID retry automatically
// before maxRetries was disabled below. Its stock "recovery" copy ("Automatic retry
// will attempt again") is no longer true for login and would invite an unsafe manual
// resubmit of a request that may have already succeeded server-side.
const TIMEOUT_OPERATOR_MESSAGE = "That took too long. Please try again.";
const TIMEOUT_RECOVERY_FOR_LOGIN =
  "Sign-in is taking longer than expected. Check whether you're already signed in before trying again.";

export default function LoginPage() {
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  // Synchronous guard against a second submit while one is in flight. React's
  // isLoading state (used to disable the button) updates asynchronously, so two
  // rapid submits (double-click, Enter pressed twice) can both fire before a
  // re-render disables it. A ref is checked and set synchronously within the same
  // event-handler call, so the second submit is ignored outright — it never reaches
  // mutate(), so it can neither replay the non-idempotent login POST nor abort the
  // first request that's still in flight.
  const submitInFlightRef = useRef(false);

  // Set when the password was right but the account has a second factor: no session exists until it is verified.
  const [challenge, setChallenge] = useState<string | null>(null);
  const [methods, setMethods] = useState<{ totp: boolean; passkey: boolean }>({ totp: true, passkey: false });
  // SSO hands a member with an active second factor to this form through the URL fragment (never sent to servers); read once and strip.
  // eslint-disable-next-line react-hooks/set-state-in-effect -- one-time read of the hand-off fragment
  useEffect(() => { const p = new URLSearchParams(window.location.hash.slice(1)); const c = p.get("mfa"); if (c) { setChallenge(c); setMethods({ totp: p.get("totp") === "1", passkey: p.get("passkey") === "1" }); window.history.replaceState(null, "", window.location.pathname); } }, []);

  interface LoginResponse {
    success: boolean;
    mfaRequired?: boolean;
    challenge?: string;
    methods?: { totp: boolean; passkey: boolean };
  }

  const loginMutation = useOperatorMutation<LoginResponse, { email: string; password: string }>({
    url: "/api/auth/login",
    method: "POST",
    operationName: "login",
    onSuccess: (data) => {
      if (data?.mfaRequired && data.challenge) { setMethods(data.methods ?? { totp: true, passkey: false }); setChallenge(data.challenge); return; }
      // Land on "/" rather than hardcoding a destination here: the root page
      // (src/app/page.tsx) already resolves the correct canonical Home for
      // the now-authenticated session via the same centralized
      // isSelfServeOwnerContext policy check the nav's "Home" link and every
      // other Home-routing decision use (/owner/cockpit for a self-serve
      // owner, /dashboard otherwise). Hardcoding "/dashboard" here duplicated
      // that decision outside the centralized policy check and sent
      // self-serve owners to the wrong, consultant-oriented Home immediately
      // after login, only to be redirected to /owner/cockpit on their very
      // next visit to "/" — two different "Home" experiences for one persona.
      window.location.href = "/";
    },
    timeoutMs: 15000,
    // Login is a non-idempotent create (each call unconditionally creates a new
    // Session row). A client-side abort does not stop the server from finishing an
    // already-dispatched request, so automatically re-sending on timeout can leave a
    // second, orphaned, unrevoked session with no cookie ever pointing to it. A
    // deliberate later retry by the user remains a distinct, independent action.
    maxRetries: 0,
  });

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    if (submitInFlightRef.current) return;
    submitInFlightRef.current = true;
    try {
      await loginMutation.mutate({ email, password });
    } finally {
      submitInFlightRef.current = false;
    }
  }

  return (
    <div className="flex min-h-screen items-center justify-center bg-background">
      <div className="w-full max-w-sm space-y-6 rounded-lg border border-border bg-background p-8 shadow-sm">
        <div className="text-center">
          <h1 className="text-2xl font-bold text-primary">
            <Link href="/">OpsIQ</Link>
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">
            Sign in to continue
          </p>
        </div>

        {challenge ? <MfaChallengeForm challenge={challenge} methods={methods} onDone={() => { window.location.href = "/"; }} /> : null}
        <form onSubmit={handleSubmit} className="space-y-4" hidden={challenge !== null}>
          <Input
            label="Email"
            type="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            placeholder="you@company.com"
            required
            autoComplete="email"
          />
          <PasswordInput
            label="Password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Enter your password"
            required
            autoComplete="current-password"
          />

          {loginMutation.isError && loginMutation.error && (
            loginMutation.error.serverClassification === "email_not_verified" ? (
              <div className="space-y-2 rounded-md bg-destructive/10 p-3">
                <p className="text-sm text-destructive">
                  This email address hasn&rsquo;t been verified yet.
                </p>
                <p className="text-xs text-muted-foreground">
                  Check your inbox for the verification link, or{" "}
                  <Link
                    href={`/resend-verification${email ? `?email=${encodeURIComponent(email)}` : ""}`}
                    className="text-[var(--primary-text)] underline"
                  >
                    resend verification email
                  </Link>
                  .
                </p>
              </div>
            ) : (
              <div className="space-y-2">
                <p className="text-sm text-destructive">{loginMutation.error.operatorMessage}</p>
                <p className="text-xs text-muted-foreground">
                  {loginMutation.error.operatorMessage === TIMEOUT_OPERATOR_MESSAGE
                    ? TIMEOUT_RECOVERY_FOR_LOGIN
                    : loginMutation.error.recovery}
                </p>
              </div>
            )
          )}

          <Button type="submit" isLoading={loginMutation.isLoading} className="w-full">
            Sign in
          </Button>
        </form>

        <p className="text-center text-sm text-muted-foreground">
          <Link href="/forgot-password" className="inline-flex min-h-11 items-center text-[var(--primary-text)] hover:underline">
            Forgot your password?
          </Link>
        </p>
        <p className="text-center text-xs text-muted-foreground" data-testid="login-never-chose-password-hint">
          If you confirmed your email but never chose a password, use Forgot your password to get a new link.
        </p>
        <p className="text-center text-sm text-muted-foreground">
          Don&rsquo;t have an account?{" "}
          <Link href="/signup" className="inline-flex min-h-11 items-center text-[var(--primary-text)] hover:underline">
            Sign up
          </Link>
        </p>
      </div>
    </div>
  );
}
