// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** L1 gating: advertised ops call once with the plan path; absent/false never transport. */
import { describe, expect, test, } from "bun:test";
import type { HonkboxCapabilities, HonkboxModelLifecycle, } from "./capabilities";
import {
  createHonkboxModelLifecycleBridge,
  HONKBOX_CATALOG_PATH,
  HONKBOX_DOWNLOADS_PATH,
  HONKBOX_MODELS_FIT_PATH,
} from "./model-lifecycle";
import { HONKBOX_MODELS_PATH, } from "./models";

const BASE = "http://honkbox.test/v1";

/** Full descriptor; overrides flip one gate at a time. */
function lifecycle(
  patch: Partial<HonkboxModelLifecycle> = {},
): Pick<HonkboxCapabilities, "modelLifecycle"> {
  return {
    modelLifecycle: {
      refresh: true,
      delete: true,
      unload: true,
      fit: true,
      downloads: { dryRun: true, resume: true, cancel: true, providers: ["hf",], },
      sharing: { dryRun: false, methods: [], consumers: [], },
      ...patch,
    },
  };
}

interface RecordedCall {
  readonly url: string;
  readonly method: string | undefined;
  readonly body?: unknown;
}

/** Stub transport recording every call; `respond` shapes the reply. */
function stubTransport(respond: () => Response | Promise<Response>,) {
  const calls: RecordedCall[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit,) => {
    calls.push({ url: String(input,), method: init?.method, body: init?.body, },);
    return await respond();
  }) as typeof fetch;

  return { calls, fetchFn, };
}

/** Bridge over a stub transport with HTTP 200 JSON `{ seen: true }`. */
function okBridge(capabilities?: Pick<HonkboxCapabilities, "modelLifecycle">,) {
  const transport = stubTransport(() => Response.json({ seen: true, },));
  const bridge = createHonkboxModelLifecycleBridge({
    baseUrl: BASE,
    capabilities,
    fetchFn: transport.fetchFn,
  },);

  return { bridge, calls: transport.calls, };
}

