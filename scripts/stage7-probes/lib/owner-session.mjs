/**
 * Shared owner sign-in for the Stage 7 LANE_C probes, aware of the second factor.
 *
 * Contract (src/app/api/auth/login/route.ts, src/app/api/auth/mfa/verify/route.ts):
 *   POST /api/auth/login  -> 200 {user} + opsiq_session cookie            (no second factor on the account)
 *                         -> 200 {mfaRequired:true, challenge, methods}   (NO cookie; the factor must be redeemed)
 *   POST /api/auth/mfa/verify {challenge, code} -> 200 {success:true} + opsiq_session cookie (mfaVerified)
 *
 * This helper never bypasses, disables or weakens the second factor. When the account requires it:
 *   - with PROBE_OWNER_TOTP_SECRET (base32 authenticator secret of the designated owner) it computes the current
 *     RFC 6238 code (HMAC-SHA1, 6 digits, 30 s) and redeems the challenge exactly as a browser would;
 *   - without it the outcome is MFA_SECRET_MISSING and NO session is returned (fail closed, never a pass).
 * Neither the secret, the code, the challenge nor the cookie value is returned in `observations` or logged.
 */
import { createHmac } from "node:crypto";

const B32 = "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567";

export function base32Decode(input) {
  const clean = String(input ?? "").toUpperCase().replace(/[\s=-]/g, "");
  if (!clean || /[^A-Z2-7]/.test(clean)) throw new Error("invalid base32 secret");
  let bits = 0, value = 0;
  const out = [];
  for (const ch of clean) {
    value = (value << 5) | B32.indexOf(ch);
    bits += 5;
    if (bits >= 8) { out.push((value >>> (bits - 8)) & 0xff); bits -= 8; }
  }
  return Buffer.from(out);
}

/** RFC 6238 / RFC 4226 TOTP, SHA-1, 6 digits, 30 s period. */
export function totpCode(secretBase32, nowMs = Date.now(), { period = 30, digits = 6 } = {}) {
  const counter = Math.floor(nowMs / 1000 / period);
  const msg = Buffer.alloc(8);
  msg.writeBigUInt64BE(BigInt(counter));
  const h = createHmac("sha1", base32Decode(secretBase32)).update(msg).digest();
  const off = h[h.length - 1] & 0x0f;
  const bin = ((h[off] & 0x7f) << 24) | (h[off + 1] << 16) | (h[off + 2] << 8) | h[off + 3];
  return String(bin % 10 ** digits).padStart(digits, "0");
}

export function setCookiesOf(headers) {
  if (typeof headers.getSetCookie === "function") return headers.getSetCookie();
  const raw = headers.get("set-cookie");
  return raw ? [raw] : [];
}

export function cookieToken(setCookies, name = "opsiq_session") {
  for (const header of setCookies) {
    const first = header.split(";")[0].trim();
    const i = first.indexOf("=");
    if (i > 0 && first.slice(0, i).trim() === name) return first.slice(i + 1).trim() || null;
  }
  return null;
}

/**
 * @returns {Promise<{outcome: string, status: number, setCookies: string[], token: string|null, user: object|null,
 *   mfa: {required: boolean, methods: object|null, redeemed: boolean}}>}
 * outcome: SESSION | LOGIN_FAILED | LOGIN_NETWORK_ERROR | MFA_SECRET_MISSING | MFA_SECRET_INVALID | MFA_REJECTED | MFA_NO_SESSION
 */
export async function signInOwner(baseUrl, email, password, { totpSecret = "", fetchImpl = fetch, nowMs = Date.now } = {}) {
  const result = { outcome: "LOGIN_FAILED", status: 0, setCookies: [], token: null, user: null, mfa: { required: false, methods: null, redeemed: false } };
  let res;
  try {
    res = await fetchImpl(`${baseUrl}/api/auth/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ email, password }),
    });
  } catch {
    return { ...result, outcome: "LOGIN_NETWORK_ERROR" };
  }
  result.status = res.status;
  if (res.status !== 200) return result;
  let body = null;
  try { body = await res.json(); } catch { return result; }

  if (body && body.mfaRequired === true) {
    result.mfa.required = true;
    result.mfa.methods = body.methods ?? null;
    if (typeof body.challenge !== "string" || !/^[0-9a-f]{64}$/.test(body.challenge)) return { ...result, outcome: "MFA_NO_SESSION" };
    if (cookieToken(setCookiesOf(res.headers))) return { ...result, outcome: "MFA_NO_SESSION" }; // a session before the factor is a defect, never a pass
    if (!totpSecret) return { ...result, outcome: "MFA_SECRET_MISSING" };
    let code;
    try { code = totpCode(totpSecret, nowMs()); } catch { return { ...result, outcome: "MFA_SECRET_INVALID" }; }
    let vres;
    try {
      vres = await fetchImpl(`${baseUrl}/api/auth/mfa/verify`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ challenge: body.challenge, code }),
      });
    } catch {
      return { ...result, outcome: "LOGIN_NETWORK_ERROR" };
    }
    result.status = vres.status;
    if (vres.status !== 200) return { ...result, outcome: "MFA_REJECTED" };
    const cookies = setCookiesOf(vres.headers);
    const token = cookieToken(cookies);
    if (!token) return { ...result, outcome: "MFA_NO_SESSION" };
    return { ...result, outcome: "SESSION", setCookies: cookies, token, mfa: { ...result.mfa, redeemed: true } };
  }

  const cookies = setCookiesOf(res.headers);
  const token = cookieToken(cookies);
  return { ...result, outcome: token ? "SESSION" : "LOGIN_FAILED", setCookies: cookies, token, user: body?.user ?? null };
}
