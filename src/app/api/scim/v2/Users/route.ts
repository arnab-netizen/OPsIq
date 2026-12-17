import type { NextRequest } from "next/server";
import { scimError, scimOk, withScim } from "@/lib/scim-http";
import { scimListUsers } from "@/services/workspace/scim.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET — list members (SCIM ListResponse); supports filter=userName eq "email". */
export const GET = (request: NextRequest) => withScim(request, async (p) => scimOk(await scimListUsers(p, request.nextUrl.searchParams.get("filter"))));

/** POST — not supported: accounts are created only through an invitation the person redeems themselves (their own consents and password). */
export const POST = (request: NextRequest) => withScim(request, async () => scimError(501, "Provisioning is done by invitation; SCIM supports deprovisioning only."));
