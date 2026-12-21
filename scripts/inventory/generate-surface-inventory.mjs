#!/usr/bin/env node
// Machine-readable inventory of the application's actual surfaces, derived from the source tree (no hand-maintained list):
// page routes, API routes (methods, wrapper, auth marker), Prisma models, cron schedules, and the link graph between pages
// (dead internal links, pages no link reaches). Read-only. Usage: node scripts/inventory/generate-surface-inventory.mjs [out.json]
import fs from "node:fs";
import path from "node:path";

const root = process.cwd();
const walk = (dir, acc = []) => {
  for (const e of fs.existsSync(dir) ? fs.readdirSync(dir, { withFileTypes: true }) : []) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, acc); else acc.push(p);
  }
  return acc;
};
const rel = (p) => path.relative(root, p).split(path.sep).join("/");
const appDir = path.join(root, "src/app");
const routeOf = (file) => "/" + ("/" + rel(file).replace(/^src\/app\//, "")).replace(/\/(page\.tsx|route\.ts)$/, "").split("/").filter((s) => s && !/^\(.*\)$/.test(s) && !s.startsWith("@")).join("/");

const files = walk(appDir);
const pages = files.filter((f) => f.endsWith("/page.tsx")).map((f) => {
  const src = fs.readFileSync(f, "utf8");
  return { route: routeOf(f) === "/" ? "/" : routeOf(f).replace(/\/$/, ""), file: rel(f), lines: src.split("\n").length, redirectOnly: /^\s*redirect\(/m.test(src) && src.split("\n").length < 25, placeholderMarkers: (src.match(/\b(coming soon|not implemented|lorem ipsum|under construction)\b/gi) ?? []).length };
});
const apis = files.filter((f) => f.endsWith("/route.ts")).map((f) => {
  const src = fs.readFileSync(f, "utf8");
  const methods = [...src.matchAll(/export\s+(?:async\s+function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g)].map((m) => m[1]);
  return { route: routeOf(f), file: rel(f), methods: [...new Set(methods)], canonicalWrapper: /withCanonicalEnforcement/.test(src), publicMarker: /PUBLIC_ROUTE|isPublic|publicRoute/i.test(src) };
});

// link graph: internal hrefs written in source (static string literals only)
const srcFiles = walk(path.join(root, "src")).filter((f) => /\.(tsx|ts)$/.test(f) && !/__tests__|\.test\.|\/generated\//.test(f));
const hrefs = new Map();
for (const f of srcFiles) {
  const src = fs.readFileSync(f, "utf8");
  for (const m of src.matchAll(/(?:href|redirect|push|replace)\s*[=(]\s*\{?\s*["'`](\/[A-Za-z0-9_\-/\[\]]*)["'`]/g)) {
    const h = m[1].replace(/\/$/, "") || "/";
    if (!hrefs.has(h)) hrefs.set(h, new Set());
    hrefs.get(h).add(rel(f));
  }
}
const matchesPage = (h) => pages.some((p) => p.route === h || new RegExp("^" + p.route.replace(/\[\.\.\.[^\]]+\]/g, ".+").replace(/\[[^\]]+\]/g, "[^/]+") + "$").test(h));
const matchesApi = (h) => apis.some((a) => a.route === h || new RegExp("^" + a.route.replace(/\[\.\.\.[^\]]+\]/g, ".+").replace(/\[[^\]]+\]/g, "[^/]+") + "$").test(h));
const deadLinks = [...hrefs.entries()].filter(([h]) => !h.startsWith("/api/") && !matchesPage(h) && !/^\/(_next|favicon|images|static)/.test(h)).map(([h, by]) => ({ href: h, referencedBy: [...by].slice(0, 5) }));
const deadApiRefs = [...hrefs.entries()].filter(([h]) => h.startsWith("/api/") && !matchesApi(h)).map(([h, by]) => ({ href: h, referencedBy: [...by].slice(0, 5) }));
const linked = (route) => [...hrefs.keys()].some((h) => h === route || new RegExp("^" + route.replace(/\[\.\.\.[^\]]+\]/g, ".+").replace(/\[[^\]]+\]/g, "[^/]+") + "$").test(h));
const unlinkedPages = pages.filter((p) => p.route !== "/" && !linked(p.route)).map((p) => p.route);

const schema = fs.readFileSync(path.join(root, "prisma/schema.prisma"), "utf8");
const models = [...schema.matchAll(/^model\s+(\w+)\s*\{/gm)].map((m) => m[1]);
let crons = [];
try { crons = JSON.parse(fs.readFileSync(path.join(root, "vercel.json"), "utf8")).crons ?? []; } catch { /* none */ }
const workflows = fs.existsSync(path.join(root, ".github/workflows")) ? fs.readdirSync(path.join(root, ".github/workflows")).filter((f) => /\.ya?ml$/.test(f)) : [];

const out = {
  generatedFrom: "source tree (read-only)",
  counts: { pages: pages.length, apiRoutes: apis.length, apiRoutesWithoutCanonicalWrapper: apis.filter((a) => !a.canonicalWrapper).length, models: models.length, crons: crons.length, workflows: workflows.length, redirectOnlyPages: pages.filter((p) => p.redirectOnly).length, pagesWithPlaceholderMarkers: pages.filter((p) => p.placeholderMarkers > 0).length, deadInternalLinks: deadLinks.length, deadApiReferences: deadApiRefs.length, pagesNoStaticLinkReaches: unlinkedPages.length },
  pages, apiRoutes: apis, deadLinks, deadApiRefs, unlinkedPages, models, crons, workflows,
};
const dest = process.argv[2];
if (dest) fs.writeFileSync(dest, JSON.stringify(out, null, 2)); else process.stdout.write(JSON.stringify(out.counts, null, 2) + "\n");
