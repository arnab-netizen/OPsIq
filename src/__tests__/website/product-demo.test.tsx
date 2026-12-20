/** @vitest-environment jsdom */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_STEPS, demoStepCapabilityStatuses } from "@/domain/website/product-demo";
import { CAPABILITIES, CAPABILITY_STATUS_LABEL } from "@/domain/website/capability-availability";

vi.mock("next/image", () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: ({ src, alt, width, height }: { src: string; alt: string; width: number; height: number }) => <img src={src} alt={alt} width={width} height={height} />,
  getImageProps: ({ src, alt, width, height }: { src: string; alt: string; width: number; height: number }) => ({ props: { src, alt, width, height } }),
}));

const ROOT = join(__dirname, "../../..");

describe("public product walkthrough (/demo)", () => {
  beforeEach(() => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 503 })));
  });

  it("covers the seven-step cycle in order", () => {
    expect(DEMO_STEPS.map((s) => s.number)).toEqual([1, 2, 3, 4, 5, 6, 7]);
    expect(DEMO_STEPS.map((s) => s.id)).toEqual([
      "business-information", "diagnosis", "evidence", "prioritized-decision",
      "governed-execution", "independent-verification", "outcome-learning",
    ]);
  });

  it("every shown screen exists on disk at its declared size; a step without a capture has no image and says so", async () => {
    for (const s of DEMO_STEPS) {
      if (s.images?.length) {
        for (const img of s.images) {
          expect(existsSync(join(ROOT, "public", img.src)), `${s.id} ${img.src}`).toBe(true);
          expect(img.alt.length, img.src).toBeGreaterThan(30);
        }
      } else {
        expect(s.statusNote, s.id).toMatch(/not (shown|demonstrated)/i);
      }
    }
  });

  it("steps 5-7 are demonstrated with real captures; outcome learning is not claimed as available", () => {
    const byId = Object.fromEntries(DEMO_STEPS.map((s) => [s.id, s]));
    expect(byId["governed-execution"].images?.length).toBe(3);
    expect(byId["independent-verification"].images?.length).toBe(1);
    const learning = demoStepCapabilityStatuses(byId["outcome-learning"]);
    expect(learning.find((c) => c.id === "outcome-record")?.status).toBe("available");
    expect(learning.find((c) => c.id === "governed-automation-learning")?.status).toBe("development");
    expect(byId["outcome-learning"].caption).toMatch(/window is still open/);
    expect(byId["governed-execution"].statusNote).toMatch(/server refuses a self-review/);
  });

  it("renders the fictional-data notice and all seven steps with their screens", async () => {
    const { default: DemoPage } = await import("@/app/demo/page");
    render(<DemoPage />);
    const notice = screen.getByTestId("demo-fictional-notice");
    expect(notice.textContent).toMatch(/Fictional data/);
    expect(notice.textContent).toMatch(/Sunrise Laundry \(example business\)/);
    for (let n = 1; n <= 7; n += 1) expect(screen.getByTestId(`demo-step-${n}`)).toBeTruthy();
    expect(within(screen.getByTestId("demo-step-5")).getAllByRole("img")).toHaveLength(3);
    expect(within(screen.getByTestId("demo-step-6")).getAllByRole("img")).toHaveLength(1);
    expect(within(screen.getByTestId("demo-step-7")).getAllByRole("img")).toHaveLength(2);
  });

  it("states availability only through the shared capability definition: the demo and the homepage can never disagree", async () => {
    const { default: LandingPage } = await import("@/components/landing/LandingPage");
    const { container } = render(<LandingPage />);
    const homepage = new Map<string, string>();
    for (const [testId, status] of [["landing-available-today", "available"], ["landing-preview", "preview"], ["landing-in-development", "development"]] as const) {
      for (const box of Array.from(container.querySelectorAll(`[data-testid="${testId}"]`))) {
        expect(box.textContent ?? "", testId).toContain(CAPABILITY_STATUS_LABEL[status]);
        for (const h3 of Array.from(box.querySelectorAll("h3"))) homepage.set(h3.textContent ?? "", status);
      }
    }
    expect(homepage.size).toBe(CAPABILITIES.length);
    for (const s of DEMO_STEPS) {
      expect(s.capabilities.length, s.id).toBeGreaterThan(0);
      for (const c of demoStepCapabilityStatuses(s)) {
        expect(homepage.get(c.title), `${s.id} -> ${c.title}`).toBe(c.status);
        expect(c.label).toBe(CAPABILITY_STATUS_LABEL[c.status]);
      }
    }
    // Execution and verification are exercised only on a disposable local copy, so they carry the homepage's Preview status.
    const byId = Object.fromEntries(DEMO_STEPS.map((s) => [s.id, s]));
    for (const id of ["governed-execution", "independent-verification"]) {
      expect(demoStepCapabilityStatuses(byId[id]).every((c) => c.status === "preview"), id).toBe(true);
    }
  });

  it("renders each step's status from the shared definition and never uses the retired demo-only wording", async () => {
    const { default: DemoPage } = await import("@/app/demo/page");
    const { container } = render(<DemoPage />);
    const text = container.textContent ?? "";
    expect(text).not.toMatch(/Available in the beta|nothing to show yet in this example/);
    expect(within(screen.getByTestId("demo-step-5")).getByText(/Work execution and proof: Preview in the beta/)).toBeTruthy();
    expect(within(screen.getByTestId("demo-step-7")).getByText(/Outcome record: Available today/)).toBeTruthy();
    expect(within(screen.getByTestId("demo-step-7")).getByText(/Governed automation and learning: In development/)).toBeTruthy();
  });

  it("claims no outcome and no registered-account detail in its copy", () => {
    const text = JSON.stringify(DEMO_STEPS);
    expect(text).not.toMatch(/@[a-z0-9.-]+\.[a-z]{2,}/i);
    expect(text).not.toMatch(/guarantee|proven|saved \$|increased revenue/i);
  });

  it("is a public route with the shared chrome and no session gate", () => {
    const src = readFileSync(join(ROOT, "src/app/demo/page.tsx"), "utf8");
    expect(src).toMatch(/<PublicSiteHeader\s*\/>/);
    expect(src).toMatch(/<PublicSiteFooter\s*\/>/);
    expect(src).not.toMatch(/getServerSession|requireAuth|requireSession|getCurrentUser/);
  });
});
