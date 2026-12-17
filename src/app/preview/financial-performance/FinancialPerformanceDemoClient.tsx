"use client";

import { useReducer } from "react";
import {
  applyEvent,
  checkDraft,
  initialState,
  nextStep,
  type DemoEvent,
  type DemoEventInput,
  type DemoRole,
  type DemoState,
  type RecommendedAction,
  type Scenario,
  analyse,
} from "@/domain/financial-performance-demo";

type Model = ReturnType<typeof analyse>;

const money = (n: number | null) => (n === null ? "n/a" : `$${n.toLocaleString("en-US")}`);

interface Props {
  model: Model;
}

export function FinancialPerformanceDemoClient({ model }: Props) {
  const [state, dispatch] = useReducer(
    (s: DemoState, e: DemoEvent) => applyEvent(s, e, model.actions),
    model.actions,
    initialState,
  );
  const name = (id: string) => model.data.customers.find((c) => c.id === id)?.name ?? id;
  let counter = state.log.length;
  const send = (e: DemoEventInput) => dispatch({ ...e, id: `e-${++counter}-${e.type}-${e.actionId}` } as DemoEvent);

  return (
    <div className="mt-8 space-y-10">
      <section aria-labelledby="cash">
        <h2 id="cash" className="text-xl font-semibold">1. Cash estimate (30 days), not a promise</h2>
        <p className="mt-2 text-sm">
          Expected {money(model.forecast.expectedBase)}; plausible range {money(model.forecast.lowBase)} to {money(model.forecast.highBase)}.
        </p>
        <p className="mt-1 text-xs text-muted-foreground">{model.forecast.disclaimer}</p>
        <h3 className="mt-4 text-sm font-semibold">Overdue money deliberately left out of the estimate</h3>
        <ul className="mt-1 list-disc pl-5 text-sm">
          {model.forecast.excluded.map((x) => (
            <li key={x.invoiceId}>{x.invoiceId}: {money(x.amountBase)}, reason {x.reason.replaceAll("_", " ").toLowerCase()}</li>
          ))}
          {model.duplicates.map((d) => (
            <li key={d}>{d}: removed as an exact duplicate of another record</li>
          ))}
        </ul>
      </section>

      <section aria-labelledby="clients">
        <h2 id="clients" className="text-xl font-semibold">2. Client profitability</h2>
        <table className="mt-2 w-full text-left text-sm">
          <thead><tr><th scope="col">Client</th><th scope="col">Revenue</th><th scope="col">Delivery cost</th><th scope="col">Margin</th><th scope="col">Band</th></tr></thead>
          <tbody>
            {model.profit.map((p) => (
              <tr key={p.customerId}>
                <th scope="row" className="font-normal">{name(p.customerId)}</th>
                <td>{money(p.revenueBase)}</td><td>{money(p.costBase)}</td>
                <td>{p.marginPct === null ? "n/a" : `${p.marginPct}%`}</td><td>{p.band}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </section>

      <section aria-labelledby="actions">
        <h2 id="actions" className="text-xl font-semibold">3. What to do first, with the evidence</h2>
        <ol className="mt-3 space-y-6">
          {model.actions.map((a) => (
            <ActionCard key={a.id} action={a} name={name(a.customerId)} state={state} send={send} />
          ))}
        </ol>
      </section>

      <section aria-labelledby="audit">
        <h2 id="audit" className="text-xl font-semibold">4. Audit trail (every attempt, including refused ones)</h2>
        {state.log.length === 0 ? <p className="mt-2 text-sm text-muted-foreground">No events yet.</p> : (
          <ol className="mt-2 space-y-1 text-sm">
            {state.log.map((l) => (
              <li key={l.seq}>#{l.seq} {l.role.toLowerCase()} {l.type}: {l.ok ? "OK" : "REFUSED"}, {l.detail}</li>
            ))}
          </ol>
        )}
      </section>

      <section aria-labelledby="real" className="rounded-md border p-4 text-sm">
        <h2 id="real" className="font-semibold">What is real and what is simulated</h2>
        <ul className="mt-2 list-disc pl-5">
          <li>Real: the aging, de-duplication, credit-note and partial-payment arithmetic, the estimate rules, the margin calculation, the approval rules and the task state machine run as written.</li>
          <li>Simulated: the accounting data, the customers, the staff, the payment outcomes. No integration exists in this demo.</li>
          <li>Never done: sending messages, connecting a ledger, storing anything. Drafts are text on this page only.</li>
          <li>Not claimed: that these estimate rates are accurate for any business. They are illustrative assumptions.</li>
        </ul>
      </section>
    </div>
  );
}

function ActionCard({ action, name, state, send }: {
  action: RecommendedAction;
  name: string;
  state: DemoState;
  send: (e: DemoEventInput) => void;
}) {
  const run = state.runs[action.id];
  const step = nextStep(run);
  const act = (role: DemoRole) => (type: "ADVANCE" | "ACCEPT_PROOF") => send({ type, actionId: action.id, role });
  const draftCheck = action.draft ? checkDraft(action, run.decision === "APPROVED") : null;
  const scenarios: { s: Scenario; label: string }[] = [
    { s: "RESOLVED", label: "Simulate: resolved" },
    { s: "PARTIAL", label: "Simulate: partly resolved" },
    { s: "NOT_RESOLVED", label: "Simulate: not resolved" },
  ];
  return (
    <li className="rounded-md border p-4">
      <p className="text-xs uppercase tracking-wide text-muted-foreground">Priority {action.rank} · {action.kind.replaceAll("_", " ")} · exposure {money(action.exposureBase)}</p>
      <h3 className="mt-1 font-semibold">{action.title}</h3>
      <p className="mt-1 text-xs text-muted-foreground">Client: {name}</p>
      <h4 className="mt-3 text-sm font-semibold">Why (evidence)</h4>
      <ul className="list-disc pl-5 text-sm">{action.evidence.map((e) => <li key={e}>{e}</li>)}</ul>
      {action.draft && (
        <>
          <h4 className="mt-3 text-sm font-semibold">Draft message (never sent)</h4>
          <pre className="whitespace-pre-wrap rounded bg-muted p-3 text-xs">{action.draft}</pre>
          {draftCheck && <p className="text-xs">Message policy check: {draftCheck.status.replaceAll("_", " ").toLowerCase()}. Sending is disabled in this demo.</p>}
        </>
      )}
      <p className="mt-3 text-sm">Decision: <strong>{run.decision}</strong>. Task: <strong>{run.taskStatus ?? "none"}</strong>.</p>
      {run.outcome && (
        <p className="mt-1 text-sm">
          Outcome (SIMULATED): {run.outcome.status.replaceAll("_", " ").toLowerCase()}; exposure {money(run.outcome.exposureBefore)} before, {money(run.outcome.exposureAfter)} after.
        </p>
      )}
      <div className="mt-3 flex flex-wrap gap-2">
        {step.kind === "DECIDE" && (["APPROVED", "REJECTED", "DEFERRED"] as const).map((d) => (
          <button key={d} type="button" className="rounded border px-3 py-1 text-sm" onClick={() => send({ type: "DECIDE", actionId: action.id, role: "OWNER", decision: d })}>Owner: {d.toLowerCase()}</button>
        ))}
        {step.kind === "ADVANCE" && step.role && (
          <button type="button" className="rounded border px-3 py-1 text-sm" onClick={() => act(step.role as DemoRole)("ADVANCE")}>{step.role === "OWNER" ? "Owner" : "Staff"}: {step.label}</button>
        )}
        {step.kind === "ACCEPT_PROOF" && <button type="button" className="rounded border px-3 py-1 text-sm" onClick={() => act("OWNER")("ACCEPT_PROOF")}>Owner: {step.label}</button>}
        {step.kind === "APPROVE_COMPLETE" && (
          <button type="button" className="rounded border px-3 py-1 text-sm" onClick={() => send({ type: "APPROVE_COMPLETE", actionId: action.id, role: "OWNER" })}>Owner: {step.label}</button>
        )}
        {step.kind === "MEASURE" && scenarios.map(({ s, label }) => (
          <button key={s} type="button" className="rounded border px-3 py-1 text-sm" onClick={() => send({ type: "MEASURE", actionId: action.id, role: "OWNER", scenario: s })}>{label}</button>
        ))}
        {step.kind === "NONE" && <span className="text-sm text-muted-foreground">{step.label}</span>}
      </div>
      <p className="mt-1 text-xs text-muted-foreground">Next: {step.label}</p>
    </li>
  );
}
