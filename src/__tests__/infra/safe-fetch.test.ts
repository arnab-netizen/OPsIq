import { describe, it, expect } from "vitest";
import { isPublicAddress, safeFetch, UnsafeOutboundError } from "@/infra/safe-fetch";

describe("safe outbound fetch (SSRF guard)", () => {
  it("classifies addresses", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "172.16.0.1", "172.31.255.255", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "224.0.0.1", "::1", "fe80::1", "fd00::1", "::ffff:10.0.0.1", "::ffff:127.0.0.1"]) expect(isPublicAddress(ip), ip).toBe(false);
    for (const ip of ["8.8.8.8", "1.1.1.1", "172.32.0.1", "2606:4700:4700::1111"]) expect(isPublicAddress(ip), ip).toBe(true);
  });
  it("refuses http to non-loopback, credentials in the URL and literal private addresses before any request", async () => {
    await expect(safeFetch("http://example.com/x")).rejects.toBeInstanceOf(UnsafeOutboundError);
    await expect(safeFetch("https://user:pw@example.com/x")).rejects.toBeInstanceOf(UnsafeOutboundError);
    await expect(safeFetch("https://169.254.169.254/latest/meta-data")).rejects.toBeInstanceOf(UnsafeOutboundError);
    await expect(safeFetch("https://10.0.0.5/jwks")).rejects.toBeInstanceOf(UnsafeOutboundError);
    await expect(safeFetch("https://[::1]/jwks")).rejects.toBeInstanceOf(UnsafeOutboundError);
  });
});
