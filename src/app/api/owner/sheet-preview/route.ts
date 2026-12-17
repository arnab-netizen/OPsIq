/**
 * GET /api/owner/sheet-preview?connectionId=&spreadsheetId=&range= — READ-ONLY preview of an allowlisted Google Sheet (G6).
 * OWNER_MANAGE, workspace-scoped; allowlist + token lifecycle + bounded preview enforced in the service. Never writes business data.
 */
import { z } from "zod";
import { withCanonicalEnforcement, type CanonicalAuthContext } from "@/lib/canonical-route-enforcement";
import { canonicalJson } from "@/lib/canonical-json-response";
import { CAPABILITIES } from "@/domain/constants/capabilities";
import { parseOrThrow } from "@/lib/validation";
import { readAllowlistedSheet } from "@/services/external-systems/governed-sheet-read.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const QuerySchema = z.object({
  connectionId: z.string().min(1).max(100),
  spreadsheetId: z.string().min(10).max(100),
  range: z.string().max(100).optional(),
});

export const GET = withCanonicalEnforcement(
  async (ctx: CanonicalAuthContext) => {
    const sp = new URL(ctx.request!.url).searchParams;
    const q = parseOrThrow(QuerySchema, { connectionId: sp.get("connectionId") ?? undefined, spreadsheetId: sp.get("spreadsheetId") ?? undefined, range: sp.get("range") ?? undefined });
    const preview = await readAllowlistedSheet({ workspaceId: ctx.verifiedWorkspaceId, actorId: ctx.verifiedActorId, connectionId: q.connectionId, spreadsheetId: q.spreadsheetId, sheetRange: q.range });
    return canonicalJson(preview, { status: 200, headers: { "cache-control": "no-store" } });
  },
  { requireCapabilities: [CAPABILITIES.OWNER_MANAGE], requireWorkspace: true },
);
