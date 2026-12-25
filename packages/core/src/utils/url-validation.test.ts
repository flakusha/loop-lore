import { describe, expect, it, } from "bun:test";
import {
  DNS_TIMEOUT_MS,
  isMetadataTarget,
  validateFetchUrl,
  validateProviderUrl,
  validateProviderUrls,
} from "./url-validation";
import { isLocalIPv4, isLocalIPv6, } from "./url-validation-ip";

describe("url-validation (real logic)", () => {
  it("allows 127.0.0.1 by default", () => {
    const r = validateProviderUrl("http://127.0.0.1:8080/path",);
    expect(r.ok,).toBe(true,);
    expect(r.local,).toBe(true,);
  });

  it("allows 10.x.x.x private range", () => {
    const r = validateProviderUrl("http://10.0.5.1/",);
    expect(r.ok,).toBe(true,);
    expect(r.local,).toBe(true,);
  });

  it("allows 192.168.x.x private range", () => {
    const r = validateProviderUrl("http://192.168.1.99/",);
    expect(r.ok,).toBe(true,);
    expect(r.local,).toBe(true,);
  });

  it("rejects link-local metadata IP even when blockLocalAddrs is false", () => {
    const r = validateProviderUrl("http://169.254.169.254/latest/meta-data/",);
    expect(r.ok,).toBe(false,);
    expect(r.error,).toContain("Metadata endpoint",);
  });

  it("rejects AWS IPv6 metadata endpoint even when blockLocalAddrs is false", () => {
    const r = validateProviderUrl("http://[fd00:ec2::254]/",);
    expect(r.ok,).toBe(false,);
    expect(r.error,).toContain("Metadata endpoint",);
  });

  it("blocks unknown scheme", () => {
    const r = validateProviderUrl("ftp://127.0.0.1/",);
    expect(r.ok,).toBe(false,);
    expect(r.error,).toContain("Scheme",);
  });

  it("blocks unallowlisted remote host", () => {
    const r = validateProviderUrl("https://api.unknown.com/",);
    expect(r.ok,).toBe(false,);
    expect(r.error,).toContain("not in allowlist",);
  });

  it("allows remote host in allowlist", () => {
    const r = validateProviderUrl("https://api.openai.com/v1/", { allowlist: ["api.openai.com",], },);
    expect(r.ok,).toBe(true,);
    expect(r.local,).toBe(false,);
  });

  it("allows wildcard allowlist *.example.com", () => {
    const r = validateProviderUrl("https://chat.example.com/", { allowlist: ["*.example.com",], },);
    expect(r.ok,).toBe(true,);
  });

  it("blocks invalid URL", () => {
    const r = validateProviderUrl("not-a-url",);
    expect(r.ok,).toBe(false,);
    expect(r.error,).toContain("Invalid URL",);
  });

  it("validateProviderUrls batches multiple entries", () => {
    const results = validateProviderUrls([
      { name: "local", url: "http://localhost/", },
      { name: "remote", url: "https://bad.host/", },
    ],);

    expect(results["local"]?.ok,).toBe(true,);
    expect(results["remote"]?.ok,).toBe(false,);
  });
});

describe("isMetadataTarget", () => {
  it("flags the link-local and cloud-metadata targets", () => {
    for (
      const host of [
        "169.254.169.254",
        "169.254.0.1",
        "[fe80::1]",
        "fe80::1",
        "100.100.100.200",
        "fd00:ec2::254",
        "metadata.google.internal",
      ]
    ) {
      expect(isMetadataTarget(host,),).toBe(true,);
    }
  });

  it("does not flag loopback or private LAN addresses", () => {
    for (
      const host of [
        "127.0.0.1",
        "::1",
        "localhost",
        "10.0.0.5",
        "172.16.4.4",
        "192.168.1.10",
        "api.example.com",
      ]
    ) {
      expect(isMetadataTarget(host,),).toBe(false,);
    }
  });
});

