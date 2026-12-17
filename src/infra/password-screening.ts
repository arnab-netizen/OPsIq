/**
 * Compromised / context-specific password screening for every credential-setting path (reset, invitation redemption).
 * Complements the length policy in src/lib/validation.ts (NIST SP 800-63B-4: >=15 characters when the password is the
 * only authenticator; blocklist screening required).
 *
 * Two layers, both privacy-preserving:
 *  1. Offline, always on: obvious/contextual values (service name, the account's own email local-part, a single repeated
 *     character, short repeating patterns, keyboard/number runs, a small common-phrase list). No network, nothing sent.
 *  2. Breached-password corpus via the Have I Been Pwned "Pwned Passwords" range API (k-anonymity): only the first 5
 *     hex characters of the SHA-1 are sent (with response padding); the password and the full hash never leave this
 *     process. Fails OPEN with a truthful "unchecked" result (nothing about the password or its hash is ever logged) on outage/timeout (a login-critical path must not depend on a
 *     third party); disable with PASSWORD_BREACH_CHECK=off. Free, unauthenticated range API (exempt from mandatory attribution; the service is acknowledged here: Pwned Passwords by Troy Hunt, haveibeenpwned.com). Production use needs normal release approval.
 */
import { createHash } from "node:crypto";

const COMMON = ["password", "passw0rd", "letmein", "welcome", "qwerty", "iloveyou", "admin", "changeme", "trustno1", "monkey", "dragon", "football", "baseball", "abc123", "123456", "000000", "111111"];
const RUNS = ["0123456789", "9876543210", "abcdefghijklmnopqrstuvwxyz", "qwertyuiopasdfghjklzxcvbnm", "1q2w3e4r5t6y"];

export interface ScreeningContext { email?: string | null }
export type ScreeningResult = { ok: true; breachCheck: "clean" | "unchecked" | "disabled" } | { ok: false; reason: "common" | "contextual" | "breached" };

function offlineReject(password: string, ctx: ScreeningContext): "common" | "contextual" | null {
  const p = password.toLowerCase();
  const letters = p.replace(/[^a-z0-9]/g, "");
  if (/^(.)\1+$/.test(p)) return "common";
  for (let n = 1; n <= 4; n++) if (p.length >= 8 && p.length % n === 0 && p === p.slice(0, n).repeat(p.length / n)) return "common";
  if (RUNS.some((r) => letters.length > 0 && (r.includes(letters) || r.split("").reverse().join("").includes(letters)))) return "common";
  // Dominated by one common word (e.g. "passwordpassword1!") — the word accounts for most of the value.
  for (const w of COMMON) if (w.length >= 5 && letters.replace(new RegExp(w, "g"), "").replace(/[0-9]/g, "").length <= 2) return "common";
  const local = (ctx.email ?? "").split("@")[0]?.toLowerCase().replace(/[^a-z0-9]/g, "") ?? "";
  if (p.includes("opsiq") && letters.replace(/opsiq/g, "").replace(/[0-9]/g, "").length <= 3) return "contextual";
  if (local.length >= 4 && letters.replace(local, "").replace(/[0-9]/g, "").length <= 2) return "contextual";
  return null;
}

async function pwnedCount(password: string, fetcher: typeof fetch): Promise<number | null> {
  const sha1 = createHash("sha1").update(password, "utf8").digest("hex").toUpperCase();
  const prefix = sha1.slice(0, 5), suffix = sha1.slice(5);
  const ctl = new AbortController();
  const t = setTimeout(() => ctl.abort(), 2000);
  try {
    const res = await fetcher(`https://api.pwnedpasswords.com/range/${prefix}`, { headers: { "Add-Padding": "true", "User-Agent": "opsiq-password-screening" }, signal: ctl.signal });
    if (!res.ok) return null;
    for (const line of (await res.text()).split("\n")) {
      const [h, c] = line.trim().split(":");
      if (h === suffix) return Number(c) || 0;
    }
    return 0;
  } catch { return null; } finally { clearTimeout(t); }
}

/** Screen a candidate password. `fetcher` is injectable for tests; padded zero-count rows are ignored. */
export async function screenPassword(password: string, ctx: ScreeningContext = {}, fetcher: typeof fetch = fetch): Promise<ScreeningResult> {
  const off = offlineReject(password, ctx);
  if (off) return { ok: false, reason: off };
  if (process.env.PASSWORD_BREACH_CHECK === "off") return { ok: true, breachCheck: "disabled" };
  const n = await pwnedCount(password, fetcher);
  if (n === null) return { ok: true, breachCheck: "unchecked" };
  return n > 0 ? { ok: false, reason: "breached" } : { ok: true, breachCheck: "clean" };
}

export const PASSWORD_SCREENING_TEXT = "That password is too easy to guess or has appeared in a known data breach. Please choose a different one.";
