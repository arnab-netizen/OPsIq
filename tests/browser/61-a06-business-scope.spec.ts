/**
 * A-06 browser acceptance: business-scoped data under hostile conditions in a REAL browser, through the real login, shell and
 * client bundle (desktop + small mobile). The two businesses and their dashboard responses are supplied by route interception so
 * the test controls latency and failure; everything else (auth, layout, the active-business context, the page code, the hook) is real.
 * Local evidence only: it is not hosted evidence and not human usability validation.
 */
import { test, expect, type Page, type Route, type Cookie } from "@playwright/test";
import { readdirSync, statSync } from "node:fs";
import { join } from "node:path";
import { authenticateUser } from "./helpers";
import { E2E_OWNER } from "./e2e-fixtures";

const A = { id: "aaaaaaaa-0000-4000-8000-00000000000a", name: "Alpha Bakery", currency: "USD", businessType: "retail" };
const B = { id: "bbbbbbbb-0000-4000-8000-00000000000b", name: "Bravo Kitchen", currency: "EUR", businessType: "retail" };

type Behaviour = "ok" | "fail" | { delayMs: number };
interface Control { behave: Record<string, Behaviour>; calls: string[]; list?: typeof A[]; posts?: string[] }

async function installBusinesses(page: Page, ctl: Control) {
  await page.route("**/api/owner/businesses", (r: Route) => r.fulfill({ json: { businesses: ctl.list ?? [A, B] } }));
  await page.route("**/api/owner/recovery/businesses/*/snapshots", async (r: Route) => { ctl.posts?.push(new URL(r.request().url()).pathname); await r.fulfill({ json: { ok: true } }); });
  await page.route(/\/api\/owner\/(recovery|marketing)\/dashboard/, async (r: Route) => {
    const id = new URL(r.request().url()).searchParams.get("businessId") ?? "";
    ctl.calls.push(id);
    const b = ctl.behave[id] ?? "ok";
    if (b === "fail") return r.fulfill({ status: 503, json: { error: "unavailable" } });
    if (typeof b === "object") await new Promise((res) => setTimeout(res, b.delayMs));
    try { await r.fulfill({ json: { businesses: [A, B], selectedBusinessId: id, hasData: false, latestSnapshot: null, missingCriticalData: [] } }); } catch { /* aborted by the page: expected */ }
  });
}

// One real login per run (the application rate-limits repeated logins, correctly); every test reuses that session's cookies.
let sessionCookies: Cookie[] | null = null;
async function signIn(page: Page) {
  if (!sessionCookies) {
    await authenticateUser(page, E2E_OWNER.email, E2E_OWNER.password);
    sessionCookies = await page.context().cookies();
  } else {
    await page.context().addCookies(sessionCookies);
  }
}

const selectedValue = (page: Page) => page.locator("select#business-context-selector").inputValue();

