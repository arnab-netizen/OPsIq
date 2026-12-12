import type { NextRequest } from "next/server";
import { z } from "zod/v4";
import { scimOk, withScim } from "@/lib/scim-http";
import { scimDeleteUser, scimGetUser, scimPatchUser } from "@/services/workspace/scim.service";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";
const idSchema = z.string().uuid();
type Ctx = { params: Promise<{ userId: string }> };
const id = async (c: Ctx) => { const r = idSchema.safeParse((await c.params).userId); return r.success ? r.data : "00000000-0000-0000-0000-000000000000"; };

export const GET = async (request: NextRequest, c: Ctx) => withScim(request, async (p) => scimOk(await scimGetUser(p, await id(c))));
/** PATCH — only `active` is supported (false suspends and ends sessions; true reactivates a suspended member). */
export const PATCH = async (request: NextRequest, c: Ctx) => withScim(request, async (p) => scimOk(await scimPatchUser(p, await id(c), await request.json().catch(() => null))));
/** DELETE — offboards (never removes data). Idempotent. */
export const DELETE = async (request: NextRequest, c: Ctx) => withScim(request, async (p) => { await scimDeleteUser(p, await id(c)); return new Response(null, { status: 204 }); });
