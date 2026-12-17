import { describe, it, expect } from "vitest";
import { existsSync } from "node:fs";
import { join } from "node:path";
import manifest from "@/app/manifest";

describe("web app manifest", () => {
  const m = manifest();
  it("declares installability basics and the public start URL", () => {
    expect(m.name).toBe("OpsIQ");
    expect(m.start_url).toBe("/");
    expect(m.display).toBe("standalone");
  });
  it("references 192 and 512 square icons that exist in /public", () => {
    const sizes = (m.icons ?? []).map((i) => i.sizes);
    expect(sizes).toEqual(expect.arrayContaining(["192x192", "512x512"]));
    for (const i of m.icons ?? []) expect(existsSync(join(process.cwd(), "public", i.src.replace(/^\//, "")))).toBe(true);
  });
  it("makes no offline/push claim (no service worker is shipped)", () => {
    expect(existsSync(join(process.cwd(), "public", "sw.js"))).toBe(false);
  });
});
