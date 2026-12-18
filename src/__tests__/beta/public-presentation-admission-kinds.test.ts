import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PUBLIC_ADMISSION_MODES, presentationForAdmissionMode, resolvePublicAdmissionKind } from "@/domain/beta/public-presentation";

describe("public admission kinds", () => {
  it("the display-side mode list is pinned to the governed ADMISSION_MODES (source-level, no DB import)", () => {
    const src = readFileSync(join(process.cwd(), "src/services/beta/platform-settings.service.ts"), "utf8");
    const m = /export const ADMISSION_MODES = \[([^\]]+)\] as const/.exec(src);
    expect(m).not.toBeNull();
    const governed = m![1].split(",").map((x) => x.trim().replace(/"/g, "")).filter(Boolean);
    expect([...PUBLIC_ADMISSION_MODES].sort()).toEqual(governed.sort());
  });
  it("exact-matches the four modes; everything else is UNRESOLVED (never a silent INVITE_ONLY)", () => {
    for (const m of PUBLIC_ADMISSION_MODES) expect(resolvePublicAdmissionKind(m)).toBe(m);
    for (const v of [null, undefined, "", "open_beta", " OPEN_BETA", "bogus", 0, 7, {}, []]) {
      expect(resolvePublicAdmissionKind(v as never)).toBe("UNRESOLVED");
    }
  });
  it("only OPEN_BETA offers a direct signup; unresolved wording is exact and makes no mode claim", () => {
    for (const m of PUBLIC_ADMISSION_MODES) expect(presentationForAdmissionMode(m).openRegistration).toBe(m === "OPEN_BETA");
    const u = presentationForAdmissionMode(null);
    expect(u.primaryCtaHref).toBe("/beta");
    expect(JSON.stringify(u)).not.toMatch(/invit|waitlist|closed|paused|credit card required\.? You can/i);
  });
});
