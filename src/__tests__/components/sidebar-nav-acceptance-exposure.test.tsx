/** Acceptance-only navigation exposure: the team/identity pages are linked ONLY when the build opts in; hiding links is not a security boundary (pages/APIs enforce their own authorization). */
import { describe, it, expect, afterEach, vi } from "vitest";
import { render, cleanup } from "@testing-library/react";

vi.mock("next/navigation", () => ({ usePathname: () => "/dashboard" }));
vi.mock("next/link", () => ({ default: ({ href, children, ...rest }: { href: string; children: React.ReactNode }) => <a href={href} {...rest}>{children}</a> }));
import { SidebarNav } from "@/ui/shell/sidebar-nav";

const PATHS = ["/owner/team", "/owner/locations", "/owner/team-authority", "/owner/sso", "/owner/scim", "/owner/equipment", "/owner/sop", "/owner/staff-training"];
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe("acceptance-only navigation", () => {
  it("is absent by default (production)", () => {
    const { container } = render(<SidebarNav canViewOwnerRecovery={true} />);
    for (const p of PATHS) expect(container.querySelector(`a[href="${p}"]`)).toBeNull();
  });
  it("appears for an owner when the acceptance flag is set, never for a non-owner", () => {
    vi.stubEnv("NEXT_PUBLIC_OPSIQ_ACCEPTANCE_NAV", "1");
    const owner = render(<SidebarNav canViewOwnerRecovery={true} />);
    for (const p of PATHS) expect(owner.container.querySelector(`a[href="${p}"]`)).not.toBeNull();
    cleanup();
    const other = render(<SidebarNav canViewOwnerRecovery={false} />);
    for (const p of PATHS) expect(other.container.querySelector(`a[href="${p}"]`)).toBeNull();
  });
});
