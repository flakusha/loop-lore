// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import {
  assertHfRepo,
  hfAuthHeader,
  hfResolveUrl,
  isAllowedHfHost,
  isAllowedHfHostForEndpoint,
  listHfRepoFiles,
  normalizeHfApiOrigin,
  normalizeHfRevision,
} from "./hf-source";

describe("isAllowedHfHost", () => {
  it("allows the API hosts and their CDN subdomains case-insensitively", () => {
    expect(isAllowedHfHost("huggingface.co",),).toBe(true,);
    expect(isAllowedHfHost("hf.co",),).toBe(true,);
    expect(isAllowedHfHost("cdn-lfs.huggingface.co",),).toBe(true,);
    expect(isAllowedHfHost("cdn-lfs-us-1.hf.co",),).toBe(true,);
    expect(isAllowedHfHost("HuggingFace.CO",),).toBe(true,);
  });

  it("denies lookalike suffixes and unrelated hosts", () => {
    expect(isAllowedHfHost("huggingface.co.evil.com",),).toBe(false,);
    expect(isAllowedHfHost("cdn.huggingface.co.attacker.net",),).toBe(false,);
    expect(isAllowedHfHost("evil-huggingface.co",),).toBe(false,);
    expect(isAllowedHfHost("example.com",),).toBe(false,);
    expect(isAllowedHfHost("",),).toBe(false,);
  });
});

describe("assertHfRepo", () => {
  it("returns valid owner/name ids unchanged", () => {
    expect(assertHfRepo("org/model",),).toBe("org/model",);
    expect(assertHfRepo("Org.Name_1/model-2.3",),).toBe("Org.Name_1/model-2.3",);
  });

  it("rejects traversal, extra segments, and unsafe characters", () => {
    for (
      const repo of [
        "../x",
        "owner/../name",
        "owner",
        "owner/name/extra",
        "/owner/name",
        "owner/-bad",
        "owner/name with space",
        "owner/model?x=1",
        "",
      ]
    ) {
      expect(() => assertHfRepo(repo,)).toThrow(/repo must be owner\/name/,);
    }
  });
});

describe("normalizeHfRevision", () => {
  it("defaults blank revisions to main and trims whitespace", () => {
    expect(normalizeHfRevision(undefined,),).toBe("main",);
    expect(normalizeHfRevision("",),).toBe("main",);
    expect(normalizeHfRevision("   ",),).toBe("main",);
    expect(normalizeHfRevision("  v1.0  ",),).toBe("v1.0",);
  });

  it("accepts slash-separated ref paths", () => {
    expect(normalizeHfRevision("refs/pr/12",),).toBe("refs/pr/12",);
    expect(normalizeHfRevision("abcdef1234567890",),).toBe("abcdef1234567890",);
  });

  it("rejects traversal, empty segments, unsafe characters and overlong revisions", () => {
    for (
      const revision of [
        "..",
        "../main",
        "a/../b",
        "a//b",
        "a/./b",
        "/main",
        "main/",
        "main?x=1",
        "main#frag",
        "main\\x",
        "a:b",
        "a".repeat(129,),
      ]
    ) {
      expect(() => normalizeHfRevision(revision,)).toThrow("invalid revision",);
    }
  });
});

describe("hfAuthHeader", () => {
  it("returns an empty header object without a token", () => {
    expect(hfAuthHeader(undefined,),).toEqual({},);
    expect(hfAuthHeader("",),).toEqual({},);
  });

  it("returns a bearer authorization header for a token", () => {
    expect(hfAuthHeader("hf_secret",),).toEqual({ authorization: "Bearer hf_secret", },);
  });
});

describe("hfResolveUrl", () => {
  it("builds a canonical resolve URL for plain coordinates", () => {
    expect(hfResolveUrl("org/model", "main", "config.json",),)
      .toBe("https://huggingface.co/org/model/resolve/main/config.json",);
  });

  it("percent-encodes special characters per path and revision segment", () => {
    expect(hfResolveUrl("org/model", "refs/pr/12", "weights/a+b?c#d%.safetensors",),)
      .toBe(
        "https://huggingface.co/org/model/resolve/refs/pr/12/weights/a%2Bb%3Fc%23d%25.safetensors",
      );
  });

  it("uses a configured loopback endpoint origin", () => {
    expect(hfResolveUrl("org/model", "main", "dir/file.bin", "http://127.0.0.1:8080",),)
      .toBe("http://127.0.0.1:8080/org/model/resolve/main/dir/file.bin",);
  });
});

