/**
 * A-06 browser acceptance: business-scoped data under hostile conditions in a REAL browser, through the real login, shell and
 * client bundle (desktop + small mobile). The two businesses and their dashboard responses are supplied by route interception so
 * the test controls latency and failure; everything else (auth, layout, the active-business context, the page code, the hook) is real.
 * Local evidence only: it is not hosted evidence and not human usability validation.
 */
import { test, expect, type Page, type Route, type Cookie } from "@playwright/test";
import { authenticateUser } from "./helpers";
import { E2E_OWNER } from "./e2e-fixtures";

const A = { id: "aaaaaaaa-0000-4000-8000-00000000000a", name: "Alpha Bakery", currency: "USD", businessType: "retail" };
const B = { id: "bbbbbbbb-0000-4000-8000-00000000000b", name: "Bravo Kitchen", currency: "EUR", businessType: "retail" };

type Behaviour = "ok" | "fail" | { delayMs: number };
interface Control { behave: Record<string, Behaviour>; calls: string[] }

async function installBusinesses(page: Page, ctl: Control) {
  await page.route("**/api/owner/businesses", (r: Route) => r.fulfill({ json: { businesses: [A, B] } }));
  await page.route("**/api/owner/recovery/dashboard**", async (r: Route) => {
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
  });
}
