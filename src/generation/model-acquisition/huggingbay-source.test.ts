// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { HUGGINGBAY_API_ORIGIN, HUGGINGBAY_TOKEN_ENV, huggingBaySource, } from "./huggingbay-source";

interface FetchCall {
  url: string;
  method: string;
  headers: Headers;
}

function makeFetch(
  calls: FetchCall[],
  handler: (url: string, init?: RequestInit,) => Response | Promise<Response>,
): typeof fetch {
  return (async (input: string | URL | Request, init?: RequestInit,) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, method: (init?.method ?? "GET").toUpperCase(), headers: new Headers(init?.headers,), },);
    return await handler(url, init,);
  }) as unknown as typeof fetch;
}

const REPO = "owner/model";
const SHA = "b".repeat(64,);
const RESOLVE_URL = `${HUGGINGBAY_API_ORIGIN}/api/v1/resolve?repo=${encodeURIComponent(REPO,)}`;
const PLAN_URL = `${HUGGINGBAY_API_ORIGIN}/api/v1/artifacts/art-1/download-plan`;
const DOWNLOAD_URL = `${HUGGINGBAY_API_ORIGIN}/api/downloads/art-1/model.safetensors`;
const COMPLETION_URL = `${HUGGINGBAY_API_ORIGIN}/api/download-completions/art-1/model.safetensors`;
const SIGNED_URL = "https://cdn.example-storage.test/signed/model.safetensors?sig=abc";

function planPayload(overrides: Record<string, unknown> = {},) {
  return {
    schemaVersion: "hugging-bay.artifact-download-plan.v1",
    serve: { downloadReady: true, },
    serveExplanation: { serveVerdict: "ready", },
    files: [{
      path: "model.safetensors",
      sizeBytes: 12,
      sha256: SHA,
      downloadUrl: "/api/downloads/art-1/model.safetensors",
    },],
    ...overrides,
  };
}

function okJson(value: unknown,): Response {
  return new Response(JSON.stringify(value,), { status: 200, headers: { "content-type": "application/json", }, },);
}

describe("huggingBaySource.list", () => {
  it("resolves repo, reads download-plan, and returns file facts with main default revision", async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = makeFetch(calls, (url,) => {
      if (url === RESOLVE_URL) { return okJson({ artifactId: "art-1", },); }
      if (url === PLAN_URL) { return okJson(planPayload(),); }
      return new Response("not found", { status: 404, },);
    },);

    const result = await huggingBaySource.list({ repo: REPO, fetchImpl, },);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }
    expect(result.revision,).toBe("main",);
    expect(result.files,).toEqual([{ path: "model.safetensors", sizeBytes: 12, sha256: SHA, },],);
    expect(calls.map((call,) => call.url),).toEqual([RESOLVE_URL, PLAN_URL,],);
  });

  it("sends bearer token to huggingbay.xyz and omits it when unset", async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = makeFetch(calls, (url,) => {
      if (url === RESOLVE_URL) { return okJson({ artifactId: "art-1", },); }
      if (url === PLAN_URL) { return okJson(planPayload(),); }
      return new Response("not found", { status: 404, },);
    },);

    await huggingBaySource.list({ repo: REPO, token: "hb_secret", fetchImpl, },);
    for (const call of calls) {
      expect(call.headers.get("authorization",),).toBe("Bearer hb_secret",);
    }

    const noToken: FetchCall[] = [];
    const noTokenFetch = makeFetch(noToken, (url,) => {
      if (url === RESOLVE_URL) { return okJson({ artifactId: "art-1", },); }
      if (url === PLAN_URL) { return okJson(planPayload(),); }
      return new Response("not found", { status: 404, },);
    },);

    await huggingBaySource.list({ repo: REPO, fetchImpl: noTokenFetch, },);
    for (const call of noToken) {
      expect(call.headers.has("authorization",),).toBe(false,);
    }
  });

  it("fails clearly when download is not ready", async () => {
    const fetchImpl = makeFetch([], (url,) => {
      if (url === RESOLVE_URL) { return okJson({ artifactId: "art-1", },); }
      if (url === PLAN_URL) {
        return okJson(planPayload({
          serve: { downloadReady: false, },
          serveExplanation: { serveVerdict: "no-hosted-bytes", },
        },),);
      }

      return new Response("not found", { status: 404, },);
    },);

    const result = await huggingBaySource.list({ repo: REPO, fetchImpl, },);
    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error,).toContain("no hosted bytes",);
    expect(result.error,).toContain("no-hosted-bytes",);
    expect(result.error,).toContain("download-plan/serveExplanation",);
  });

  it("fails when a file row is missing downloadUrl", async () => {
    const fetchImpl = makeFetch([], (url,) => {
      if (url === RESOLVE_URL) { return okJson({ artifactId: "art-1", },); }
      if (url === PLAN_URL) {
        return okJson(planPayload({ files: [{ path: "model.safetensors", sizeBytes: 12, sha256: SHA, },], },),);
      }

      return new Response("not found", { status: 404, },);
    },);

    const result = await huggingBaySource.list({ repo: REPO, fetchImpl, },);
    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.error,).toContain("missing downloadUrl",);
  });

  it("fails on malformed resolve/plan payloads", async () => {
    const badResolve = makeFetch([], (url,) => {
      if (url === RESOLVE_URL) { return okJson({ nope: true, },); }
      return new Response("not found", { status: 404, },);
    },);

    const r1 = await huggingBaySource.list({ repo: REPO, fetchImpl: badResolve, },);
    expect(r1.ok,).toBe(false,);
    if (!r1.ok) { expect(r1.error,).toContain("missing artifactId",); }

    const badPlan = makeFetch([], (url,) => {
      if (url === RESOLVE_URL) { return okJson({ artifactId: "art-1", },); }
      if (url === PLAN_URL) { return okJson({ schemaVersion: "wrong", serve: { downloadReady: true, }, files: [], },); }
      return new Response("not found", { status: 404, },);
    },);

    const r2 = await huggingBaySource.list({ repo: REPO, fetchImpl: badPlan, },);
    expect(r2.ok,).toBe(false,);
    if (!r2.ok) { expect(r2.error,).toContain("schema version",); }

    const badFiles = makeFetch([], (url,) => {
      if (url === RESOLVE_URL) { return okJson({ artifactId: "art-1", },); }
      if (url === PLAN_URL) { return okJson(planPayload({ files: [{ path: "../evil", downloadUrl: "/x", },], },),); }
      return new Response("not found", { status: 404, },);
    },);

    const r3 = await huggingBaySource.list({ repo: REPO, fetchImpl: badFiles, },);
    expect(r3.ok,).toBe(false,);
    if (!r3.ok) { expect(r3.error,).toContain("unsafe path",); }
  });

  it("surfaces HTTP status on request failure", async () => {
    const fetchImpl = makeFetch([], (url,) => {
      if (url === RESOLVE_URL) { return new Response("nope", { status: 404, },); }
      return new Response("not found", { status: 404, },);
    },);

    const result = await huggingBaySource.list({ repo: REPO, fetchImpl, },);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toContain("[404]",); }
  });
});

