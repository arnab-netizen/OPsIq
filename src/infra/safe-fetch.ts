/**
 * Outbound HTTP for URLs that an administrator (not OpsIQ) controls — OIDC discovery, token and JWKS endpoints.
 * Controls: https only (http only for loopback outside production), the hostname is resolved first and every address must
 * be public (no loopback/private/link-local/CGNAT/multicast/metadata ranges), redirects are never followed, a hard timeout
 * and a response-size cap apply. Residual risk (documented): the address is resolved again by the HTTP client, so a DNS
 * rebinding race between the check and the connect is narrowed, not eliminated.
 */
import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

export class UnsafeOutboundError extends Error { constructor(why: string) { super(`Blocked outbound request: ${why}`); this.name = "UnsafeOutboundError"; } }
const MAX_BYTES = 256 * 1024;
const TIMEOUT_MS = 5000;

export function isPublicAddress(ip: string): boolean {
  const v4m = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/i);
  const a = v4m ? v4m[1] : ip;
  if (isIP(a) === 4) {
    const [o1, o2, o3] = a.split(".").map(Number);
    if (o1 === 0 || o1 === 10 || o1 === 127 || o1 >= 224) return false;
    if (o1 === 100 && o2 >= 64 && o2 <= 127) return false;
    if (o1 === 169 && o2 === 254) return false;
    if (o1 === 172 && o2 >= 16 && o2 <= 31) return false;
    if (o1 === 192 && (o2 === 168 || (o2 === 0 && o3 === 0))) return false;
    if (o1 === 198 && (o2 === 18 || o2 === 19)) return false;
    return true;
  }
  if (isIP(a) === 6) {
    const l = a.toLowerCase();
    if (l === "::" || l === "::1" || l.startsWith("fe8") || l.startsWith("fe9") || l.startsWith("fea") || l.startsWith("feb") || /^f[cd]/.test(l) || l.startsWith("ff")) return false;
    return true;
  }
  return false;
}

export async function safeFetch(input: string | URL, init: RequestInit = {}): Promise<Response> {
  const u = new URL(String(input));
  const loopback = u.hostname === "localhost" || u.hostname === "127.0.0.1" || u.hostname === "[::1]";
  if (u.username || u.password) throw new UnsafeOutboundError("credentials in URL");
  if (u.protocol === "http:" && loopback && process.env.NODE_ENV !== "production") {
    /* test/dev loopback IdP only */
  } else {
    if (u.protocol !== "https:") throw new UnsafeOutboundError("https required");
    const addrs = isIP(u.hostname.replace(/^\[|\]$/g, "")) ? [{ address: u.hostname.replace(/^\[|\]$/g, "") }] : await lookup(u.hostname, { all: true });
    if (addrs.length === 0 || !addrs.every((x) => isPublicAddress(x.address))) throw new UnsafeOutboundError("non-public address");
  }
  const res = await fetch(u, { ...init, redirect: "manual", signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (res.status >= 300 && res.status < 400) throw new UnsafeOutboundError("redirect refused");
  const reader = res.body?.getReader();
  const chunks: Uint8Array[] = []; let total = 0;
  if (reader) for (;;) { const { done, value } = await reader.read(); if (done) break; total += value.length; if (total > MAX_BYTES) { await reader.cancel(); throw new UnsafeOutboundError("response too large"); } chunks.push(value); }
  return new Response(Buffer.concat(chunks), { status: res.status, headers: { "content-type": res.headers.get("content-type") ?? "application/json" } });
}
