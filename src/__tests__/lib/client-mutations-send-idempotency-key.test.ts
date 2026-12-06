import { describe, it, expect } from "vitest";
import { readdirSync, readFileSync, statSync } from "fs";
import { join } from "path";

const walk = (d: string, out: string[] = []): string[] => {
  for (const n of readdirSync(d)) {
    const p = join(d, n);
    if (statSync(p).isDirectory()) walk(p, out);
    else if (p.endsWith(".tsx")) out.push(p);
  }
  return out;
};
const top = (route: string) => {
  const seg = route.split("/");
  return seg[0] + (["admin", "diagnosis", "billing", "owner"].includes(seg[0]) && seg[1] ? "/" + seg[1] : "");
};

describe("client mutations to idempotency-enforced routes", () => {
  const api = join(process.cwd(), "src/app/api");
  const required = new Set<string>();
  const scan = (d: string) => {
    for (const n of readdirSync(d)) {
      const p = join(d, n);
      if (statSync(p).isDirectory()) scan(p);
      else if (n === "route.ts" && readFileSync(p, "utf8").includes("idempotency-key header required"))
        required.add(top(p.slice(api.length + 1).replace("/route.ts", "")));
    }
  };
  scan(api);

  it("every mutating fetch to such a route sends an idempotency-key header", () => {
    const missing: string[] = [];
    for (const f of walk(join(process.cwd(), "src"))) {
      if (f.includes("__tests__")) continue;
      const s = readFileSync(f, "utf8");
      for (const m of s.matchAll(/fetch\(\s*([`"'])(\/api\/[^`"'?$]*)/g)) {
        if (!required.has(top(m[2].slice(5)))) continue;
        const win = s.slice(m.index!, m.index! + 500);
        if (/method:\s*["'](POST|PUT|PATCH|DELETE)["']/.test(win) && !/idempotency-key/i.test(win)) missing.push(`${f.replace(process.cwd() + "/", "")} ${m[2]}`);
      }
    }
    expect(missing).toEqual([]);
  });
});
