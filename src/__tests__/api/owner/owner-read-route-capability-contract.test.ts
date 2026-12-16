/**
 * Preservation-contract regression: the owner list (GET) handlers added to equipment, processes, SOP documents,
 * staff training and standing instructions are read-only and must declare exactly OWNER_VIEW + workspace scope, while
 * every mutation on those routes keeps OWNER_MANAGE. A silent change of either declaration fails this test.
 */
import { describe, it, expect, vi } from "vitest";

type Decl = { requireCapabilities: string[]; requireWorkspace: boolean; handler: unknown };
const declarations = vi.hoisted(() => [] as Decl[]);

vi.mock("@/lib/canonical-route-enforcement", () => ({
  withCanonicalEnforcement: (handler: unknown, options: Record<string, unknown>) => {
    const decl = {
      requireCapabilities: (options?.requireCapabilities as string[] | undefined) ?? [],
      requireWorkspace: Boolean(options?.requireWorkspace),
      handler,
    };
    declarations.push(decl);
    return Object.assign(async () => undefined, { decl });
  },
}));

const ROUTES = [
  "equipment",
  "processes",
  "sop-documents",
  "staff-training",
  "standing-instructions",
] as const;

type RouteModule = Record<string, { decl?: Decl } | undefined>;

describe("owner list routes: method-specific capability declarations", () => {
  for (const name of ROUTES) {
    it(`${name}: GET requires only OWNER_VIEW in a workspace; mutations require OWNER_MANAGE`, async () => {
      const mod = (await import(`@/app/api/owner/${name}/route`)) as unknown as RouteModule;
      const get = mod.GET?.decl;
      expect(get, `${name} must export GET`).toBeDefined();
      expect(get!.requireCapabilities).toEqual(["owner:view"]);
      expect(get!.requireWorkspace).toBe(true);
      for (const method of ["POST", "PATCH", "PUT", "DELETE"]) {
        const d = mod[method]?.decl;
        if (!d) continue;
        expect(d.requireCapabilities, `${name} ${method}`).toEqual(["owner:manage"]);
        expect(d.requireWorkspace).toBe(true);
      }
    });
  }
});
