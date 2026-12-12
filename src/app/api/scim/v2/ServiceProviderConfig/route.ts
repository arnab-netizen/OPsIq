import type { NextRequest } from "next/server";
import { scimOk, withScim } from "@/lib/scim-http";

export const dynamic = "force-dynamic";
export const runtime = "nodejs";

/** GET — static capability document (RFC 7644 section 4) so identity providers know what is and is not supported. */
export const GET = (request: NextRequest) => withScim(request, async () => scimOk({
  schemas: ["urn:ietf:params:scim:schemas:core:2.0:ServiceProviderConfig"],
  patch: { supported: true },
  bulk: { supported: false, maxOperations: 0, maxPayloadSize: 0 },
  filter: { supported: true, maxResults: 200 },
  changePassword: { supported: false },
  sort: { supported: false },
  etag: { supported: false },
  authenticationSchemes: [{ type: "oauthbearertoken", name: "Bearer token", description: "Per-workspace SCIM token issued by an owner or admin" }],
}));
