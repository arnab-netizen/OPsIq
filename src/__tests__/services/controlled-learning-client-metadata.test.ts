import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";
import { findReservedMetadataKeys, RESERVED_SERVER_METADATA_KEYS, clientCandidateMetadataSchema } from "@/services/controlled-learning-client-metadata";

/**
 * Downstream governed-candidate recognition is a pattern over the stored metadata JSON. These tests prove that exact pattern
 * cannot be produced from client metadata that passes the rule, which is the property the create route relies on.
 */
const GOVERNED = /"domain":"(finance|process_execution)"/;
const passes = (m: unknown) => findReservedMetadataKeys(m).length === 0;

describe("client metadata cannot carry server-owned provenance", () => {
  it("refuses the governed domain tag, flat and nested, in any key case", () => {
    expect(passes({ domain: "finance" })).toBe(false);
    expect(passes({ Domain: "process_execution" })).toBe(false);
    expect(passes({ a: { b: { domain: "finance" } } })).toBe(false);
    expect(passes({ list: [{ ok: 1 }, { DOMAIN: "finance" }] })).toBe(false);
  });

  it("refuses every other server-written provenance key the bridges set", () => {
    for (const k of RESERVED_SERVER_METADATA_KEYS) expect(passes({ [k]: "x" })).toBe(false);
    for (const k of ["verificationId", "evidenceProvenance", "processGate", "submittedByActorId", "reachedTarget"]) expect(passes({ [k]: 1 })).toBe(false);
  });

  it("fails closed on nesting deeper than the bound instead of scanning unboundedly", () => {
    let deep: Record<string, unknown> = { x: 1 };
    for (let i = 0; i < 40; i++) deep = { n: deep };
    expect(passes(deep)).toBe(false);
  });

  it("accepts ordinary descriptive metadata (negative control)", () => {
    expect(passes({ note: "monthly review", tags: ["ops", "q1"], nested: { owner: "ops lead", count: 3 } })).toBe(true);
    expect(passes({})).toBe(true);
    expect(passes(undefined)).toBe(true);
  });

  it("anything that passes the rule cannot serialise to the governed-domain pattern", () => {
    const samples: unknown[] = [
      { note: "x" },
      { description: '"domain":"finance"' },
      { text: "the domain is finance" },
      { a: { b: ["domain", "finance"] } },
    ];
    for (const m of samples) {
      expect(passes(m)).toBe(true);
      expect(GOVERNED.test(JSON.stringify(m))).toBe(false);
    }
    // contrast: the same pattern does match what the rule refuses
    expect(GOVERNED.test(JSON.stringify({ x: { domain: "finance" } }))).toBe(true);
  });

  it("the exported schema refuses forged provenance with a precise message and accepts descriptive metadata", () => {
    const bad = clientCandidateMetadataSchema.safeParse({ domain: "finance" });
    expect(bad.success).toBe(false);
    expect(JSON.stringify(bad)).toContain("metadata.domain");
    expect(clientCandidateMetadataSchema.safeParse({ nested: { evidenceProvenance: { independence: "INDEPENDENT" } } }).success).toBe(false);
    expect(clientCandidateMetadataSchema.safeParse({ note: "ok" }).success).toBe(true);
    expect(clientCandidateMetadataSchema.safeParse(undefined).success).toBe(true);
  });

  it("the create route uses that exact schema for the request-body metadata field (wiring)", () => {
    const route = readFileSync(resolve(__dirname, "../../app/api/owner/learning-candidates/route.ts"), "utf8");
    expect(route).toMatch(/metadata:\s*clientCandidateMetadataSchema/);
    expect(route).not.toMatch(/metadata:\s*z\.record/);
  });
});
