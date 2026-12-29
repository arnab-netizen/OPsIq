import { z } from "zod";

/**
 * Server-owned Learning candidate provenance.
 *
 * Governed candidates are recognised downstream by a pattern over the stored `metadata` JSON (`"domain":"finance"` or
 * `"domain":"process_execution"`), and that recognition selects the server's evidence-reconciliation path. A client that
 * could write those keys through the public create route would therefore choose the assessment path and could present
 * client-written text as verification provenance. Provenance is written only by the server bridges (finance learning bridge,
 * process-execution outcome verification), never by a request body, so the create route refuses these keys at any depth.
 */
export const RESERVED_SERVER_METADATA_KEYS: ReadonlySet<string> = new Set([
  "domain",
  "verificationid",
  "outcomeid",
  "actionid",
  "cycleid",
  "signalid",
  "taskkey",
  "sourcefamily",
  "findingcode",
  "recommendationcode",
  "verificationstatus",
  "verificationclassification",
  "reachedtarget",
  "submittedbyactorid",
  "evidenceprovenance",
  "processgate",
]);

const MAX_DEPTH = 12;

/** Reserved keys present anywhere in the value (case-insensitive, nested objects and arrays, bounded depth). Deeper than the bound fails closed. */
export function findReservedMetadataKeys(value: unknown, path = "metadata", depth = 0, found: string[] = []): string[] {
  if (depth > MAX_DEPTH) {
    found.push(`${path} (nesting too deep)`);
    return found;
  }
  if (Array.isArray(value)) {
    value.forEach((v, i) => findReservedMetadataKeys(v, `${path}[${i}]`, depth + 1, found));
  } else if (value !== null && typeof value === "object") {
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      if (RESERVED_SERVER_METADATA_KEYS.has(k.toLowerCase())) found.push(`${path}.${k}`);
      findReservedMetadataKeys(v, `${path}.${k}`, depth + 1, found);
    }
  }
  return found;
}

/** The request-body `metadata` field of the create route: free descriptive text only, never server-owned provenance. Used by the route as-is. */
export const clientCandidateMetadataSchema = z.record(z.string(), z.unknown()).optional().superRefine((m, ctx) => {
  const reserved = findReservedMetadataKeys(m);
  if (reserved.length > 0) ctx.addIssue({ code: "custom", message: `metadata may not set server-owned provenance fields: ${reserved.slice(0, 5).join(", ")}` });
});
