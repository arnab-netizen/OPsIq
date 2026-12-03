/**
 * FirstTry Evidence free resources: the public publication set under public/firsttry-evidence must contain only intended files,
 * the standalone tools must be network-isolated, and every internal link, rewrite and sitemap entry must resolve.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import { DOWNLOADS, GUIDES, TOOLS } from "@/services/public-site/evidence-content";
import { buildSitemap } from "@/services/public-site/sitemap";

const ROOT = path.resolve(__dirname, "../../..");
const PUB = path.join(ROOT, "public/firsttry-evidence");
const walk = (d: string): string[] => fs.readdirSync(d, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? walk(path.join(d, e.name)) : [path.join(d, e.name)]));
const files = walk(PUB).map((f) => path.relative(PUB, f));

describe("publication set", () => {
  it("contains only the intended public files", () => {
    for (const f of files) expect(f, f).not.toMatch(/bomb|malformed|tampered|before-remediation|fixtures\/|\.cjs$|\.test\.|\.md$|cost|acquisition|research/i);
    const top = new Set(files.map((f) => f.split("/")[0]));
    expect([...top].sort()).toEqual(["demo", "downloads", "guides", "screenshots", "tools"]);
  });
  it("every listed tool, guide and download exists", () => {
    for (const g of GUIDES) expect(fs.existsSync(path.join(PUB, "guides", `${g.slug}.html`)), g.slug).toBe(true);
    expect(fs.existsSync(path.join(PUB, "tools/offline-verifier/index.html"))).toBe(true);
    expect(fs.existsSync(path.join(PUB, "tools/permission-explainer/index.html"))).toBe(true);
    for (const d of DOWNLOADS) expect(fs.existsSync(path.join(ROOT, "public", d.href)), d.href).toBe(true);
    expect(TOOLS.length).toBe(2);
  });
  it("the browser tools are network-isolated (CSP blocks connections; no network APIs or external resources)", () => {
    for (const t of ["tools/offline-verifier/index.html", "tools/permission-explainer/index.html"]) {
      const html = fs.readFileSync(path.join(PUB, t), "utf8");
      expect(html, t).toContain("connect-src 'none'");
      expect(html, t).toContain("default-src 'none'");
      expect(html, t).not.toMatch(/fetch\(|XMLHttpRequest|WebSocket|sendBeacon|EventSource|importScripts|serviceWorker/);
      expect(html.replace(/<link rel="canonical"[^>]*>/, ""), t).not.toMatch(/<(script|link|img|iframe|source)[^>]+(src|href)=["']https?:/);
      expect(html, t).toMatch(/<link rel="canonical" href="https:\/\/opsiq\.solutions\/firsttry-evidence\/tools\//);
    }
  });
  it("the demo is labelled synthetic and kept out of search", () => {
    const html = fs.readFileSync(path.join(PUB, "demo/index.html"), "utf8");
    expect(html).toContain("SYNTHETIC DEMO");
    expect(html).toContain('name="robots" content="noindex,nofollow"');
  });
  it("guides have a canonical URL, the independent-product footer, a disclosure and a limits section", () => {
    for (const g of GUIDES) {
      const html = fs.readFileSync(path.join(PUB, "guides", `${g.slug}.html`), "utf8");
      expect(html, g.slug).toContain(`<link rel="canonical" href="https://opsiq.solutions/firsttry-evidence/guides/${g.slug}">`);
      expect(html, g.slug).toContain("Disclosure");
      expect(html, g.slug).toContain("Limits");
      expect(html, g.slug).not.toMatch(/<script/i);
    }
  });
  it("the sample pack is the only archive and the workbook the only spreadsheet", () => {
    expect(files.filter((f) => f.endsWith(".zip"))).toEqual(["downloads/synthetic-sample-evidence-pack.zip"]);
    expect(files.filter((f) => f.endsWith(".xlsx"))).toEqual(["downloads/Jira-Access-Review-Workbook.xlsx"]);
  });
  it("sitemap lists the resources page, tools and guides but not the demo or downloads", () => {
    const urls = buildSitemap([]).map((e) => e.url);
    expect(urls).toContain("https://opsiq.solutions/firsttry-evidence/resources");
    for (const g of GUIDES) expect(urls).toContain(`https://opsiq.solutions${g.href}`);
    expect(urls.some((u) => /demo|downloads|screenshots/.test(u))).toBe(false);
  });
  it("next.config rewrites give every static page a clean URL", () => {
    const cfg = fs.readFileSync(path.join(ROOT, "next.config.ts"), "utf8");
    for (const s of ["/firsttry-evidence/tools/offline-verifier", "/firsttry-evidence/tools/permission-explainer", "/firsttry-evidence/demo", "/firsttry-evidence/guides/:slug"]) expect(cfg).toContain(`source: "${s}"`);
  });
});
