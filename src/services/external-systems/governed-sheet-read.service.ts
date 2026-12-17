/**
 * Governed READ-ONLY entry to a Google Sheet (G6, owner decision 2026-12-16). Composes the existing pieces and adds no new
 * credential path: the workspace allowlist (fail closed: a sheet not on it is never fetched), the encrypted-token lifecycle
 * (an expired/missing token means "reconnect", never a silent refresh here), the SSRF-safe extractor (only the read-only values
 * endpoint with a validated id and range), and the existing import-format converter. Returns a bounded PREVIEW; persisting rows
 * remains the separate governed import (with its own approval), so this can never change business data. Each read is audited
 * (ids and counts only, never cell values). Tests inject a simulated provider through `fetchImpl`; no live OAuth is involved.
 */
import type { PrismaClient } from "@/generated/prisma/client";
import { db } from "@/lib/db";
import { emitAuditEvent } from "@/infra/audit";
import { AUDIT_EVENTS } from "@/domain/constants/audit-events";
import { ForbiddenError, UnauthorizedError } from "@/infra/errors";
import type { ImportResult } from "@/domain/external-systems/import-parser";
import { isSpreadsheetAllowed } from "@/services/external-systems/spreadsheet-allowlist.service";
import { getValidOAuthToken } from "@/services/external-systems/token-lifecycle.service";
import { convertSheetRowsToImportFormat, extractGoogleSheetData } from "@/services/external-systems/google-sheets-oauth.service";

export const MAX_SHEET_PREVIEW_ROWS = 500;

export interface GovernedSheetReadInput {
  workspaceId: string;
  actorId: string;
  connectionId: string;
  spreadsheetId: string;
  sheetRange?: string;
  headersRow?: number;
  fetchImpl?: (input: string, init?: RequestInit) => Promise<Response>;
}
export interface GovernedSheetPreview { spreadsheetId: string; headers: string[]; totalRows: number; truncated: boolean; preview: ImportResult }

export async function readAllowlistedSheet(input: GovernedSheetReadInput): Promise<GovernedSheetPreview> {
  if (!(await isSpreadsheetAllowed(input.workspaceId, input.spreadsheetId))) throw new ForbiddenError("This spreadsheet is not on the workspace allowlist.");
  const token = await getValidOAuthToken(db as unknown as PrismaClient, input.connectionId, input.workspaceId);
  if (!token) throw new UnauthorizedError("The Google connection is missing or expired; reconnect it.");
  const sheet = await extractGoogleSheetData({
    accessToken: token.accessToken, spreadsheetId: input.spreadsheetId, sheetRange: input.sheetRange, headersRow: input.headersRow, fetchImpl: input.fetchImpl,
  });
  const truncated = sheet.rows.length > MAX_SHEET_PREVIEW_ROWS;
  const preview = convertSheetRowsToImportFormat({ ...sheet, rows: sheet.rows.slice(0, MAX_SHEET_PREVIEW_ROWS) });
  await emitAuditEvent({
    workspaceId: input.workspaceId, actorId: input.actorId, eventName: AUDIT_EVENTS.SPREADSHEET_READ, entityType: "external_spreadsheet", entityId: input.spreadsheetId,
    payload: { connectionId: input.connectionId, rows: sheet.rows.length, truncated }, visibility: "internal",
  });
  return { spreadsheetId: input.spreadsheetId, headers: sheet.headers, totalRows: sheet.rows.length, truncated, preview };
}