describe("huggingBaySource.openFile", () => {
  it("follows signed redirect, keeps auth off CDN, and posts completion token after verify", async () => {
    const calls: FetchCall[] = [];
    const fetchImpl = makeFetch(calls, (url,) => {
      if (url === RESOLVE_URL) { return okJson({ artifactId: "art-1", },); }
      if (url === PLAN_URL) { return okJson(planPayload(),); }
      if (url === DOWNLOAD_URL) {
        return new Response(null, {
          status: 302,
          headers: { location: SIGNED_URL, "x-hugging-bay-completion-token": "tok-123", },
        },);
      }

      if (url === SIGNED_URL) { return new Response("payload", { status: 200, },); }
      if (url === COMPLETION_URL) { return okJson({ ok: true, },); }
      return new Response("not found", { status: 404, },);
    },);

    const opened = await huggingBaySource.openFile({
      repo: REPO,
      revision: "main",
      path: "model.safetensors",
      token: "hb_secret",
      fetchImpl,
    },);

    expect(opened.response.status,).toBe(200,);
    expect(await opened.response.text(),).toBe("payload",);

    // signed URL request must not carry the API auth token
    const signed = calls.find((call,) => call.url === SIGNED_URL);
    expect(signed?.headers.has("authorization",),).toBe(false,);
    // API requests carry token
    for (const call of calls.filter((c,) => c.url.startsWith(HUGGINGBAY_API_ORIGIN,))) {
      expect(call.headers.get("authorization",),).toBe("Bearer hb_secret",);
    }

    expect(calls.some((call,) => call.url === COMPLETION_URL),).toBe(false,);
    await opened.onVerified?.();
    const completion = calls.find((call,) => call.url === COMPLETION_URL);
    expect(completion?.method,).toBe("POST",);
    expect(completion?.headers.get("x-hugging-bay-completion-token",),).toBe("tok-123",);
    expect(completion?.headers.get("authorization",),).toBe("Bearer hb_secret",);
  });

  it("refreshes signed URL once on 403", async () => {
    const calls: FetchCall[] = [];
    let signedHits = 0;
    const fetchImpl = makeFetch(calls, (url,) => {
      if (url === RESOLVE_URL) { return okJson({ artifactId: "art-1", },); }
      if (url === PLAN_URL) { return okJson(planPayload(),); }
      if (url === DOWNLOAD_URL) {
        return new Response(null, {
          status: 302,
          headers: { location: SIGNED_URL, "x-hugging-bay-completion-token": "tok-456", },
        },);
      }

      if (url === SIGNED_URL) {
        signedHits++;
        if (signedHits === 1) { return new Response("expired", { status: 403, },); }
        return new Response("payload", { status: 200, },);
      }

      if (url === COMPLETION_URL) { return okJson({ ok: true, },); }
      return new Response("not found", { status: 404, },);
    },);

    const opened = await huggingBaySource.openFile({
      repo: REPO,
      revision: "main",
      path: "model.safetensors",
      fetchImpl,
    },);

    expect(await opened.response.text(),).toBe("payload",);
    expect(signedHits,).toBe(2,);
    // refreshed: download endpoint requested again
    expect(calls.filter((call,) => call.url === DOWNLOAD_URL).length,).toBe(2,);
  });

  it("errors on missing downloadUrl / missing file / not ready", async () => {
    const missingFile = makeFetch([], (url,) => {
      if (url === RESOLVE_URL) { return okJson({ artifactId: "art-1", },); }
      if (url === PLAN_URL) {
        return okJson(
          planPayload({
            files: [{ path: "other.bin", sizeBytes: 1, sha256: SHA, downloadUrl: "/api/downloads/art-1/other.bin", },],
          },),
        );
      }

      return new Response("not found", { status: 404, },);
    },);

    await expect(
      huggingBaySource.openFile({ repo: REPO, revision: "main", path: "model.safetensors", fetchImpl: missingFile, },),
    )
      .rejects.toThrow("not found in Hugging Bay download-plan",);

    const missingUrl = makeFetch([], (url,) => {
      if (url === RESOLVE_URL) { return okJson({ artifactId: "art-1", },); }
      if (url === PLAN_URL) {
        return okJson(planPayload({ files: [{ path: "model.safetensors", sizeBytes: 1, sha256: SHA, },], },),);
      }

      return new Response("not found", { status: 404, },);
    },);

    await expect(
      huggingBaySource.openFile({ repo: REPO, revision: "main", path: "model.safetensors", fetchImpl: missingUrl, },),
    )
      .rejects.toThrow("missing downloadUrl",);

    const notReady = makeFetch([], (url,) => {
      if (url === RESOLVE_URL) { return okJson({ artifactId: "art-1", },); }
      if (url === PLAN_URL) {
        return okJson(
          planPayload({ serve: { downloadReady: false, }, serveExplanation: { serveVerdict: "metadata-only", }, },),
        );
      }

      return new Response("not found", { status: 404, },);
    },);

    await expect(
      huggingBaySource.openFile({ repo: REPO, revision: "main", path: "model.safetensors", fetchImpl: notReady, },),
    )
      .rejects.toThrow("no hosted bytes",);
  });
});

