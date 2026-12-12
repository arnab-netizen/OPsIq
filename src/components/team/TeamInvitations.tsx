"use client";

/**
 * /owner/team — invite people to the workspace. Presentation only: every rule (who may invite, allowed roles, rate and
 * resend limits, token handling, activation after redemption) lives in the server routes under /api/onboarding/invit*.
 * The invitation link is only ever emailed; it is never shown here.
 */
import { useCallback, useEffect, useState } from "react";
import { Button, EmptyState, ErrorState, PageContainer, PageHeader } from "@/ui/primitives";
import { useCapabilities } from "@/context/capabilities-context";
import { CAPABILITIES } from "@/domain/constants/capabilities";

interface Invitation { id: string; email: string; role: string; status: string; expiresAt: string; sendCount: number }
type Outcome = "SENT" | "FAILED" | "NO_PROVIDER";

const ROLE_LABEL: Record<string, string> = { approver: "Approver — can approve work", submitter: "Team member — can do and submit work", viewer: "Viewer — read only" };
const OUTCOME_TEXT: Record<Outcome, string> = {
  SENT: "Invitation emailed. The link works once and expires in 7 days.",
  FAILED: "The invitation was saved but the email could not be sent. Use Resend to try again.",
  NO_PROVIDER: "The invitation was saved but email delivery is not configured, so nothing was sent.",
};

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { headers: { "Content-Type": "application/json" }, ...init });
  const data = (await res.json().catch(() => ({}))) as T & { error?: string; message?: string };
  if (!res.ok) throw new Error(data.error ?? data.message ?? "Something went wrong. Please try again.");
  return data;
}

export function TeamInvitations() {
  const canManage = useCapabilities().includes(CAPABILITIES.OWNER_ONBOARD);
  const [list, setList] = useState<Invitation[] | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [email, setEmail] = useState("");
  const [role, setRole] = useState("submitter");
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ kind: "ok" | "error"; text: string } | null>(null);

  const load = useCallback(async () => {
    try { setList((await api<{ invitations: Invitation[] }>("/api/onboarding/invitations")).invitations); setLoadError(false); }
    catch { setLoadError(true); }
  }, []);
  // eslint-disable-next-line react-hooks/set-state-in-effect -- fetch on mount when the caller may manage invitations
  useEffect(() => { if (canManage) void load(); }, [canManage, load]);

  async function act(fn: () => Promise<{ emailOutcome?: Outcome } | unknown>) {
    if (busy) return;
    setBusy(true); setMsg(null);
    try {
      const r = (await fn()) as { emailOutcome?: Outcome };
      setMsg({ kind: "ok", text: r.emailOutcome ? OUTCOME_TEXT[r.emailOutcome] : "Done." });
      await load();
    } catch (e) {
      setMsg({ kind: "error", text: e instanceof Error ? e.message : "Something went wrong. Please try again." });
    } finally { setBusy(false); }
  }

  if (!canManage) {
    return (
      <PageContainer>
        <PageHeader title="Team" description="Invite people to work with you." />
        <p data-testid="team-no-access" className="text-sm text-muted-foreground">Only the workspace owner or an administrator can invite people.</p>
      </PageContainer>
    );
  }

  return (
    <PageContainer>
      <PageHeader title="Team" description="Invite people by email. They join only after they open the link you send." />
      <form
        data-testid="team-invite-form" noValidate className="flex flex-col gap-3 sm:max-w-md"
        onSubmit={(e) => { e.preventDefault(); void act(async () => { const r = await api<{ emailOutcome: Outcome }>("/api/onboarding/invite", { method: "POST", body: JSON.stringify({ email, role }) }); setEmail(""); return r; }); }}
      >
        <label className="flex flex-col gap-1 text-sm">Email address
          <input type="email" value={email} onChange={(e) => setEmail(e.target.value)} autoComplete="off" required className="min-h-11 rounded-md border border-border bg-background px-3" />
        </label>
        <label className="flex flex-col gap-1 text-sm">What they can do
          <select value={role} onChange={(e) => setRole(e.target.value)} className="min-h-11 rounded-md border border-border bg-background px-3">
            {Object.entries(ROLE_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
        </label>
        <div><Button type="submit" isLoading={busy} disabled={busy || email.trim() === ""}>Send invitation</Button></div>
      </form>
      {msg && <p role={msg.kind === "error" ? "alert" : "status"} data-testid="team-message" className={`text-sm ${msg.kind === "error" ? "text-destructive" : "text-foreground"}`}>{msg.text}</p>}

      <h2 className="mt-6 text-base font-semibold">Waiting to join</h2>
      {loadError ? <ErrorState title="Couldn't load invitations" message="Please try again." onRetry={() => void load()} />
        : list === null ? <p className="text-sm text-muted-foreground">Loading…</p>
        : list.length === 0 ? <EmptyState title="No pending invitations" description="People you invite appear here until they join." />
        : (
          <ul data-testid="team-pending" className="m-0 flex list-none flex-col gap-2 p-0">
            {list.map((i) => (
              <li key={i.id} data-testid="team-pending-item" className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-border p-3 text-sm">
                <span className="min-w-0 [overflow-wrap:anywhere]">{i.email} · {ROLE_LABEL[i.role]?.split(" — ")[0] ?? i.role} · expires {i.expiresAt.slice(0, 10)}</span>
                <span className="flex gap-2">
                  <Button type="button" variant="outline" disabled={busy} onClick={() => void act(() => api(`/api/onboarding/invitations/${i.id}/resend`, { method: "POST" }))}>Resend</Button>
                  <Button type="button" variant="outline" disabled={busy} onClick={() => void act(() => api(`/api/onboarding/invitations/${i.id}`, { method: "DELETE" }))}>Revoke</Button>
                </span>
              </li>
            ))}
          </ul>
        )}
    </PageContainer>
  );
}
