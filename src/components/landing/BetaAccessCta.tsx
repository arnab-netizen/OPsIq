"use client";

/**
 * The homepage's public cold-traffic beta-access entry point.
 *
 * Renders as a trigger (styled by the caller via `triggerClassName` to match
 * whichever spot on the landing page it appears — header nav link, hero
 * button, or final-CTA button) that opens the shared, accessible `Modal`
 * primitive containing a lightweight capture form (email required, first
 * name optional). This is the only client-side island on an otherwise
 * server-rendered landing page — see LandingPage.tsx.
 *
 * Business logic (persistence, rate limiting, deduplication, audit) all
 * lives server-side in POST /api/beta-requests; this component only
 * collects input, shows state, and reports the server's own response
 * copy — it never decides success/failure itself.
 */

import { useEffect, useRef, useState, type FormEvent } from "react";
import { Modal, Input, Button } from "@/ui/primitives";
import {
  captureFirstTouchAttribution,
  cleanPath,
  type AcquisitionAttribution,
} from "@/lib/attribution/acquisition-attribution";

interface BetaAccessCtaProps {
  triggerClassName: string;
  triggerLabel?: string;
  /** Where the no-JavaScript fallback link goes (a server-rendered page). */
  fallbackHref?: string;
}

type SubmitStatus = "idle" | "submitting" | "success" | "error";

const DEFAULT_LABEL = "Request beta access";

const DEFAULT_SUCCESS_MESSAGE =
  "Your beta request has been received. We're opening access gradually, so immediate access isn't guaranteed — we'll follow up by email if you're selected.";

const DEFAULT_ERROR_MESSAGE = "Something went wrong. Please try again.";

export function BetaAccessCta({ triggerClassName, triggerLabel = DEFAULT_LABEL, fallbackHref = "/beta" }: BetaAccessCtaProps) {
  const [isOpen, setIsOpen] = useState(false);
  const [email, setEmail] = useState("");
  const [firstName, setFirstName] = useState("");
  const [status, setStatus] = useState<SubmitStatus>("idle");
  const [message, setMessage] = useState<string | null>(null);
  const attributionRef = useRef<AcquisitionAttribution>({});

  // First-touch acquisition attribution for this tab (UTM tags, landing
  // path, external referrer host) — read client-side only, never via
  // next/navigation's useSearchParams, so this component carries no
  // Suspense-boundary requirement and does no server-side work of its own.
  // See src/lib/attribution/acquisition-attribution.ts.
  useEffect(() => {
    attributionRef.current = captureFirstTouchAttribution(window);
  }, []);

  function resetAndClose() {
    setIsOpen(false);
    setEmail("");
    setFirstName("");
    setStatus("idle");
    setMessage(null);
  }

  async function handleSubmit(e: FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (status === "submitting") return; // double-submit protection

    setStatus("submitting");
    setMessage(null);

    try {
      const res = await fetch("/api/beta-requests", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          email,
          ...(firstName.trim() ? { firstName: firstName.trim() } : {}),
          ...attributionRef.current,
          ...(cleanPath(window.location.pathname) ? { conversionPath: window.location.pathname } : {}),
        }),
      });
      const body = await res.json().catch(() => null);

      if (res.ok && body?.success) {
        setStatus("success");
        setMessage(typeof body.message === "string" ? body.message : DEFAULT_SUCCESS_MESSAGE);
      } else {
        setStatus("error");
        setMessage(typeof body?.error === "string" ? body.error : DEFAULT_ERROR_MESSAGE);
      }
    } catch {
      setStatus("error");
      setMessage(DEFAULT_ERROR_MESSAGE);
    }
  }

  return (
    <>
      <button type="button" className={triggerClassName} data-beta-js-trigger="" onClick={() => setIsOpen(true)}>
        {triggerLabel}
      </button>
      {/* Without JavaScript the button above cannot open the form: hide it and offer a plain link to the server-rendered
          beta page instead (server HTML only; React never renders <noscript> children on the client). */}
      <noscript>
        <style>{"[data-beta-js-trigger]{display:none!important}"}</style>
        <a href={fallbackHref} className={triggerClassName}>
          {triggerLabel}
        </a>
      </noscript>

      <Modal isOpen={isOpen} onClose={resetAndClose} title="Request beta access">
        {status === "success" ? (
          <div className="flex flex-col gap-4">
            <p role="status" className="text-sm text-foreground">
              {message ?? DEFAULT_SUCCESS_MESSAGE}
            </p>
            <Button type="button" variant="outline" onClick={resetAndClose} className="self-end">
              Close
            </Button>
          </div>
        ) : (
          <form onSubmit={handleSubmit} className="flex flex-col gap-4">
            <p className="text-sm text-muted-foreground">
              OpsIQ access is being opened gradually. Tell us where to reach you and we&rsquo;ll follow up as access opens.
            </p>
            <Input
              label="Email"
              type="email"
              required
              autoComplete="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              disabled={status === "submitting"}
            />
            <Input
              label="First name (optional)"
              type="text"
              autoComplete="given-name"
              value={firstName}
              onChange={(e) => setFirstName(e.target.value)}
              disabled={status === "submitting"}
            />
            {status === "error" && (
              <p role="alert" className="text-sm text-destructive">
                {message ?? DEFAULT_ERROR_MESSAGE}
              </p>
            )}
            <Button type="submit" isLoading={status === "submitting"} className="w-full">
              Request beta access
            </Button>
          </form>
        )}
      </Modal>
    </>
  );
}
