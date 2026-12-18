// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Slice 3: request builders validate; client gates on advertised providers. */
import { describe, expect, test, } from "bun:test";
import type { HonkboxCapabilities, HonkboxModelLifecycle, } from "./capabilities";
import {
  buildHonkboxDownloadRequest,
  buildHonkboxDownloadRequestFromRef,
  createHonkboxDownloadClient,
  DEFAULT_HONKBOX_DOWNLOAD_TIMEOUT_MS,
  HONKBOX_DOWNLOAD_KINDS,
  HONKBOX_DOWNLOAD_VERIFY_PATH,
  parseHonkboxDownloadAccepted,
  parseHonkboxDownloadDryRunPlan,
  parseHonkboxDownloadVerifyResult,
} from "./downloads";
import { HONKBOX_DOWNLOADS_PATH, } from "./model-lifecycle";

const BASE = "http://honkbox.test/v1";
const SHA40 = "0123456789abcdef0123456789abcdef01234567";
const SHA256 = "b".repeat(64,);

describe("buildHonkboxDownloadRequest", () => {
  test("repo+file minimal body is exact; optionals omitted", () => {
    expect(buildHonkboxDownloadRequest({
      repo: "org/model",
      file: "model.gguf",
      kind: "llm",
    },),).toEqual({
      ok: true,
      body: { repo: "org/model", file: "model.gguf", kind: "llm", },
    },);
  });

  test("url direct body carries provider/dry_run/resume/patterns cleaned", () => {
    expect(buildHonkboxDownloadRequest({
      url: "https://example.test/model.gguf",
      kind: "sd",
      provider: "direct",
      dryRun: true,
      resume: false,
      allowPatterns: [" *.gguf ", "",],
    },),).toEqual({
      ok: true,
      body: {
        url: "https://example.test/model.gguf",
        kind: "sd",
        provider: "direct",
        dry_run: true,
        resume: false,
        allow_patterns: ["*.gguf",],
      },
    },);
  });

  test("source-form and ambiguity errors are named", () => {
    expect(buildHonkboxDownloadRequest({ kind: "llm", },),).toMatchObject({ ok: false, },);
    expect(buildHonkboxDownloadRequest({
      repo: "org/model",
      kind: "llm",
    },),).toMatchObject({ ok: false, },);

    expect(buildHonkboxDownloadRequest({
      repo: "org/model",
      file: "a.gguf",
      path: "a.gguf",
      kind: "llm",
    },),).toMatchObject({ ok: false, },);

    expect(buildHonkboxDownloadRequest({
      repo: "org/model",
      file: "a.gguf",
      url: "https://example.test/a.gguf",
      kind: "llm",
    },),).toMatchObject({ ok: false, },);

    expect(buildHonkboxDownloadRequest({
      url: "https://example.test/a.gguf",
      path: "a.gguf",
      kind: "llm",
    },),).toMatchObject({ ok: false, },);

    expect(buildHonkboxDownloadRequest({
      file: "a.gguf",
      kind: "llm",
    },),).toMatchObject({ ok: false, },);
  });

  test("digest, token_env name and hf revision rules are enforced", () => {
    expect(buildHonkboxDownloadRequest({
      repo: "org/model",
      file: "a.gguf",
      kind: "llm",
      expectedSha256: "XYZ",
    },),).toMatchObject({ ok: false, },);

    expect(buildHonkboxDownloadRequest({
      repo: "org/model",
      file: "a.gguf",
      kind: "llm",
      tokenEnv: "hf_token_value",
    },),).toMatchObject({ ok: false, },);

    expect(buildHonkboxDownloadRequest({
      repo: "org/model",
      file: "a.gguf",
      kind: "llm",
      revision: "main",
    },),).toMatchObject({ ok: false, },);

    expect(buildHonkboxDownloadRequest({
      repo: "org/model",
      file: "a.gguf",
      kind: "llm",
      revision: SHA40,
      tokenEnv: "HF_TOKEN",
      expectedSha256: SHA256,
    },),).toEqual({
      ok: true,
      body: {
        repo: "org/model",
        file: "a.gguf",
        kind: "llm",
        revision: SHA40,
        token_env: "HF_TOKEN",
        expected_sha256: SHA256,
      },
    },);
  });

  test("github tag revision allowed; zenodo revision refused; bad kind refused", () => {
    expect(
      buildHonkboxDownloadRequest({
        repo: "org/repo",
        file: "a.gguf",
        kind: "llm",
        provider: "github_release",
        revision: "v1.2.3",
      },).ok,
    ).toBe(true,);

    expect(buildHonkboxDownloadRequest({
      repo: "12345",
      file: "data.zip",
      kind: "llm",
      provider: "zenodo",
      revision: SHA40,
    },),).toMatchObject({ ok: false, },);

    expect(buildHonkboxDownloadRequest({
      repo: "org/model",
      file: "a.gguf",
      kind: "bogus" as never,
    },),).toMatchObject({ ok: false, },);
  });
});

