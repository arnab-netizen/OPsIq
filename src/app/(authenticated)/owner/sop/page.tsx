"use client";
import { useState, useEffect } from "react";
import { EmptyState } from "@/ui/primitives/states";
import { PageHeader } from "@/ui/primitives/page-header";
import { PageContainer } from "@/ui/primitives/page-container";
import { classifyOperatorError } from "@/lib/operator-error-governance";

interface SopRow { id: string; process: string; role: string | null; steps: string[]; proofRequirements: string[]; version: number; status: string; reviewDate: string | null; stale: boolean }

/** SOP register: read-only view of versioned SOP documents. Approval, revision and retirement stay in the governed PATCH route. */
export default function SopPage() {
  const [rows, setRows] = useState<SopRow[] | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Pure fetch in the effect body (state is set only after the promise settles), like inventory/page.tsx.
  useEffect(() => {
    let live = true;
    fetch("/api/owner/sop-documents", { headers: { "Content-Type": "application/json" } })
      .then(async (res) => {
        const data = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(data?.error ?? "Request failed");
        if (live) setRows(data.sopDocuments ?? []);
      })
      .catch((e) => { if (live) setError(classifyOperatorError(e, { context: "load" }).operatorMessage); });
    return () => { live = false; };
  }, []);

  return (
    <PageContainer>
      <PageHeader title="Standard operating procedures" description="Versioned SOPs and the proof each step requires. Approved SOPs past their review date are flagged for owner review." />
      {error ? <p role="alert" className="text-sm text-red-700">{error}</p> : null}
      {rows && rows.length === 0 ? <EmptyState title="No SOPs yet" description="Draft an SOP for a recurring process so it can be approved and reused without re-approval." /> : null}
      <ul className="divide-y">
        {(rows ?? []).map((r) => (
          <li key={r.id} className="py-3">
            <p className="font-medium">
              {r.process} <span className="text-xs text-gray-500">v{r.version} · {r.status}</span>
              {r.stale ? <span className="ml-2 rounded bg-orange-100 px-2 py-0.5 text-xs text-orange-800">Review due</span> : null}
            </p>
            <p className="text-xs text-gray-600">
              {r.steps.length} step{r.steps.length === 1 ? "" : "s"} · {r.proofRequirements.length} proof requirement{r.proofRequirements.length === 1 ? "" : "s"}
              {r.reviewDate ? ` · review ${new Date(r.reviewDate).toLocaleDateString()}` : ""}
            </p>
          </li>
        ))}
      </ul>
    </PageContainer>
  );
}
