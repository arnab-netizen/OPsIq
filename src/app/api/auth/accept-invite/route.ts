import { PASSWORD_SCREENING_TEXT } from "@/infra/password-screening";
import type { NextRequest } from "next/server";
import { cookies } from "next/headers";
import * as bcrypt from "bcryptjs";
import { db } from "@/lib/db";
import { parseRequestBody } from "@/lib/validation";
import { requirePgRateLimit, RateLimitError, VERIFY_REDEEM_RATE_LIMIT } from "@/infra/rate-limit";
import { rateLimitClientKey, trustedClientAddress } from "@/lib/client-address";
import { issueSession, writeSessionCookie } from "@/services/auth/session-lifecycle.service";
import { BadRequestError, ConflictError, ValidationError } from "@/infra/errors";
import {
  INVALID_INVITATION_TEXT,
  InvitationConsentRequiredError,
  InvitationPasswordRejectedError,
  redeemInvitationSchema,
  redeemWorkspaceInvitation,
} from "@/services/auth/workspace-invitation.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

const CONSENT_TEXT = "Choose a password (15+ characters) and accept the Terms, the Privacy Notice and the Beta Notice to continue.";

/** POST /api/auth/accept-invite — public; authorised solely by the single-use emailed invitation token. Rate-limited per IP. */
export const POST = async (request: NextRequest) => {
  try {
    const body = await parseRequestBody(request, redeemInvitationSchema);
    const ip = rateLimitClientKey(request.headers);
    await requirePgRateLimit(`invite-redeem:${ip}`, VERIFY_REDEEM_RATE_LIMIT);
    const outcome = await redeemWorkspaceInvitation(body, {
      hashPassword: (p) => bcrypt.hash(p, 10),
      ipAddress: trustedClientAddress(request.headers) ?? (ip !== "unknown" ? ip : null),
    });

    if (!outcome.createdAccount) {
      // Existing account: membership added, no credential touched, no session minted — they sign in normally.
      return Response.json({ status: "joined", needsLogin: true, redirect: "/login" }, { status: 200, headers: { "cache-control": "no-store" } });
    }
    const issued = await issueSession(db, { userId: outcome.userId, ipAddress: ip !== "unknown" ? ip : null, userAgent: request.headers.get("user-agent") ?? null });
    writeSessionCookie(await cookies(), issued.token);
    return Response.json({ status: "joined", needsLogin: false, redirect: "/dashboard" }, { status: 200, headers: { "cache-control": "no-store" } });
  } catch (error) {
    if (error instanceof InvitationConsentRequiredError) {
      return Response.json({ error: CONSENT_TEXT, code: "CONSENT_REQUIRED" }, { status: 400, headers: { "cache-control": "no-store" } });
    }
    if (error instanceof InvitationPasswordRejectedError) return Response.json({ error: PASSWORD_SCREENING_TEXT, code: "password_rejected" }, { status: 400, headers: { "cache-control": "no-store" } });
    if (error instanceof RateLimitError) return Response.json({ error: "Too many attempts. Please wait and try again." }, { status: 429 });
    if (error instanceof ValidationError) return Response.json({ error: "Check the details you entered and try again." }, { status: 400 });
    // One fixed text for every refused link (no reason leaks which part was wrong).
    if (error instanceof BadRequestError) return Response.json({ error: INVALID_INVITATION_TEXT }, { status: 400 });
    if (error instanceof ConflictError) return Response.json({ error: "You are already a member of this workspace. Sign in to continue." }, { status: 409 });
    console.error("[ACCEPT_INVITE_FAILED]", error instanceof Error ? error.constructor.name : "UnknownError");
    return Response.json({ error: "Something went wrong. Please try again." }, { status: 500 });
  }
};