describe("createHonkboxModelLifecycleBridge gating", () => {
  test("absent descriptor: every op unavailable, zero transport calls", async () => {
    const { bridge, calls, } = okBridge();
    const results = await Promise.all([
      bridge.listModels(),
      bridge.listCatalog(),
      bridge.getFit(),
      bridge.getModelFit("llama-3",),
      bridge.listDownloads(),
      bridge.getDownload("job-1",),
    ],);

    for (const result of results) {
      expect(result.ok,).toBe(false,);
      if (!result.ok) {
        expect(result.reason,).toBe("unavailable",);
        expect(result.detail,).toContain("not advertised",);
      }
    }

    expect(calls,).toEqual([],);
  });

  test("flag false: fit and downloads unavailable with zero calls, inventory still reads", async () => {
    const { bridge, calls, } = okBridge(lifecycle({
      fit: false,
      downloads: { dryRun: false, resume: false, cancel: false, providers: [], },
    },),);

    expect((await bridge.getFit()).ok,).toBe(false,);
    expect((await bridge.getModelFit("llama-3",)).ok,).toBe(false,);
    expect((await bridge.listDownloads()).ok,).toBe(false,);
    expect((await bridge.getDownload("job-1",)).ok,).toBe(false,);
    expect(calls,).toEqual([],);

    expect(await bridge.listModels(),).toEqual({ ok: true, operation: "models", data: { seen: true, }, },);
    expect(await bridge.listCatalog(),).toEqual({ ok: true, operation: "catalog", data: { seen: true, }, },);
    expect(calls.map((call,) => call.url),).toEqual([
      `${BASE}${HONKBOX_MODELS_PATH}`,
      `${BASE}${HONKBOX_CATALOG_PATH}`,
    ],);
  });

  test("present and true: each op issues one GET with the exact plan path", async () => {
    const { bridge, calls, } = okBridge(lifecycle(),);
    await bridge.listModels();
    await bridge.listCatalog();
    await bridge.getFit();
    await bridge.getModelFit("org/model 1",);
    await bridge.listDownloads();
    await bridge.getDownload("job 1/x",);
    expect(calls,).toEqual([
      { url: `${BASE}${HONKBOX_MODELS_PATH}`, method: "GET", },
      { url: `${BASE}${HONKBOX_CATALOG_PATH}`, method: "GET", },
      { url: `${BASE}${HONKBOX_MODELS_FIT_PATH}`, method: "GET", },
      { url: `${BASE}/models/org%2Fmodel%201/fit`, method: "GET", },
      { url: `${BASE}${HONKBOX_DOWNLOADS_PATH}`, method: "GET", },
      { url: `${BASE}${HONKBOX_DOWNLOADS_PATH}/job%201%2Fx`, method: "GET", },
    ],);
  });

  test("blank slug/id, dot segments and blank base URL answer locally with zero calls", async () => {
    const { bridge, calls, } = okBridge(lifecycle(),);
    expect(await bridge.getModelFit("  ",),).toMatchObject({
      ok: false,
      reason: "unavailable",
      operation: "modelFit",
    },);

    expect(await bridge.getDownload("",),).toMatchObject({ ok: false, reason: "unavailable", operation: "download", },);

    for (const dot of [".", "..",]) {
      expect(await bridge.getModelFit(dot,),).toMatchObject({
        ok: false,
        reason: "unavailable",
        operation: "modelFit",
      },);

      expect(await bridge.getDownload(dot,),).toMatchObject({
        ok: false,
        reason: "unavailable",
        operation: "download",
      },);
    }

    expect(calls,).toEqual([],);

    const blank = stubTransport(() => Response.json({},));
    const unbased = createHonkboxModelLifecycleBridge({
      baseUrl: " ",
      capabilities: lifecycle(),
      fetchFn: blank.fetchFn,
    },);

    expect(await unbased.listModels(),).toMatchObject({ ok: false, reason: "invalid-base-url", },);
    expect(blank.calls,).toEqual([],);
  });

  test("top-level downloads capability opens download reads when model_lifecycle is absent", async () => {
    const transport = stubTransport(() => Response.json({ seen: true, },));
    const bridge = createHonkboxModelLifecycleBridge({
      baseUrl: BASE,
      capabilities: {
        downloads: {
          providers: [
            { provider: "hf", implemented: true, },
            { provider: "direct", implemented: false, },
          ],
        },
      },
      fetchFn: transport.fetchFn,
    },);

    expect(await bridge.listDownloads(),).toEqual({ ok: true, operation: "downloads", data: { seen: true, }, },);
    expect(await bridge.getDownload("job-1",),).toEqual({ ok: true, operation: "download", data: { seen: true, }, },);
    expect(transport.calls.map((call,) => call.url),).toEqual([
      `${BASE}${HONKBOX_DOWNLOADS_PATH}`,
      `${BASE}${HONKBOX_DOWNLOADS_PATH}/job-1`,
    ],);

    // model_lifecycle still absent -> other reads stay gated, no extra transport
    const before = transport.calls.length;
    for (
      const result of [
        await bridge.listModels(),
        await bridge.listCatalog(),
        await bridge.getFit(),
        await bridge.getModelFit("m",),
      ]
    ) {
      expect(result.ok,).toBe(false,);
      if (!result.ok) { expect(result.reason,).toBe("unavailable",); }
    }

    expect(transport.calls.length,).toBe(before,);
  });

  test("top-level downloads with no implemented provider stays gated", async () => {
    const transport = stubTransport(() => Response.json({ seen: true, },));
    const bridge = createHonkboxModelLifecycleBridge({
      baseUrl: BASE,
      capabilities: { downloads: { providers: [{ provider: "civitai", implemented: false, },], }, },
      fetchFn: transport.fetchFn,
    },);

    expect(await bridge.listDownloads(),).toMatchObject({ ok: false, reason: "unavailable", },);
    expect(await bridge.getDownload("job-1",),).toMatchObject({ ok: false, reason: "unavailable", },);
    expect(transport.calls,).toEqual([],);
  });
});

describe("createHonkboxModelLifecycleBridge transport failures", () => {
  test("HTTP error passes through with its status (401/403/503 stay distinct)", async () => {
    for (const status of [401, 403, 503,]) {
      const transport = stubTransport(() => new Response("no", { status, },));
      const bridge = createHonkboxModelLifecycleBridge({
        baseUrl: BASE,
        capabilities: lifecycle(),
        fetchFn: transport.fetchFn,
      },);

      expect(await bridge.getFit(),).toMatchObject({
        ok: false,
        reason: "http-error",
        httpStatus: status,
      },);
    }
  });

  test("transport throw passes through as unreachable, never throws", async () => {
    const transport = stubTransport(() => {
      throw new Error("ECONNREFUSED",);
    },);

    const bridge = createHonkboxModelLifecycleBridge({
      baseUrl: BASE,
      capabilities: lifecycle(),
      fetchFn: transport.fetchFn,
    },);

    const result = await bridge.listDownloads();
    expect(result,).toMatchObject({ ok: false, reason: "unreachable", },);
    if (!result.ok) { expect(result.detail,).toContain("ECONNREFUSED",); }
  });

  test("non-JSON 200 passes through as malformed-response", async () => {
    const transport = stubTransport(() =>
      new Response("not json", {
        status: 200,
        headers: { "content-type": "text/plain", },
      },)
    );

    const bridge = createHonkboxModelLifecycleBridge({
      baseUrl: BASE,
      capabilities: lifecycle(),
      fetchFn: transport.fetchFn,
    },);

    expect(await bridge.listModels(),).toMatchObject({ ok: false, reason: "malformed-response", },);
  });
});

