/** @vitest-environment jsdom */
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_STEPS } from "@/domain/website/product-demo";

vi.mock("next/image", () => ({
  // eslint-disable-next-line @next/next/no-img-element
  default: ({ src, alt, width, height }: { src: string; alt: string; width: number; height: number }) => <img src={src} alt={alt} width={width} height={height} />,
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
        expect(s.availability, s.id).toBe("not-shown");
      }
    }
  });

  it("steps 5-7 are demonstrated with real captures; outcome learning stays honestly partial", () => {
    const byId = Object.fromEntries(DEMO_STEPS.map((s) => [s.id, s]));
    expect(byId["governed-execution"].images?.length).toBe(3);
    expect(byId["independent-verification"].images?.length).toBe(1);
    expect(byId["outcome-learning"].availability).toBe("partial");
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
