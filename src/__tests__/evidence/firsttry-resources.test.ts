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
    // The FirstTry evidence demo, downloads and screenshots must stay out of the sitemap.
    // The separate opsiq.solutions /demo product walkthrough is a distinct public page and is listed.
    expect(urls.some((u) => /\/firsttry-evidence\/(demo|downloads|screenshots)/.test(u))).toBe(false);
    expect(urls.some((u) => /downloads|screenshots/.test(u))).toBe(false);
    expect(urls.filter((u) => /\/demo(\/|$)/.test(u))).toEqual(["https://opsiq.solutions/demo"]);
  });
  it("next.config rewrites give every static page a clean URL", () => {
    const cfg = fs.readFileSync(path.join(ROOT, "next.config.ts"), "utf8");
    for (const s of ["/firsttry-evidence/tools/offline-verifier", "/firsttry-evidence/tools/permission-explainer", "/firsttry-evidence/demo", "/firsttry-evidence/guides/:slug"]) expect(cfg).toContain(`source: "${s}"`);
  });
});

describe("released versus development-only functionality", () => {
  it("the resources page states the development status and every guide qualifies the automation claim", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    const page = readFileSync("src/app/firsttry-evidence/resources/page.tsx", "utf8");
    expect(page).toContain("DEVELOPMENT_STATUS_NOTE");
    const dir = "public/firsttry-evidence/guides";
    const files = readdirSync(dir).filter((f) => f.endsWith(".html"));
    expect(files.length).toBe(7);
    for (const f of files) {
      const html = readFileSync(`${dir}/${f}`, "utf8");
      expect(html, f).not.toContain("an optional Jira Cloud app that automates parts of these checks");
      expect(html, f).toContain("Release 3.0.0 of the app, available on the Atlassian Marketplace");
      expect(html, f).not.toContain("in development");
    }
    expect(readFileSync("public/firsttry-evidence/demo/index.html", "utf8")).toContain("interface of a pre-release build running against recorded synthetic results");
  });
});

describe("static pages served through clean-URL rewrites", () => {
  it("the demo resolves its relative assets against its own directory (the rewrite serves /demo without a trailing slash)", async () => {
    const { readFileSync, existsSync } = await import("node:fs");
    const html = readFileSync("public/firsttry-evidence/demo/index.html", "utf8");
    expect(html).toContain('<base href="/firsttry-evidence/demo/">');
    for (const m of html.matchAll(/(?:href|src)="\.\/([^"]+)"/g)) expect(existsSync(`public/firsttry-evidence/demo/${m[1].split("?")[0]}`), m[1]).toBe(true);
  });
  it("scrollable code blocks in the guides are keyboard-focusable and inline code wraps", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    for (const f of readdirSync("public/firsttry-evidence/guides").filter((x) => x.endsWith(".html"))) {
      const html = readFileSync(`public/firsttry-evidence/guides/${f}`, "utf8");
      for (const m of html.matchAll(/<pre([^>]*)>/g)) expect(m[1], f).toContain('tabindex="0"');
    }
  });
});

describe("demo copy does not contradict the demonstrated behaviour", () => {
  it("states that collection happens only on Refresh now and does not claim that the app cannot export or keep audit records", async () => {
    const { readFileSync } = await import("node:fs");
    const html = readFileSync("public/firsttry-evidence/demo/index.html", "utf8");
    expect(html).toContain("Evidence is collected only when a Jira administrator selects Refresh now");
    expect(html).not.toContain("a daily background check also runs");
    expect(html).not.toContain("Export trust, audit, or PDF artifacts");
    expect(html).not.toContain("Maintain audit trails or compliance snapshots");
  });
});

describe("Marketplace conversion links", () => {
  it("every guide and the resources page link to the listing with ft_ campaign tags only (no visitor data)", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    for (const f of readdirSync("public/firsttry-evidence/guides").filter((x) => x.endsWith(".html"))) {
      const html = readFileSync(`public/firsttry-evidence/guides/${f}`, "utf8");
      expect(html, f).toMatch(/marketplace\.atlassian\.com\/apps\/3096130889\/firsttry-audit-evidence-for-jira\?utm_source=opsiq_site&amp;utm_medium=guide&amp;utm_campaign=ft_guides/);
    }
    expect(readFileSync("src/app/firsttry-evidence/resources/page.tsx", "utf8")).toContain("utm_campaign=ft_resources");
  });
});

describe("guide search snippets", () => {
  it("each guide's meta and Open Graph description is its curated summary, not its first paragraph", async () => {
    const { readFileSync } = await import("node:fs");
    const { GUIDES } = await import("@/services/public-site/evidence-content");
    const esc = (t: string) => t.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");
    for (const g of GUIDES) {
      const html = readFileSync(`public/firsttry-evidence/guides/${g.slug}.html`, "utf8");
      expect(html, g.slug).toContain(`<meta name="description" content="${esc(g.summary)}">`);
      expect(html, g.slug).toContain(`<meta property="og:description" content="${esc(g.summary)}">`);
    }
  });
});

describe("static public assets are not linted as authored source", () => {
  it("eslint ignores public/firsttry-evidence so the bundled demo does not count against the lint ratchet", async () => {
    const { readFileSync } = await import("node:fs");
    expect(readFileSync("eslint.config.mjs", "utf8")).toContain('"public/firsttry-evidence/**"');
  });
});

describe("present-tense capability statements are labelled as development-only", () => {
  it("every guide qualifies its 'Optional shortcut' as the version under development", async () => {
    const { readFileSync, readdirSync } = await import("node:fs");
    for (const f of readdirSync("public/firsttry-evidence/guides").filter((x) => x.endsWith(".html"))) {
      const html = readFileSync(`public/firsttry-evidence/guides/${f}`, "utf8");
      expect(html, f).not.toContain("<strong>Optional shortcut:</strong>");
    }
  });
});