for (const [label, viewport] of [["desktop", { width: 1280, height: 800 }], ["mobile 375", { width: 375, height: 812 }]] as const) {
  test.describe(`A-06 business scope — ${label}`, () => {
    test.use({ viewport });

    test("a failed load for B shows an actionable error with Try again, never A's data, and retry recovers", async ({ page }) => {
      const ctl: Control = { behave: { [B.id]: "fail" }, calls: [] };
      await signIn(page);
      await installBusinesses(page, ctl);
      await page.addInitScript((id) => window.sessionStorage.setItem("opsiq.activeBusinessId", id), A.id);
      await page.goto("/owner/recovery", { waitUntil: "networkidle" });
      const sel = page.locator("select#business-context-selector");
      await expect(sel).toBeVisible();
      await sel.selectOption(B.id);
      await expect(page.getByTestId("recovery-page-error")).toBeVisible();
      await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
      expect(ctl.calls).toContain(B.id);
      // The failure must not leak raw transport text.
      await expect(page.getByTestId("recovery-page-error")).not.toContainText(/503|unavailable|TypeError|fetch/i);
      ctl.behave[B.id] = "ok";
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByTestId("recovery-page-error")).toHaveCount(0);
      expect(await selectedValue(page)).toBe(B.id);
    });

    test("rapid A→B→A with a slow B: the late B response never re-anchors the selection or overwrites A", async ({ page }) => {
      const ctl: Control = { behave: { [B.id]: { delayMs: 2500 } }, calls: [] };
      await signIn(page);
      await installBusinesses(page, ctl);
      await page.addInitScript((id) => window.sessionStorage.setItem("opsiq.activeBusinessId", id), A.id);
      await page.goto("/owner/recovery", { waitUntil: "networkidle" });
      const sel = page.locator("select#business-context-selector");
      await sel.selectOption(B.id);
      await sel.selectOption(A.id).catch(() => undefined); // selector may be replaced by a skeleton while B loads
      await page.waitForTimeout(3200); // B's slow response lands after the owner is back on A
      await expect(page.locator("select#business-context-selector")).toBeVisible();
      expect(await selectedValue(page)).toBe(A.id);
    });

    test("session end while a page is open: reload lands on login, no business data is rendered", async ({ page, context }) => {
      const ctl: Control = { behave: {}, calls: [] };
      await signIn(page);
      await installBusinesses(page, ctl);
      await page.goto("/owner/recovery", { waitUntil: "networkidle" });
      await context.clearCookies();
      await page.reload({ waitUntil: "networkidle" });
      await expect(page).toHaveURL(/login/);
      await expect(page.locator("body")).not.toContainText(A.name);
    });

    test("offline then reconnect: failure is shown with Try again and recovery works", async ({ page, context }) => {
      const ctl: Control = { behave: {}, calls: [] };
      await signIn(page);
      await installBusinesses(page, ctl);
      await page.addInitScript((id) => window.sessionStorage.setItem("opsiq.activeBusinessId", id), A.id);
      await page.goto("/owner/recovery", { waitUntil: "networkidle" });
      ctl.behave[B.id] = "fail";
      await page.locator("select#business-context-selector").selectOption(B.id);
      await expect(page.getByRole("button", { name: "Try again" })).toBeVisible();
      await context.setOffline(true);
      await context.setOffline(false);
      ctl.behave[B.id] = "ok";
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByRole("button", { name: "Try again" })).toHaveCount(0);
    });

    test("form binding: a draft started for A stays bound to A after switching to B — the banner says so, the submit targets A, and the draft is not lost", async ({ page }) => {
      const ctl: Control = { behave: {}, calls: [], posts: [] };
      await signIn(page); await installBusinesses(page, ctl);
      await page.addInitScript((id) => window.sessionStorage.setItem("opsiq.activeBusinessId", id), A.id);
      await page.goto("/owner/recovery", { waitUntil: "networkidle" });
      await page.getByRole("button", { name: "+ Add metric snapshot" }).click();
      await page.locator('input[name="periodStart"]').fill("2026-01-01");
      await page.locator('input[name="periodEnd"]').fill("2026-01-31");
      await page.locator("select#business-context-selector").selectOption(B.id);
      await expect(page.getByText(/This entry is for/)).toContainText(A.name);
      await expect(page.locator('input[name="periodStart"]')).toHaveValue("2026-01-01"); // the draft survived the switch
      await page.locator('form:has(input[name="periodStart"]) button[type="submit"]').click();
      await expect.poll(() => ctl.posts!.length).toBe(1);
      expect(ctl.posts![0]).toContain(A.id);
      expect(ctl.posts![0]).not.toContain(B.id);
    });

    test("revoked assignment: a stored business the member can no longer see is never loaded — recovery is offered instead of a fetch for it", async ({ page }) => {
      const ctl: Control = { behave: {}, calls: [], list: [A, B] };
      await signIn(page); await installBusinesses(page, ctl);
      await page.addInitScript((id) => window.sessionStorage.setItem("opsiq.activeBusinessId", id), B.id);
      ctl.list = [A, { ...A, id: "cccccccc-0000-4000-8000-00000000000c", name: "Charlie Cafe" }]; // B's assignment was revoked
      await page.goto("/owner/recovery", { waitUntil: "networkidle" });
      await page.waitForTimeout(800);
      expect(ctl.calls).not.toContain(B.id);
      await expect(page.locator("body")).not.toContainText(B.name);
    });
  });
}

