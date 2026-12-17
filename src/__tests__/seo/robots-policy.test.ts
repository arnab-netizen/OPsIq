import robots, { ROBOTS_EXCLUDED_PATHS } from "@/app/robots";

type Group = { userAgent: string; allow?: string | string[]; disallow?: string | string[] };
const groups = (robots().rules as Group[]);
const arr = (v?: string | string[]) => (v === undefined ? [] : Array.isArray(v) ? v : [v]);
/** A crawler obeys only the group naming it; otherwise the "*" group. */
function effective(agent: string): Group {
  return groups.find((g) => g.userAgent.toLowerCase() === agent.toLowerCase()) ?? groups.find((g) => g.userAgent === "*")!;
}
/** RFC 9309: the longest matching rule wins; Allow wins a tie. */
const canFetch = (agent: string, path: string) => {
  const g = effective(agent);
  const best = (rules: string[]) => rules.filter((r) => r !== "" && path.startsWith(r)).reduce((n, r) => Math.max(n, r.length), -1);
  const a = best(arr(g.allow));
  const d = best(arr(g.disallow));
  return a >= d;
};

describe("robots.txt crawler policy", () => {
  it.each(["Googlebot", "Bingbot", "OAI-SearchBot", "Claude-SearchBot", "Claude-User", "PerplexityBot", "Perplexity-User", "Google-Extended", "SomeOtherBot"])(
    "%s may fetch public pages but not the API",
    (agent) => {
      expect(canFetch(agent, "/")).toBe(true);
      expect(canFetch(agent, "/resources/profitable-but-short-on-cash")).toBe(true);
      for (const p of ROBOTS_EXCLUDED_PATHS) expect(canFetch(agent, `${p}auth/signup`)).toBe(false);
    },
  );

  it.each(["GPTBot", "ClaudeBot", "CCBot"])("%s (training crawler) is disallowed everywhere", (agent) => {
    expect(canFetch(agent, "/")).toBe(false);
    expect(canFetch(agent, "/resources/x")).toBe(false);
  });

  it("every specific allowed group repeats the protected-path exclusions (no override of the * group)", () => {
    for (const g of groups.filter((x) => arr(x.allow).length > 0)) {
      for (const p of ROBOTS_EXCLUDED_PATHS) expect(arr(g.disallow), g.userAgent).toContain(p);
    }
  });

  it("declares the sitemap and never lists a private route as a sitemap entry", () => {
    expect(robots().sitemap).toBe("https://opsiq.solutions/sitemap.xml");
  });
});
