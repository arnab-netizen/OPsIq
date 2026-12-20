"use client";

import { Button } from "@/ui/primitives/button";
import { Input } from "@/ui/primitives/input";
import { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { reportAnonymousProductEvent } from "@/lib/analytics/product-event-client";
import { resolvePublicAdmissionKind } from "@/domain/beta/public-presentation";
import { CONTACT_EMAIL, CONTACT_MAILTO } from "@/lib/contact";
import { PublicLegalLinks } from "@/components/legal/PublicLegalLinks";
import { getAttributionSnapshot, sanitizeUtmTagsForTransport } from "@/lib/attribution/attribution-store";

export const dynamic = "force-dynamic";

// Fixed, public-safe fallback for any failure that isn't a governed server
// `error` string (a network failure, a non-JSON response body, etc.) — this
// route is Internet-facing, so a caught exception's own .message is never an
// acceptable source of user-facing text here.
const SIGNUP_STATUS_TIMEOUT_MS = 4000;
const SIGNUP_FAILURE_FALLBACK = "We couldn't create your account right now. Please try again.";

export default function SignupPage() {
  const [email, setEmail] = useState("");
  const [workspaceName, setWorkspaceName] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [betaEnabled, setBetaEnabled] = useState<boolean | null>(null);
  const [accessUnknown, setAccessUnknown] = useState(false);
  const [admissionMode, setAdmissionMode] = useState<string | null>(null);
  const [pendingVerification, setPendingVerification] = useState(false);
  // signup_started: the first time the visitor engages with the form (once per page load, name only).
  const startedReported = useRef(false);
  function reportSignupStarted() {
    if (startedReported.current) return;
    startedReported.current = true;
    reportAnonymousProductEvent("signup_started");
  }

  // Display-only: the server independently re-checks real admission on every
  // POST /api/auth/signup regardless of what this returns, so this check can
  // never be used to open a registration window the server has closed — it
  // only controls whether the form is shown/submittable or a "closed" notice
  // is, and (via `admissionMode`) which non-authoritative copy is shown above
  // the form. `enabled` reflects whether the FORM is worth attempting (true
  // under INVITE_ONLY or OPEN_BETA — an invited visitor must be able to
  // submit; the server decides per-email whether they're actually admitted),
  // not whether every visitor will succeed. `admissionMode` is read from the
  // same response only to pick which already-true copy to show (e.g. an
  // "invite required" note under INVITE_ONLY) — it never gates the form
  // itself and introduces no second admission decision.
  useEffect(() => {
    let cancelled = false;
    // Bounded: a hung status request used to keep the form disabled until the browser or platform gave up (minutes).
    // After the timeout, or on any failure / invalid answer, the access state is UNKNOWN, not "closed": the form stays
    // usable with a neutral notice, and the server (POST /api/auth/signup) remains the only admission authority.
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), SIGNUP_STATUS_TIMEOUT_MS);
    const markUnknown = () => {
      if (cancelled) return;
      setBetaEnabled(true);
      setAdmissionMode(null);
      setAccessUnknown(true);
    };
    fetch("/api/auth/beta-status", { signal: controller.signal })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled) return;
        if (typeof data?.enabled !== "boolean" || resolvePublicAdmissionKind(data?.admissionMode) === "UNRESOLVED") {
          markUnknown();
          return;
        }
        setBetaEnabled(data.enabled);
        setAdmissionMode(data.admissionMode as string);
        setAccessUnknown(false);
      })
      .catch(markUnknown)
      .finally(() => clearTimeout(timer));
    return () => {
      cancelled = true;
      clearTimeout(timer);
      controller.abort();
    };
  }, []);

  const isInviteOnly = admissionMode === "INVITE_ONLY";

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setError(null);
    setLoading(true);

    try {
      // First/last-touch UTM attribution (src/lib/attribution/attribution-store.ts) — read fresh at
      // submit time, never persisted anywhere except localStorage, and only present at all if the
      // visitor granted analytics consent (see ClarityConsent). Re-sanitized against a closed
      // character allowlist immediately before leaving the browser, so a stored value can never
      // carry markup or anything a redirect/HTML context could misinterpret. Omitted entirely (not
      // sent as empty objects) when there is nothing to report, so a signup from a visitor with no
      // consent or no attribution looks exactly like it did before this field existed.
      const { firstTouch, lastTouch } = getAttributionSnapshot(window);
      const firstTouchAttribution = sanitizeUtmTagsForTransport(firstTouch);
      const lastTouchAttribution = sanitizeUtmTagsForTransport(lastTouch);

      const res = await fetch("/api/auth/signup", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          email,
          workspaceName,
          ...(Object.keys(firstTouchAttribution).length > 0 ? { firstTouchAttribution } : {}),
          ...(Object.keys(lastTouchAttribution).length > 0 ? { lastTouchAttribution } : {}),
        }),
      });

      if (!res.ok) {
        // data.error is always a fixed, server-governed string on this route
        // (see /api/auth/signup/route.ts) — never raw internal/Prisma/stack
        // text — but a parse failure or an unexpected shape still falls back
        // to the fixed client-side copy rather than trusting the body blindly.
        const data = await res.json().catch(() => null);
        setError(typeof data?.error === "string" ? data.error : SIGNUP_FAILURE_FALLBACK);
        return;
      }

      setPendingVerification(true);
    } catch {
      // Network failure, JSON parse failure, or anything else thrown before a
      // response body was safely read — never render the exception's own
      // .message, which is not a governed/public-safe string.
      setError(SIGNUP_FAILURE_FALLBACK);
    } finally {
      setLoading(false);
    }
  }

  if (pendingVerification) {
    return (
      <div className="flex min-h-screen items-center justify-center bg-background">
        <div className="w-full max-w-sm space-y-4 rounded-lg border border-border bg-background p-8 text-center shadow-sm">
          <h1 className="text-2xl font-bold text-primary">Check your email</h1>
          <p className="text-sm text-muted-foreground">
            We sent a link to <strong className="break-all">{email}</strong>. Open it to confirm your email, then you&rsquo;ll choose your password and finish setting up.
          </p>
          <p className="text-sm text-muted-foreground">Didn&rsquo;t get it? Check your spam folder, or</p>
          <Link
            href={`/resend-verification?email=${encodeURIComponent(email)}`}
            className="inline-flex min-h-11 w-full items-center justify-center rounded-md border border-border px-4 text-sm font-medium text-[var(--primary-text)]"
            data-testid="signup-resend-link"
          >
            Resend the verification email
          </Link>
        </div>
      </div>
    );
  }

  return (
    <div className="flex min-h-screen items-start justify-center bg-background px-4 py-10 sm:py-16">
      <div className="w-full max-w-sm space-y-6 rounded-lg border border-border bg-background p-8 shadow-sm">
        <div className="text-center">
          <h1 className="text-2xl font-bold text-primary">
            <Link href="/" className="inline-flex min-h-11 items-center">OpsIQ</Link>
          </h1>
          <p className="mt-1 text-sm text-muted-foreground">Create your account &mdash; beta access</p>
        </div>

        <noscript>
          <div className="rounded bg-muted p-3 text-sm text-foreground">
            Creating an account needs JavaScript. Please turn it on, or read the{" "}
            <a href="/beta" className="underline">beta notice</a> or email{" "}
            <a href={CONTACT_MAILTO} className="underline">{CONTACT_EMAIL}</a>.
          </div>
        </noscript>

        {accessUnknown && (
          <div role="status" className="rounded bg-muted p-3 text-sm text-foreground">
            We couldn&rsquo;t confirm the current access options just now. You can still try; we check every sign-up when you
            submit it. See the <Link href="/beta" className="text-[var(--primary-text)] underline">beta notice</Link>.
          </div>
        )}

        {betaEnabled === false && (
          <div className="rounded bg-muted p-3 text-sm text-foreground">
            {admissionMode === "WAITLIST"
              ? "New sign-ups are on a waitlist right now. Request a place from the homepage or the beta notice; we follow up by email as places open."
              : "Registration is closed to new sign-ups right now. Existing accounts can still sign in."}{" "}
            <Link href="/beta" className="text-[var(--primary-text)] underline">Beta notice</Link>
          </div>
        )}

        {betaEnabled !== false && (
          <>
            {isInviteOnly && (
              <div className="rounded border border-border bg-muted/50 p-3 text-xs leading-relaxed text-muted-foreground">
                OpsIQ is invite-only right now. If you&rsquo;ve been invited, enter your details
                below to finish creating your account. If you don&rsquo;t have an invite, you can{" "}
                <Link href="/" className="text-[var(--primary-text)] hover:underline">
                  request beta access from the homepage
                </Link>{" "}
                instead.
              </div>
            )}

            <div className="rounded border border-border bg-muted/50 p-3 text-xs leading-relaxed text-muted-foreground">
              <strong>Do not upload:</strong> passwords, API keys, payment-card data, government
              IDs, health data, sensitive employee/customer personal data, or other regulated
              secrets. OpsIQ is for business operations, business metrics, and financial/business
              performance data. See{" "}
              <Link href="/beta" className="text-[var(--primary-text)] underline underline-offset-2 hover:no-underline">
                the Beta notice
              </Link>
              .
            </div>

            <form onSubmit={handleSubmit} className="space-y-4">
              <Input
                label="Email"
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                onFocus={reportSignupStarted}
                placeholder="you@company.com"
                required
                autoComplete="email"
                disabled={betaEnabled === null}
              />
              <Input
                label="Business name"
                type="text"
                value={workspaceName}
                onChange={(e) => setWorkspaceName(e.target.value)}
                placeholder="Your company name"
                required
                disabled={betaEnabled === null}
              />

              <p className="text-sm text-muted-foreground">
                We&rsquo;ll email you a link to confirm your address. You&rsquo;ll choose your password and
                accept the Terms, Privacy notice and Beta notice after confirming your email. You can read them first:
                {" "}<Link href="/terms" className="text-[var(--primary-text)] underline">Terms</Link>,{" "}
                <Link href="/privacy" className="text-[var(--primary-text)] underline">Privacy</Link>,{" "}
                <Link href="/beta" className="text-[var(--primary-text)] underline">Beta notice</Link>.
              </p>

              {error && (
                <div role="alert" className="rounded bg-destructive/10 p-3 text-sm text-destructive">
                  {error}
                </div>
              )}

              <Button
                type="submit"
                isLoading={loading}
                className="w-full dark:bg-blue-700 dark:text-white dark:hover:bg-blue-800"
                disabled={betaEnabled !== true}
              >
                Create Account
              </Button>
            </form>
          </>
        )}

        <PublicLegalLinks />

        <p className="text-center text-sm text-muted-foreground">
          Already have an account?{" "}
          <Link href="/login" className="inline-flex min-h-11 items-center text-[var(--primary-text)] hover:underline">
            Sign in
          </Link>
        </p>
      </div>
    </div>
  );
}