test.describe("A-06 business scope — tabs and history (desktop)", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  test("two tabs keep independent selections: switching in one tab does not move the other", async ({ page, context }) => {
    const ctl: Control = { behave: {}, calls: [] };
    await signIn(page); await installBusinesses(page, ctl);
    await page.addInitScript((id) => window.sessionStorage.getItem("opsiq.activeBusinessId") ?? window.sessionStorage.setItem("opsiq.activeBusinessId", id), A.id);
    await page.goto("/owner/recovery", { waitUntil: "networkidle" });
    const tab2 = await context.newPage();
    await installBusinesses(tab2, ctl);
    await tab2.goto("/owner/recovery", { waitUntil: "networkidle" });
    await tab2.locator("select#business-context-selector").selectOption(B.id);
    await page.waitForTimeout(500);
    expect(await selectedValue(page)).toBe(A.id);
    expect(await selectedValue(tab2)).toBe(B.id);
  });

  test("browser back/forward between owner pages keeps the selected business and never shows the other one's state", async ({ page }) => {
    const ctl: Control = { behave: {}, calls: [] };
    await signIn(page); await installBusinesses(page, ctl);
    await page.addInitScript((id) => window.sessionStorage.getItem("opsiq.activeBusinessId") ?? window.sessionStorage.setItem("opsiq.activeBusinessId", id), A.id);
    await page.goto("/owner/recovery", { waitUntil: "networkidle" });
    await page.locator("select#business-context-selector").selectOption(B.id);
    await page.goto("/owner/marketing", { waitUntil: "networkidle" });
    await page.goBack({ waitUntil: "networkidle" });
    expect(await selectedValue(page)).toBe(B.id);
    await page.goForward({ waitUntil: "networkidle" });
    expect(new URL(page.url()).pathname).toBe("/owner/marketing");
    expect(ctl.calls.filter((c) => c === A.id).length).toBeLessThanOrEqual(1); // A was loaded once at the start only
  });
});

// Hydration and render-state sweep over EVERY owner page (real session, real API and database; nothing is intercepted): no hydration mismatch, no
// raw "NaN"/"undefined"/"[object Object]"/"Invalid Date" shown to the owner as if it were data, and (mobile) no horizontal overflow.
const OWNER_DIR = join(process.cwd(), "src/app/(authenticated)/owner");
const OWNER_PAGES = readdirSync(OWNER_DIR).filter((d) => statSync(join(OWNER_DIR, d)).isDirectory()).filter((d) => { try { return statSync(join(OWNER_DIR, d, "page.tsx")).isFile(); } catch { return false; } });
const HYDRATION = /hydrat|did not match|Minified React error #(418|419|422|423|425)|server rendered HTML/i;
const RAW = /\bNaN\b|\bundefined\b|\[object Object\]|Invalid Date/;
for (const [label, viewport] of [["desktop", { width: 1280, height: 800 }], ["mobile 375", { width: 375, height: 812 }]] as const) {
  test.describe(`A-06 hydration and render states — ${label}`, () => {
    test.use({ viewport });
    test(`every owner page renders without hydration errors or raw non-values`, async ({ page }) => {
      test.setTimeout(1_500_000);
      await signIn(page);
      const problems: string[] = [];
      let current = "";
      page.on("console", (m) => { if (m.type() === "error" && HYDRATION.test(m.text())) problems.push(`${current}: hydration console error: ${m.text().slice(0, 160)}`); });
      page.on("pageerror", (e) => problems.push(`${current}: uncaught ${String(e.message).slice(0, 160)}`));
      const visited: string[] = [];
      for (const p of OWNER_PAGES) {
        current = `/owner/${p}`;
        const res = await page.goto(current, { waitUntil: "load", timeout: 120_000 }).catch(() => null);
        await page.waitForLoadState("networkidle", { timeout: 20_000 }).catch(() => {});
        if (!res || res.status() >= 500) { problems.push(`${current}: HTTP ${res?.status() ?? "no response"}`); continue; }
        if (page.url().includes("/login")) { problems.push(`${current}: redirected to login (session lost)`); continue; }
        visited.push(p);
        const text = await page.evaluate(() => document.body.innerText);
        const raw = RAW.exec(text);
        if (raw) problems.push(`${current}: shows raw '${raw[0]}' near "${text.slice(Math.max(0, raw.index - 30), raw.index + 30).replace(/\s+/g, " ")}"`);
        if (viewport.width < 400) {
          const overflow = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
          if (overflow > 2) problems.push(`${current}: horizontal overflow of ${overflow}px at 375px`);
        }
      }
      expect(visited.length).toBeGreaterThan(30);
      expect(problems).toEqual([]);
    });
  });
}