describe("buildHonkboxDownloadRequestFromRef", () => {
  test("40-hex revision rides; mutable refs are dropped, sha passes through", () => {
    const pinned = buildHonkboxDownloadRequestFromRef(
      { source: "hf", repo: "org/model", file: "m.gguf", revision: SHA40, },
      { kind: "llm", expectedSha256: SHA256, },
    );

    expect(pinned,).toEqual({
      ok: true,
      body: {
        repo: "org/model",
        file: "m.gguf",
        kind: "llm",
        provider: "hf",
        revision: SHA40,
        expected_sha256: SHA256,
      },
    },);

    const mutable = buildHonkboxDownloadRequestFromRef(
      { source: "hf", repo: "org/model", file: "m.gguf", revision: "main", },
      { kind: "llm", },
    );

    expect(mutable.ok,).toBe(true,);
    if (mutable.ok) { expect(mutable.body.revision,).toBeUndefined(); }
  });
});

describe("download response parsers", () => {
  test("accepted requires id+state", () => {
    expect(parseHonkboxDownloadAccepted({ id: "dl_1", state: "queued", },),).toEqual({
      ok: true,
      data: { id: "dl_1", state: "queued", },
    },);

    expect(parseHonkboxDownloadAccepted({ id: "dl_1", },),).toMatchObject({ ok: false, },);
  });

  test("dry-run plan maps files/notes; missing files array fails", () => {
    expect(parseHonkboxDownloadDryRunPlan({
      provider: "hf",
      revision: SHA40,
      files: [{ path: "m.gguf", bytes_total: 100, expected_sha256: SHA256, },],
      notes: ["note",],
    },),).toEqual({
      ok: true,
      data: {
        provider: "hf",
        revision: SHA40,
        files: [{ path: "m.gguf", bytesTotal: 100, expectedSha256: SHA256, },],
        notes: ["note",],
      },
    },);

    expect(parseHonkboxDownloadDryRunPlan({ provider: "hf", },),).toMatchObject({ ok: false, },);
  });

  test("verify result requires the full verdict shape", () => {
    expect(parseHonkboxDownloadVerifyResult({
      kind: "llm",
      path: "m.gguf",
      state: "verified",
      sha256: SHA256,
      bytes: 100,
    },),).toEqual({
      ok: true,
      data: { kind: "llm", path: "m.gguf", state: "verified", sha256: SHA256, bytes: 100, },
    },);

    expect(parseHonkboxDownloadVerifyResult({
      kind: "llm",
      path: "m.gguf",
      state: "verified",
      sha256: SHA256,
    },),).toMatchObject({ ok: false, },);
  });
});

interface RecordedCall {
  readonly url: string;
  readonly method: string | undefined;
  readonly body: string | undefined;
}

/** Stub transport recording method/url/body; `respond` shapes the reply. */
function stubTransport(respond: () => Response | Promise<Response>,) {
  const calls: RecordedCall[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit,) => {
    calls.push({
      url: String(input,),
      method: init?.method,
      body: typeof init?.body === "string" ? init.body : undefined,
    },);

    return await respond();
  }) as typeof fetch;

  return { calls, fetchFn, };
}

/** Top-level capability: hf + zenodo implemented, comfyui_node reserved. */
function topLevelCaps(): Pick<HonkboxCapabilities, "downloads"> {
  return {
    downloads: {
      providers: [
        { provider: "hf", implemented: true, integrity: "digest", resume: true, },
        { provider: "zenodo", implemented: true, resume: false, },
        { provider: "comfyui_node", implemented: false, },
      ],
    },
  };
}

/** Lifecycle descriptor with every download flag on unless patched. */
function lifecycleCaps(
  patch: Partial<HonkboxModelLifecycle["downloads"]> = {},
): Pick<HonkboxCapabilities, "modelLifecycle"> {
  return {
    modelLifecycle: {
      refresh: false,
      delete: false,
      unload: false,
      fit: false,
      downloads: {
        dryRun: true,
        resume: true,
        cancel: true,
        providers: ["hf",],
        ...patch,
      },
      sharing: { dryRun: false, methods: [], consumers: [], },
    },
  };
}

