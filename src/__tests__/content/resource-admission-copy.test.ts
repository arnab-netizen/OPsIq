import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";

const DIR = join(process.cwd(), "content/resources");
const files = readdirSync(DIR).filter((f) => f.endsWith(".md"));

describe("resource articles make no admission or dead-end claims", () => {
  it("has articles to check", () => expect(files.length).toBeGreaterThan(0));
  for (const f of files) {
    it(`${f}: no 'button below' reference, no 'controlled beta', no instruction contradicting the live admission state`, () => {
      const t = readFileSync(join(DIR, f), "utf8");
      expect(t).not.toMatch(/button below/i);
      expect(t).not.toMatch(/controlled beta/i);
      expect(t).not.toMatch(/request access on the beta page/i);
    });
  }
});
