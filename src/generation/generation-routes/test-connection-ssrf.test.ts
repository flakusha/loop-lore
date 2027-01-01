// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import {
  assertProbeUrl,
  isBlockedIpLiteral,
  isBlockedProbeHostname,
  ProbeUrlBlockedError,
} from "./test-connection-ssrf";

const publicLookup = async () => [{ address: "93.184.216.34", family: 4, } as const,];
const privateLookup = async () => [{ address: "127.0.0.1", family: 4, } as const,];
const emptyLookup = async () => [];
const failingLookup = async () => {
  throw new Error("nxdomain",);
};

describe("test-connection SSRF guard", () => {
  it("rejects invalid and non-http urls", async () => {
    await expect(assertProbeUrl("not a url", { lookup: publicLookup, },),).rejects.toBeInstanceOf(
      ProbeUrlBlockedError,
    );

    await expect(assertProbeUrl("ftp://example.com/models", { lookup: publicLookup, },),).rejects.toThrow(
      "Probe URL must use http or https.",
    );

    await expect(assertProbeUrl("file:///etc/passwd", { lookup: publicLookup, },),).rejects.toThrow(
      "Probe URL must use http or https.",
    );
  });

  it("rejects credentialed urls", async () => {
    await expect(assertProbeUrl("https://user:secret@example.com", { lookup: publicLookup, },),).rejects.toThrow(
      "Probe URL must not include credentials.",
    );
  });

  it("rejects blocked hostnames", () => {
    expect(isBlockedProbeHostname("localhost",),).toBe(true,);
    expect(isBlockedProbeHostname("metadata.google.internal",),).toBe(true,);
    expect(isBlockedProbeHostname("foo.localhost",),).toBe(true,);
    expect(isBlockedProbeHostname("api.openai.com",),).toBe(false,);
  });

  it("rejects private and reserved IPv4 literals", () => {
    for (
      const ip of [
        "127.0.0.1",
        "10.0.0.1",
        "172.16.0.1",
        "172.31.255.255",
        "192.168.1.2",
        "169.254.169.254",
        "0.0.0.0",
        "100.64.0.1",
        "100.127.255.254",
        "224.0.0.1",
        "255.255.255.255",
      ]
    ) {
      expect(isBlockedIpLiteral(ip,),).toBe(true,);
    }

    expect(isBlockedIpLiteral("93.184.216.34",),).toBe(false,);
  });

  it("rejects private and reserved IPv6 literals", () => {
    for (
      const ip of [
        "::1",
        "::",
        "fe80::1",
        "fc00::1",
        "fd00::abc",
        "::ffff:127.0.0.1",
        "::ffff:169.254.169.254",
        "::ffff:10.0.0.1",
      ]
    ) {
      expect(isBlockedIpLiteral(ip,),).toBe(true,);
    }

    expect(isBlockedIpLiteral("2606:4700:4700::1111",),).toBe(false,);
  });

  it("rejects literal loopback and metadata urls", async () => {
    await expect(assertProbeUrl("http://127.0.0.1:8080/v1", { lookup: publicLookup, },),).rejects.toThrow(
      "Probe target is not allowed.",
    );

    await expect(assertProbeUrl("http://[::1]/v1", { lookup: publicLookup, },),).rejects.toThrow(
      "Probe target is not allowed.",
    );

    await expect(assertProbeUrl("http://169.254.169.254/latest/meta-data", { lookup: publicLookup, },),).rejects
      .toThrow(
        "Probe target is not allowed.",
      );
  });

  it("rejects hostnames that resolve to blocked addresses", async () => {
    await expect(assertProbeUrl("https://example.com/v1", { lookup: privateLookup, },),).rejects.toThrow(
      "Probe target is not allowed.",
    );
  });

  it("rejects unresolvable or empty DNS results", async () => {
    await expect(assertProbeUrl("https://example.com/v1", { lookup: failingLookup, },),).rejects.toThrow(
      "Probe target hostname could not be resolved.",
    );

    await expect(assertProbeUrl("https://example.com/v1", { lookup: emptyLookup, },),).rejects.toThrow(
      "Probe target hostname could not be resolved.",
    );
  });

  it("allows a public https URL when DNS resolves publicly", async () => {
    const url = await assertProbeUrl("https://api.example.com/v1/", { lookup: publicLookup, },);
    expect(url.hostname,).toBe("api.example.com",);
    expect(url.protocol,).toBe("https:",);
  });

  it("allows a public IP literal", async () => {
    const url = await assertProbeUrl("https://93.184.216.34/v1", { lookup: publicLookup, },);
    expect(url.hostname,).toBe("93.184.216.34",);
  });
});