describe("hf endpoint host guard", () => {
  it("allows only the configured endpoint host when endpoint is set", () => {
    expect(isAllowedHfHostForEndpoint("127.0.0.1", "http://127.0.0.1:8080",),).toBe(true,);
    expect(isAllowedHfHostForEndpoint("localhost", "http://127.0.0.1:8080",),).toBe(false,);
    expect(isAllowedHfHostForEndpoint("huggingface.co", "http://127.0.0.1:8080",),).toBe(false,);
    expect(isAllowedHfHostForEndpoint("evil.com", "http://127.0.0.1:8080",),).toBe(false,);
  });

  it("keeps default HF allowlist when endpoint is unset", () => {
    expect(isAllowedHfHostForEndpoint("huggingface.co", undefined,),).toBe(true,);
    expect(isAllowedHfHostForEndpoint("evil.com", undefined,),).toBe(false,);
  });
});

describe("normalizeHfApiOrigin", () => {
  it("falls back to the canonical HF origin and strips trailing slashes", () => {
    expect(normalizeHfApiOrigin(undefined,),).toBe("https://huggingface.co",);
    expect(normalizeHfApiOrigin("http://127.0.0.1:8080///",),).toBe("http://127.0.0.1:8080",);
  });
});

describe("listHfRepoFiles endpoint", () => {
  it("lists against a configured endpoint origin", async () => {
    const calls: Array<{ url: string; headers: Headers }> = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit,) => {
      calls.push({
        url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
        headers: new Headers(init?.headers,),
      },);

      return new Response(JSON.stringify([{ type: "file", path: "a.bin", size: 1, },],), {
        status: 200,
        headers: { "content-type": "application/json", },
      },);
    }) as unknown as typeof fetch;

    const result = await listHfRepoFiles({ repo: "org/model", endpoint: "http://localhost:8080", fetchImpl, },);
    expect(result,).toEqual({ ok: true, files: [{ path: "a.bin", sizeBytes: 1, },], },);
    expect(calls[0]?.url,).toBe("http://localhost:8080/api/models/org/model/tree/main?recursive=true",);
  });

  it("reports invalid repos and upstream listing status errors", async () => {
    const fetchImpl = (async () => new Response("nope", { status: 404, },)) as unknown as typeof fetch;

    expect(await listHfRepoFiles({ repo: "../bad", fetchImpl, },),).toMatchObject({ ok: false, },);
    expect(await listHfRepoFiles({ repo: "org/model", fetchImpl, },),).toEqual({
      ok: false,
      error: "HuggingFace listing failed [404]",
      status: 404,
    },);
  });

  it("follows same-host pagination links", async () => {
    const calls: string[] = [];
    const fetchImpl = (async (input: string | URL | Request,) => {
      calls.push(typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,);
      if (calls.length === 1) {
        return new Response(JSON.stringify([{ type: "file", path: "a.bin", size: 1, },],), {
          status: 200,
          headers: {
            "content-type": "application/json",
            link: '<http://localhost:8080/api/models/org/model/tree/main?recursive=true&page=2>; rel="next"',
          },
        },);
      }

      return new Response(JSON.stringify([{ type: "file", path: "b.bin", size: 2, },],), {
        status: 200,
        headers: { "content-type": "application/json", },
      },);
    }) as unknown as typeof fetch;

    const result = await listHfRepoFiles({ repo: "org/model", endpoint: "http://localhost:8080", fetchImpl, },);
    expect(result,).toEqual({
      ok: true,
      files: [{ path: "a.bin", sizeBytes: 1, }, { path: "b.bin", sizeBytes: 2, },],
    },);

    expect(calls.length,).toBe(2,);
  });
});