describe("createHonkboxDownloadClient gating", () => {
  test("implemented provider creates with exact wire body; 202 parses", async () => {
    const transport = stubTransport(() => Response.json({ id: "dl_1", state: "queued", }, { status: 202, },));
    const client = createHonkboxDownloadClient({
      baseUrl: BASE,
      capabilities: topLevelCaps(),
      fetchFn: transport.fetchFn,
    },);

    const result = await client.createDownload({
      repo: "org/model",
      file: "m.gguf",
      kind: "llm",
      revision: SHA40,
    },);

    expect(result,).toEqual({
      ok: true,
      operation: "createDownload",
      dryRun: false,
      data: { id: "dl_1", state: "queued", },
    },);

    expect(transport.calls,).toEqual([
      {
        url: `${BASE}${HONKBOX_DOWNLOADS_PATH}`,
        method: "POST",
        body: JSON.stringify({
          repo: "org/model",
          file: "m.gguf",
          kind: "llm",
          revision: SHA40,
        },),
      },
    ],);
  });

  test("reserved and unadvertised providers refused before transport", async () => {
    const transport = stubTransport(() => Response.json({ id: "dl_1", state: "queued", },));
    const client = createHonkboxDownloadClient({
      baseUrl: BASE,
      capabilities: topLevelCaps(),
      fetchFn: transport.fetchFn,
    },);

    const reserved = await client.createDownload({
      url: "https://example.test/pack.zip",
      kind: "asset",
      provider: "comfyui_node",
    },);

    expect(reserved,).toMatchObject({ ok: false, reason: "unavailable", },);
    if (!reserved.ok) { expect(reserved.detail,).toContain("reserved",); }

    const unknown = await client.createDownload({
      repo: "org/model",
      file: "m.gguf",
      kind: "llm",
      provider: "civitai",
    },);

    expect(unknown,).toMatchObject({ ok: false, reason: "unavailable", },);

    const noResume = await client.createDownload({
      repo: "12345",
      file: "data.zip",
      kind: "llm",
      provider: "zenodo",
      resume: true,
    },);

    expect(noResume,).toMatchObject({ ok: false, reason: "unavailable", },);
    if (!noResume.ok) { expect(noResume.detail,).toContain("resume",); }

    expect(transport.calls,).toEqual([],);
  });

  test("absent capabilities refuse every op with zero calls", async () => {
    const transport = stubTransport(() => Response.json({ id: "dl_1", state: "queued", },));
    const client = createHonkboxDownloadClient({
      baseUrl: BASE,
      fetchFn: transport.fetchFn,
    },);

    expect(
      await client.createDownload({
        repo: "org/model",
        file: "m.gguf",
        kind: "llm",
      },),
    ).toMatchObject({ ok: false, reason: "unavailable", },);

    expect(await client.cancelDownload("dl_1",),).toMatchObject({
      ok: false,
      reason: "unavailable",
    },);

    expect(await client.verifyDownload({ kind: "llm", path: "m.gguf", },),).toMatchObject({
      ok: false,
      reason: "unavailable",
    },);

    expect(transport.calls,).toEqual([],);
  });

  test("lifecycle-only surface gates by provider list and dry_run flag", async () => {
    const planTransport = stubTransport(() =>
      Response.json({
        provider: "hf",
        files: [{ path: "m.gguf", bytes_total: 100, },],
        notes: [],
      },)
    );

    const dryClient = createHonkboxDownloadClient({
      baseUrl: BASE,
      capabilities: lifecycleCaps(),
      fetchFn: planTransport.fetchFn,
    },);

    const planned = await dryClient.createDownload({
      repo: "org/model",
      file: "m.gguf",
      kind: "llm",
      dryRun: true,
    },);

    expect(planned,).toEqual({
      ok: true,
      operation: "createDownload",
      dryRun: true,
      data: {
        provider: "hf",
        files: [{ path: "m.gguf", bytesTotal: 100, },],
        notes: [],
      },
    },);

    const noDryTransport = stubTransport(() => Response.json({ id: "dl_1", state: "queued", },));
    const noDryClient = createHonkboxDownloadClient({
      baseUrl: BASE,
      capabilities: lifecycleCaps({ dryRun: false, },),
      fetchFn: noDryTransport.fetchFn,
    },);

    expect(
      await noDryClient.createDownload({
        repo: "org/model",
        file: "m.gguf",
        kind: "llm",
        dryRun: true,
      },),
    ).toMatchObject({ ok: false, reason: "unavailable", },);

    expect(noDryTransport.calls,).toEqual([],);
  });

  test("cancel gates on the flag, then DELETEs; verify posts the confined path", async () => {
    const transport = stubTransport(() => new Response(null, { status: 204, },));
    const client = createHonkboxDownloadClient({
      baseUrl: BASE,
      capabilities: lifecycleCaps(),
      fetchFn: transport.fetchFn,
    },);

    expect(await client.cancelDownload("dl 1/x",),).toEqual({
      ok: true,
      operation: "cancelDownload",
      data: { id: "dl 1/x", cancelled: true, },
    },);

    expect(transport.calls,).toEqual([
      { url: `${BASE}${HONKBOX_DOWNLOADS_PATH}/dl%201%2Fx`, method: "DELETE", body: undefined, },
    ],);

    expect(HONKBOX_DOWNLOAD_KINDS,).toContain("llm",);
    expect(DEFAULT_HONKBOX_DOWNLOAD_TIMEOUT_MS,).toBeGreaterThan(0,);

    const dotTransport = stubTransport(() => new Response(null, { status: 204, },));
    const dotClient = createHonkboxDownloadClient({
      baseUrl: BASE,
      capabilities: lifecycleCaps(),
      fetchFn: dotTransport.fetchFn,
    },);

    expect(await dotClient.cancelDownload("..",),).toMatchObject({
      ok: false,
      reason: "unavailable",
    },);

    expect(dotTransport.calls,).toEqual([],);

    const noCancel = stubTransport(() => new Response(null, { status: 204, },));
    const noCancelClient = createHonkboxDownloadClient({
      baseUrl: BASE,
      capabilities: lifecycleCaps({ cancel: false, },),
      fetchFn: noCancel.fetchFn,
    },);

    expect(await noCancelClient.cancelDownload("dl_1",),).toMatchObject({
      ok: false,
      reason: "unavailable",
    },);

    expect(noCancel.calls,).toEqual([],);

    const verifyTransport = stubTransport(() =>
      Response.json({
        kind: "llm",
        path: "m.gguf",
        state: "verified",
        sha256: SHA256,
        expected_sha256: SHA256,
        bytes: 100,
      },)
    );

    const verifyClient = createHonkboxDownloadClient({
      baseUrl: BASE,
      capabilities: topLevelCaps(),
      fetchFn: verifyTransport.fetchFn,
    },);

    const verified = await verifyClient.verifyDownload({ kind: "llm", path: "m.gguf", },);
    expect(verified,).toMatchObject({ ok: true, operation: "verifyDownload", },);
    expect(verifyTransport.calls,).toEqual([
      {
        url: `${BASE}${HONKBOX_DOWNLOAD_VERIFY_PATH}`,
        method: "POST",
        body: JSON.stringify({ kind: "llm", path: "m.gguf", },),
      },
    ],);

    expect(await verifyClient.verifyDownload({ kind: "llm", path: "../escape.gguf", },),)
      .toMatchObject({ ok: false, reason: "unavailable", },);

    expect(verifyTransport.calls,).toHaveLength(1,);
  });

  test("HTTP and transport failures pass through; bad 202 body is malformed", async () => {
    const httpError = stubTransport(() => new Response("bad", { status: 400, },));
    const httpClient = createHonkboxDownloadClient({
      baseUrl: BASE,
      capabilities: topLevelCaps(),
      fetchFn: httpError.fetchFn,
    },);

    expect(
      await httpClient.createDownload({
        repo: "org/model",
        file: "m.gguf",
        kind: "llm",
      },),
    ).toMatchObject({ ok: false, reason: "http-error", httpStatus: 400, },);

    const throwing = stubTransport(() => {
      throw new Error("ECONNREFUSED",);
    },);

    const throwClient = createHonkboxDownloadClient({
      baseUrl: BASE,
      capabilities: topLevelCaps(),
      fetchFn: throwing.fetchFn,
    },);

    expect(await throwClient.cancelDownload("dl_1",),).toMatchObject({
      ok: false,
      reason: "unreachable",
    },);

    const badBody = stubTransport(() => Response.json({ nope: true, }, { status: 202, },));
    const badClient = createHonkboxDownloadClient({
      baseUrl: BASE,
      capabilities: topLevelCaps(),
      fetchFn: badBody.fetchFn,
    },);

    expect(
      await badClient.createDownload({
        repo: "org/model",
        file: "m.gguf",
        kind: "llm",
      },),
    ).toMatchObject({ ok: false, reason: "malformed-response", },);
  });
});