describe("lifecycle mutators", () => {
  test("advertised mutators call their exact paths with the right verbs", async () => {
    const { bridge, calls, } = okBridge(lifecycle(),);
    expect(await bridge.refreshModels(),).toMatchObject({ ok: true, operation: "refreshModels", },);
    expect(await bridge.deleteModel("llm:qwen 2",),)
      .toMatchObject({ ok: true, operation: "deleteModel", },);

    expect(await bridge.unloadModel("qwen-2",),)
      .toMatchObject({ ok: true, operation: "unloadModel", },);

    expect(await bridge.refreshProvenance({ slugs: [" llm:a ", "",], missingOnly: false, },),)
      .toMatchObject({ ok: true, operation: "refreshProvenance", },);

    expect(calls,).toEqual([
      { url: `${BASE}/models/refresh`, method: "POST", body: undefined, },
      { url: `${BASE}/models/llm%3Aqwen%202`, method: "DELETE", body: undefined, },
      { url: `${BASE}/models/qwen-2/unload`, method: "POST", body: undefined, },
      {
        url: `${BASE}/catalog/provenance/refresh`,
        method: "POST",
        body: JSON.stringify({ slugs: ["llm:a",], missing_only: false, },),
      },
    ],);
  });

  test("absent descriptor: every mutator unavailable, zero transport", async () => {
    const { bridge, calls, } = okBridge();
    for (
      const result of [
        await bridge.refreshModels(),
        await bridge.deleteModel("qwen",),
        await bridge.unloadModel("qwen",),
        await bridge.refreshProvenance(),
      ]
    ) {
      expect(result,).toMatchObject({ ok: false, reason: "unavailable", },);
    }

    expect(calls,).toEqual([],);
  });

  test("a false flag refuses only its own mutator", async () => {
    const { bridge, calls, } = okBridge(lifecycle({ refresh: false, },),);
    expect(await bridge.refreshModels(),).toMatchObject({ ok: false, reason: "unavailable", },);
    expect(await bridge.refreshProvenance(),).toMatchObject({ ok: false, reason: "unavailable", },);
    expect(await bridge.deleteModel("qwen",),).toMatchObject({ ok: true, },);
    expect(calls,).toHaveLength(1,);
  });

  test("blank or dot-segment slugs are refused locally", async () => {
    const { bridge, calls, } = okBridge(lifecycle(),);
    expect(await bridge.deleteModel(" .. ",),).toMatchObject({ ok: false, reason: "unavailable", },);
    expect(await bridge.unloadModel("",),).toMatchObject({ ok: false, reason: "unavailable", },);
    expect(calls,).toEqual([],);
  });
});

describe("bridge surface", () => {
  test("exposes reads plus flag-gated mutators - no sharing/export path", async () => {
    const { bridge, calls, } = okBridge(lifecycle(),);
    expect(Object.keys(bridge,).sort(),).toEqual([
      "deleteModel",
      "getDownload",
      "getFit",
      "getModelFit",
      "listCatalog",
      "listDownloads",
      "listModels",
      "refreshModels",
      "refreshProvenance",
      "unloadModel",
    ],);

    for (
      const absentMethod of ["cancel", "create", "download", "export", "import", "load", "share",]
    ) {
      expect(absentMethod in bridge,).toBe(false,);
    }

    await bridge.refreshModels();
    expect(calls.map((call,) => call.method),).toEqual(["POST",],);
  });
});

describe("createHonkboxModelLifecycleBridge id segment guard", () => {
  const rejectedIds = ["..", ".", "",];

  test("hostile model slugs and download ids never transport", async () => {
    for (const bad of rejectedIds) {
      const { bridge, calls, } = okBridge(lifecycle(),);
      const fit = await bridge.getModelFit(bad,);
      const download = await bridge.getDownload(bad,);

      expect(fit,).toMatchObject({ ok: false, reason: "unavailable", },);
      expect(download,).toMatchObject({ ok: false, reason: "unavailable", },);
      expect(calls,).toEqual([],);
    }
  });

  test("slash-bearing slugs and ids stay single encoded segments", async () => {
    const { bridge, calls, } = okBridge(lifecycle(),);
    const fit = await bridge.getModelFit("a/b",);
    const download = await bridge.getDownload("a\\b",);

    expect(fit.ok,).toBeTrue();
    expect(download.ok,).toBeTrue();
    expect(calls.map((call,) => call.url),).toEqual([
      `${BASE}/models/a%2Fb/fit`,
      `${BASE}/downloads/a%5Cb`,
    ],);
  });

  test("a normal slug and id still build the expected paths", async () => {
    const { bridge, calls, } = okBridge(lifecycle(),);
    const fit = await bridge.getModelFit("llama-3",);
    const download = await bridge.getDownload("job-1",);

    expect(fit.ok,).toBeTrue();
    expect(download.ok,).toBeTrue();
    expect(calls.map((call,) => call.url),).toEqual([
      `${BASE}/models/llama-3/fit`,
      `${BASE}/downloads/job-1`,
    ],);
  });
});