describe("huggingBaySource constants/hosts", () => {
  it("exposes expected constants", () => {
    expect(huggingBaySource.id,).toBe("huggingbay",);
    expect(huggingBaySource.defaultRevision,).toBe("main",);
    expect(huggingBaySource.tokenEnv,).toBe(HUGGINGBAY_TOKEN_ENV,);
    expect(HUGGINGBAY_TOKEN_ENV,).toBe("HUGGINGBAY_API_KEY",);
    expect(huggingBaySource.hostLabel,).toBe("Hugging Bay",);
  });

  it("allows huggingbay.xyz and subdomains, rejects lookalikes", () => {
    expect(huggingBaySource.isAllowedHost("huggingbay.xyz",),).toBe(true,);
    expect(huggingBaySource.isAllowedHost("cdn.huggingbay.xyz",),).toBe(true,);
    expect(huggingBaySource.isAllowedHost("HUGGINGBAY.XYZ",),).toBe(true,);
    expect(huggingBaySource.isAllowedHost("huggingbay.xyz.evil.com",),).toBe(false,);
    expect(huggingBaySource.isAllowedHost("evil-huggingbay.xyz",),).toBe(false,);
    expect(huggingBaySource.isAllowedHost("example.com",),).toBe(false,);
  });

  it("treats only huggingbay.xyz as auth host and normalizes revisions", () => {
    expect(huggingBaySource.isAuthHost("huggingbay.xyz",),).toBe(true,);
    expect(huggingBaySource.isAuthHost("cdn.huggingbay.xyz",),).toBe(false,);
    expect(huggingBaySource.normalizeRevision(undefined,),).toBe("main",);
    expect(huggingBaySource.normalizeRevision("  dev  ",),).toBe("dev",);
  });

  it("builds a resolve URL (interface conformance)", () => {
    expect(huggingBaySource.resolveUrl("owner/model", "main", "a file.bin",),)
      .toBe("https://huggingbay.xyz/api/v1/resolve?repo=owner%2Fmodel&file=a%20file.bin",);
  });
});