describe("validateFetchUrl (server-side fetch of a user-supplied URL)", () => {
  const resolvingTo = (addresses: string[],) => () => Promise.resolve(addresses,);

  it("blocks a literal loopback address", async () => {
    const r = await validateFetchUrl("http://127.0.0.1:8080/x",);
    expect(r.ok,).toBe(false,);
    expect(r.local,).toBe(true,);
  });

  it("blocks a literal 169.254.169.254 metadata address", async () => {
    const r = await validateFetchUrl("http://169.254.169.254/latest/meta-data/",);
    expect(r.ok,).toBe(false,);
  });

  it("blocks a public hostname that resolves to a private address", async () => {
    // The defect: a hostname string check alone cannot see this.
    const r = await validateFetchUrl("https://totally-public.example.com/card.json", {
      resolve: resolvingTo(["10.1.2.3",],),
    },);

    expect(r.ok,).toBe(false,);
    expect(r.error,).toContain("10.1.2.3",);
  });

  it("blocks a public hostname resolving to cloud metadata", async () => {
    const r = await validateFetchUrl("https://metadata.example.com/", {
      resolve: resolvingTo(["169.254.169.254",],),
    },);

    expect(r.ok,).toBe(false,);
  });

  it("blocks when ANY resolved address is private", async () => {
    const r = await validateFetchUrl("https://mixed.example.com/", {
      resolve: resolvingTo(["93.184.216.34", "192.168.1.5",],),
    },);

    expect(r.ok,).toBe(false,);
  });

  it("blocks the Alibaba metadata literal that looks public", async () => {
    const r = await validateFetchUrl("http://100.100.100.200/latest/meta-data/",);
    expect(r.ok,).toBe(false,);
  });

  it("blocks a hostname resolving to the Alibaba metadata address", async () => {
    const r = await validateFetchUrl("https://metadata.example.com/", {
      resolve: resolvingTo(["100.100.100.200",],),
    },);

    expect(r.ok,).toBe(false,);
  });

  it("blocks a known metadata hostname even when it resolves public", async () => {
    const r = await validateFetchUrl("http://metadata.google.internal/computeMetadata/v1/", {
      resolve: resolvingTo(["93.184.216.34",],),
    },);

    expect(r.ok,).toBe(false,);
  });

  it("blocks IPv6 unique-local fc00::/7", async () => {
    const r = await validateFetchUrl("https://[fd00::1]/x",);
    expect(r.ok,).toBe(false,);
  });

  it("blocks IPv6 link-local fe80::/10", async () => {
    const r = await validateFetchUrl("https://[fe80::1]/x",);
    expect(r.ok,).toBe(false,);
  });

  it("blocks an IPv4-mapped IPv6 private address", async () => {
    const r = await validateFetchUrl("https://[::ffff:10.0.0.1]/x",);
    expect(r.ok,).toBe(false,);
  });

  it("allows a hostname resolving only to public addresses", async () => {
    const r = await validateFetchUrl("https://cards.example.com/x.json", {
      resolve: resolvingTo(["93.184.216.34", "2606:2800:220:1:248:1893:25c8:1946",],),
    },);

    expect(r.ok,).toBe(true,);
  });

  it("does not false-positive on a hostname merely starting with 10.", async () => {
    const r = await validateFetchUrl("http://10x.example.com/", {
      resolve: resolvingTo(["93.184.216.34",],),
    },);

    expect(r.ok,).toBe(true,);
  });

  it("fails closed when DNS resolution fails", async () => {
    const r = await validateFetchUrl("https://nope.invalid/", {
      resolve: () => Promise.reject(new Error("NXDOMAIN",),),
    },);

    expect(r.ok,).toBe(false,);
  });

  it("fails closed when the hostname resolves to nothing", async () => {
    const r = await validateFetchUrl("https://empty.example.com/", { resolve: resolvingTo([],), },);
    expect(r.ok,).toBe(false,);
  });

  it("rejects non-http(s) schemes", async () => {
    const schemes = ["file:///etc/passwd", "ftp://example.com/x", "gopher://example.com/",];
    for (const url of schemes) {
      const r = await validateFetchUrl(url,);
      expect(r.ok,).toBe(false,);
    }
  });

  it("fails closed when DNS resolution exceeds the timeout budget", async () => {
    const r = await validateFetchUrl("https://hung.example.com/x", {
      resolve: () => new Promise<string[]>(() => {},),
      dnsTimeoutMs: 1,
    },);

    expect(r.ok,).toBe(false,);
    expect(r.error,).toContain("Could not resolve host",);
    expect(r.error,).toContain("timed out",);
  });

  it("resolves inside the timeout budget without aborting", async () => {
    const r = await validateFetchUrl("https://slow-but-fine.example.com/x", {
      resolve: () => new Promise((resolve,) => setTimeout(() => resolve(["93.184.216.34",],), 5,)),
      dnsTimeoutMs: 2_000,
    },);

    expect(r.ok,).toBe(true,);
  });
});

describe("ip classification helpers + DNS timeout budget", () => {
  it("classifies local IPv4 ranges", () => {
    expect(isLocalIPv4("127.0.0.1",),).toBe(true,);
    expect(isLocalIPv4("10.0.0.5",),).toBe(true,);
    expect(isLocalIPv4("172.16.0.1",),).toBe(true,);
    expect(isLocalIPv4("192.168.1.1",),).toBe(true,);
    expect(isLocalIPv4("169.254.169.254",),).toBe(true,);
    expect(isLocalIPv4("8.8.8.8",),).toBe(false,);
  });

  it("classifies local IPv6 ranges", () => {
    expect(isLocalIPv6("::1",),).toBe(true,);
    expect(isLocalIPv6("fe80::1",),).toBe(true,);
    expect(isLocalIPv6("fd00::1",),).toBe(true,);
    expect(isLocalIPv6("[::1]",),).toBe(true,);
    expect(isLocalIPv6("2606:4700:4700::1111",),).toBe(false,);
  });

  it("defaults the DNS timeout budget to 5s", () => {
    expect(DNS_TIMEOUT_MS,).toBe(5_000,);
  });
});
