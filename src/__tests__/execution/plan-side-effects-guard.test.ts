/**
 * A08-F07 extension: a work breakdown has NO effect a database rollback cannot undo. The planning and assignment services must
 * import nothing that sends, queues, schedules or learns, and every audit write inside them must use the surrounding transaction
 * (so a refused plan leaves no audit row either). Downstream consumers read only committed rows.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const FILES = ["src/services/execution/process-task-delegation.service.ts", "src/services/execution/task-assignment.service.ts"];
const read = (f: string) => readFileSync(join(process.cwd(), f), "utf8");

describe("work-breakdown side-effect boundary", () => {
  for (const f of FILES) {
    it(`${f.split("/").pop()} imports no notification, email, queue, scheduler, webhook or learning module`, () => {
      const imports = read(f).split("\n").filter((l) => /^\s*import\s/.test(l)).join("\n");
      expect(imports).not.toMatch(/notif|email|resend|mailer|queue|job|schedul|cron|webhook|learning|outbox|fetch/i);
    });
    it(`${f.split("/").pop()} performs no network, timer or deferred work`, () => {
      const code = read(f).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
      expect(code).not.toMatch(/\bfetch\(|setTimeout\(|setInterval\(|queueMicrotask\(|process\.nextTick\(|\bafter\(|waitUntil\(/);
    });
  }
  it("every emitAuditEvent in the planning path is bound to the transaction (or the injected transactional emitter)", () => {
    const code = read(FILES[0]).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    const calls = code.match(/emitAuditEvent\(\{[\s\S]*?\}, tx as never\)/g) ?? [];
    const all = code.match(/emitAuditEvent\(/g) ?? [];
    expect(all.length).toBeGreaterThan(0);
    expect(calls.length).toBe(all.length);
  });
  it("the assignment service's audit write goes through the transaction client", () => {
    const code = read(FILES[1]).replace(/\/\*[\s\S]*?\*\/|\/\/.*$/gm, "");
    expect(code).toMatch(/await emit\(\{[\s\S]*?\}, tx as never\)/);
  });
});
