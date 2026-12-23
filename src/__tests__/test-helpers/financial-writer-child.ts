/**
 * Test-only: runs ONE real service writer in its own process (its own database pool), so a test can race it against an in-flight
 * completion without the shared max:1 test pool serialising them. Protocol: prints READY, waits for one JSON line {op,args} on stdin,
 * runs it, prints one JSON line {ok,error?}. Never imported by application code. Refuses a non-loopback database.
 */
import { createInterface } from "node:readline";

const url = process.env.DATABASE_URL ?? "";
if (!/@(127\.0\.0\.1|localhost|\[::1\])[:/]/.test(url)) { process.stdout.write(JSON.stringify({ ok: false, error: "refusing a non-loopback database" }) + "\n"); process.exit(2); }

async function main() {
  const { createApproval, makeDecision } = await import("@/services/owner-mode/approval-resolution.service");
  const { createLocation, archiveLocation, revokeMemberBusinessScope } = await import("@/services/workspace/location.service");
  process.stdout.write("READY\n");
  const rl = createInterface({ input: process.stdin });
  const line: string = await new Promise((r) => rl.once("line", r));
  const { op, args } = JSON.parse(line) as { op: string; args: unknown[] };
  try {
    const ops: Record<string, (...a: never[]) => Promise<unknown>> = { createApproval, makeDecision, createLocation, archiveLocation, revokeMemberBusinessScope };
    await (ops[op] as (...a: unknown[]) => Promise<unknown>)(...args);
    process.stdout.write(JSON.stringify({ ok: true }) + "\n");
  } catch (e) {
    process.stdout.write(JSON.stringify({ ok: false, error: String((e as Error)?.message ?? e).slice(0, 300) }) + "\n");
  }
  process.exit(0);
}
void main();
