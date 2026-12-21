import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";

// A-01 hotfix: the branch must not auto-deploy on first push (suppression is read from the incoming commit's vercel.json).
describe("A-01 hotfix branch deployment suppression", () => {
  const cfg = JSON.parse(readFileSync("vercel.json", "utf8")) as {
    git?: { deploymentEnabled?: Record<string, boolean> };
    crons?: Array<{ path: string; schedule: string }>;
    ignoreCommand?: string;
  };
  it("lists the hotfix branch as disabled and never uses a wildcard or enables another branch", () => {
    const rules = cfg.git?.deploymentEnabled ?? {};
    expect(rules["claude/a01-hotfix-r22"]).toBe(false);
    expect(Object.values(rules).every((v) => v === false)).toBe(true);
    expect(Object.keys(rules).some((k) => /[*?]/.test(k))).toBe(false);
  });
  it("leaves the existing cron and ignore-build configuration unchanged", () => {
    expect(cfg.crons).toEqual([{ path: "/api/internal/cron/scheduler", schedule: "0 3 * * *" }]);
    expect(cfg.ignoreCommand).toBe("node scripts/vercel-ignore-build.mjs");
  });
});
