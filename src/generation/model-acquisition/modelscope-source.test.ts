// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { MODELSCOPE_API_ORIGIN, MODELSCOPE_TOKEN_ENV, modelScopeSource, } from "./modelscope-source";

interface FetchCall {
  url: string;
  headers: Headers;
}

function makeFetch(calls: FetchCall[], body: unknown, status = 200,): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit,) => {
    calls.push({
      url: typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url,
      headers: new Headers(init?.headers,),
    },);

    return new Response(JSON.stringify(body,), {
      status,
      headers: { "content-type": "application/json", },
    },);
  }) as unknown as typeof fetch;
}

const BLOB_SHA = "a".repeat(64,);

const validListing = {
  Code: 200,
  Data: {
    Files: [
      { Type: "tree", Path: "sub", Size: 0, Sha256: "", },
      { Type: "blob", Path: "model.safetensors", Size: 1024, Sha256: BLOB_SHA, },
      { Type: "blob", Path: "sub/config.json", Size: 42, Sha256: "not-a-sha", },
    ],
  },
};

describe("modelScopeSource.list", () => {
  it("keeps blobs only, maps Path/Size/Sha256, and defaults to master", async () => {
    const calls: FetchCall[] = [];
    const result = await modelScopeSource.list({ repo: "owner/model", fetchImpl: makeFetch(calls, validListing,), },);

    expect(result,).toEqual({
      ok: true,
      revision: "master",
      files: [
        { path: "model.safetensors", sizeBytes: 1024, sha256: BLOB_SHA, },
        { path: "sub/config.json", sizeBytes: 42, },
      ],
    },);

    expect(calls.length,).toBe(1,);
    expect(calls[0]!.url,).toBe(
      "https://modelscope.cn/api/v1/models/owner/model/repo/files?Revision=master&Recursive=true",
    );
  });

  it("sends the bearer token to modelscope.cn and omits it when unset", async () => {
    const withToken: FetchCall[] = [];
    await modelScopeSource.list({
      repo: "owner/model",
      token: "ms-secret",
      fetchImpl: makeFetch(withToken, validListing,),
    },);

    expect(withToken[0]!.url.startsWith("https://modelscope.cn/",),).toBe(true,);
    expect(withToken[0]!.headers.get("authorization",),).toBe("Bearer ms-secret",);

    const withoutToken: FetchCall[] = [];
    await modelScopeSource.list({ repo: "owner/model", fetchImpl: makeFetch(withoutToken, validListing,), },);
    expect(withoutToken[0]!.headers.get("authorization",),).toBeNull();
  });

  it("accepts string Code 200 and passes an explicit revision through", async () => {
    const calls: FetchCall[] = [];
    const result = await modelScopeSource.list({
      repo: "owner/model",
      revision: "v1.0",
      fetchImpl: makeFetch(calls, { Code: "200", Data: { Files: [], }, },),
    },);

    expect(result,).toEqual({ ok: true, files: [], revision: "v1.0", },);
    expect(calls[0]!.url,).toBe(
      "https://modelscope.cn/api/v1/models/owner/model/repo/files?Revision=v1.0&Recursive=true",
    );
  });

  it("fails cleanly on a non-200 Code", async () => {
    const result = await modelScopeSource.list({
      repo: "owner/model",
      fetchImpl: makeFetch([], { Code: 401, Data: { Files: [], }, },),
    },);

    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error.length,).toBeGreaterThan(0,); }
  });

  it("fails cleanly on malformed payloads", async () => {
    const payloads: unknown[] = [
      { Data: { Files: [], }, },
      { Code: 200, Data: {}, },
      { Code: 200, Data: { Files: "nope", }, },
      null,
    ];

    for (const body of payloads) {
      const result = await modelScopeSource.list({ repo: "owner/model", fetchImpl: makeFetch([], body,), },);
      expect(result.ok,).toBe(false,);
      if (!result.ok) { expect(result.error.length,).toBeGreaterThan(0,); }
    }
  });

  it("reports the HTTP status on transport failures", async () => {
    const result = await modelScopeSource.list({
      repo: "owner/model",
      fetchImpl: makeFetch([], {}, 500,),
    },);

    expect(result,).toMatchObject({
      ok: false,
      error: "ModelScope listing failed [500]",
      status: 500,
    },);
  });
});

describe("modelScopeSource host allowlist", () => {
  it("accepts modelscope.cn, its CDN subdomains and modelscope.com", () => {
    for (const host of ["modelscope.cn", "cdn-lfs.modelscope.cn", "modelscope.com", "API.ModelScope.CN",]) {
      expect(modelScopeSource.isAllowedHost(host,),).toBe(true,);
    }
  });

  it("rejects lookalike suffixes and unrelated hosts", () => {
    for (const host of ["evilmodelscope.cn", "modelscope.cn.evil.example", "huggingface.co",]) {
      expect(modelScopeSource.isAllowedHost(host,),).toBe(false,);
    }
  });

  it("treats only modelscope.cn as the auth host", () => {
    expect(modelScopeSource.isAuthHost("modelscope.cn",),).toBe(true,);
    expect(modelScopeSource.isAuthHost("cdn-lfs.modelscope.cn",),).toBe(false,);
    expect(modelScopeSource.isAuthHost("modelscope.com",),).toBe(false,);
  });
});

describe("modelScopeSource URLs and revisions", () => {
  it("percent-encodes nested paths in the download URL", () => {
    expect(modelScopeSource.resolveUrl("owner/model", "master", "sub dir/model.safetensors",),).toBe(
      "https://modelscope.cn/api/v1/models/owner/model/repo?Revision=master&FilePath=sub%20dir%2Fmodel.safetensors",
    );
  });

  it("exposes the canonical API origin and token env", () => {
    expect(MODELSCOPE_API_ORIGIN,).toBe("https://modelscope.cn",);
    expect(MODELSCOPE_TOKEN_ENV,).toBe("MODELSCOPE_TOKEN",);
    expect(modelScopeSource.resolveUrl("owner/model", "master", "a.txt",).startsWith(`${MODELSCOPE_API_ORIGIN}/`,),)
      .toBe(true,);
  });

  it("defaults undefined and blank revisions to master", () => {
    expect(modelScopeSource.defaultRevision,).toBe("master",);
    expect(modelScopeSource.normalizeRevision(undefined,),).toBe("master",);
    expect(modelScopeSource.normalizeRevision("   ",),).toBe("master",);
    expect(modelScopeSource.normalizeRevision("main",),).toBe("main",);
  });
});
