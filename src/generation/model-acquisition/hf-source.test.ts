// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import {
  assertHfRepo,
  hfAuthHeader,
  hfResolveUrl,
  isAllowedHfHost,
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
});
