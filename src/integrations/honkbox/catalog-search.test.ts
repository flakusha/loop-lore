// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Slice 2b: catalog parsers shape-faithful; bridge gated on advertised sources. */
import { describe, expect, test, } from "bun:test";
import {
  type HonkboxCapabilities,
  parseHonkboxCapabilities,
} from "./capabilities";
import {
  createHonkboxCatalogSearchBridge,
  DEFAULT_HONKBOX_CATALOG_READ_TIMEOUT_MS,
  HONKBOX_CATALOG_DETAIL_PATH,
  HONKBOX_CATALOG_SEARCH_PATH,
  honkboxCatalogDetailPath,
  honkboxCatalogSearchPath,
  parseHonkboxCatalogDetail,
  parseHonkboxCatalogSearchResponse,
} from "./catalog-search";

const BASE = "http://honkbox.test/v1";
const SHA40 = "0123456789abcdef0123456789abcdef01234567";
const SHA256 = "a".repeat(64,);

const searchFixture = {
  source: "hf",
  query: "llama",
  results: [
    {
      source: "hf",
      model_id: "org/example-llama",
      kind: "text-generation",
      license: "apache-2.0",
      gated: false,
      downloads: 1234,
      likes: 56,
      last_modified: "2026-12-01T00:00:00.000Z",
    },
    {
      source: "hf",
      model_id: "org/no-files-model",
    },
  ],
  limit: 20,
  truncated: true,
};

const detailFixture = {
  source: "hf",
  model_id: "org/example-llama",
  name: "Example Llama",
  gated: true,
  files: [
    {
      path: "model-Q4_K_M.gguf",
      size_bytes: 4661224672,
      sha256: SHA256,
      quant: "Q4_K_M",
      download_ref: {
        source: "hf",
        repo: "org/example-llama",
        file: "model-Q4_K_M.gguf",
        revision: SHA40,
      },
    },
    {
      path: "orphan-no-ref.gguf",
    },
  ],
  provider_extras: { hf_downloads: "99", },
};

describe("parseHonkboxCatalogSearchResponse", () => {
  test("maps the wire page; absent optionals stay absent", () => {
    const parsed = parseHonkboxCatalogSearchResponse(searchFixture,);
    expect(parsed.ok,).toBe(true,);
    if (!parsed.ok) { return; }
    expect(parsed.data,).toEqual({
      source: "hf",
      query: "llama",
      limit: 20,
      truncated: true,
      results: [
        {
          source: "hf",
          modelId: "org/example-llama",
          kind: "text-generation",
          license: "apache-2.0",
          gated: false,
          downloads: 1234,
          likes: 56,
          lastModified: "2026-12-01T00:00:00.000Z",
          files: [],
          providerExtras: {},
        },
        {
          source: "hf",
          modelId: "org/no-files-model",
          files: [],
          providerExtras: {},
        },
      ],
    },);
  });

  test("non-object body fails; identity-less entries are skipped", () => {
    expect(parseHonkboxCatalogSearchResponse("nope",),).toEqual({
      ok: false,
      error: "catalog search response is not a JSON object",
    },);

    const parsed = parseHonkboxCatalogSearchResponse({
      ...searchFixture,
      results: [{ source: "hf", }, { model_id: "org/x", }, null, "junk",],
    },);

    expect(parsed.ok,).toBe(true,);
    if (parsed.ok) { expect(parsed.data.results,).toEqual([],); }
  });
});

describe("parseHonkboxCatalogDetail", () => {
  test("maps files + download_ref + provider extras, skips ref-less files", () => {
    const parsed = parseHonkboxCatalogDetail(detailFixture,);
    expect(parsed.ok,).toBe(true,);
    if (!parsed.ok) { return; }
    expect(parsed.data,).toEqual({
      source: "hf",
      modelId: "org/example-llama",
      name: "Example Llama",
      gated: true,
      files: [
        {
          path: "model-Q4_K_M.gguf",
          sizeBytes: 4661224672,
          sha256: SHA256,
          quant: "Q4_K_M",
          downloadRef: {
            source: "hf",
            repo: "org/example-llama",
            file: "model-Q4_K_M.gguf",
            revision: SHA40,
          },
        },
      ],
      providerExtras: { hf_downloads: "99", },
    },);
  });

  test("missing model identity is a parse error, never fabricated", () => {
    expect(parseHonkboxCatalogDetail({ source: "hf", },),).toMatchObject({ ok: false, },);
    expect(parseHonkboxCatalogDetail(null,),).toMatchObject({ ok: false, },);
  });
});

describe("capability parsing", () => {
  test("model_catalog_search sources parse; absent stays undefined", () => {
    const withSources = parseHonkboxCapabilities({
      api_version: "v1",
      model_catalog_search: { sources: ["hf",], },
    },);

    expect(withSources.ok,).toBe(true,);
    if (withSources.ok) {
      expect(withSources.capabilities.modelCatalogSearch,).toEqual({ sources: ["hf",], },);
    }

    const without = parseHonkboxCapabilities({ api_version: "v1", },);
    expect(without.ok,).toBe(true,);
    if (without.ok) {
      expect(without.capabilities.modelCatalogSearch,).toBeUndefined();
    }
  });
});

describe("path builders", () => {
  test("search path encodes q/source/limit", () => {
    expect(honkboxCatalogSearchPath("llama 3", { source: "hf", limit: 5, },),).toBe(
      `${HONKBOX_CATALOG_SEARCH_PATH}?q=llama+3&source=hf&limit=5`,
    );

    expect(honkboxCatalogSearchPath("x",),).toBe(`${HONKBOX_CATALOG_SEARCH_PATH}?q=x`,);
  });

  test("detail path keeps owner/name separators, encodes segments", () => {
    expect(honkboxCatalogDetailPath("hf", "org/my model",),).toBe(
      "/model-catalog/hf/org/my%20model",
    );
  });
});

interface RecordedCall {
  readonly url: string;
  readonly method: string | undefined;
}

/** Stub transport recording every call; `respond` shapes the reply. */
function stubTransport(respond: () => Response | Promise<Response>,) {
  const calls: RecordedCall[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit,) => {
    calls.push({ url: String(input,), method: init?.method, },);
    return await respond();
  }) as typeof fetch;

  return { calls, fetchFn, };
}

/** Capabilities advertising only the given catalog sources. */
function caps(
  sources: readonly string[],
): Pick<HonkboxCapabilities, "modelCatalogSearch"> {
  return { modelCatalogSearch: { sources, }, };
}

describe("createHonkboxCatalogSearchBridge gating", () => {
  test("absent capability: unavailable with zero transport calls", async () => {
    const transport = stubTransport(() => Response.json(searchFixture,));
    const bridge = createHonkboxCatalogSearchBridge({
      baseUrl: BASE,
      fetchFn: transport.fetchFn,
    },);

    const search = await bridge.searchCatalog("llama",);
    const detail = await bridge.getCatalogModel("hf", "org/example-llama",);
    for (const result of [search, detail,]) {
      expect(result.ok,).toBe(false,);
      if (!result.ok) {
        expect(result.reason,).toBe("unavailable",);
        expect(result.detail,).toContain("not advertised",);
      }
    }

    expect(transport.calls,).toEqual([],);
  });

  test("unadvertised source refused locally; advertised source reads parsed", async () => {
    const transport = stubTransport(() => Response.json(searchFixture,));
    const bridge = createHonkboxCatalogSearchBridge({
      baseUrl: BASE,
      capabilities: caps(["hf",],),
      fetchFn: transport.fetchFn,
    },);

    const refused = await bridge.searchCatalog("llama", { source: "civitai", },);
    expect(refused,).toMatchObject({ ok: false, reason: "unavailable", },);
    const refusedDetail = await bridge.getCatalogModel("civitai", "org/x",);
    expect(refusedDetail,).toMatchObject({ ok: false, reason: "unavailable", },);
    expect(transport.calls,).toEqual([],);

    const ok = await bridge.searchCatalog("llama", { source: "hf", limit: 20, },);
    expect(ok.ok,).toBe(true,);
    if (ok.ok) { expect(ok.data.results,).toHaveLength(2,); }
    expect(transport.calls,).toEqual([
      {
        url: `${BASE}${HONKBOX_CATALOG_SEARCH_PATH}?q=llama&source=hf&limit=20`,
        method: "GET",
      },
    ],);
  });

  test("detail reads one GET on the wildcard path and parses files", async () => {
    const transport = stubTransport(() => Response.json(detailFixture,));
    const bridge = createHonkboxCatalogSearchBridge({
      baseUrl: BASE,
      capabilities: caps(["hf",],),
      fetchFn: transport.fetchFn,
    },);

    const detail = await bridge.getCatalogModel("hf", "org/example-llama",);
    expect(detail.ok,).toBe(true,);
    expect(DEFAULT_HONKBOX_CATALOG_READ_TIMEOUT_MS,).toBeGreaterThan(0,);
    if (detail.ok) { expect(detail.data.files,).toHaveLength(1,); }
    expect(transport.calls,).toEqual([
      { url: `${BASE}${HONKBOX_CATALOG_DETAIL_PATH}/hf/org/example-llama`, method: "GET", },
    ],);

    expect(await bridge.getCatalogModel("hf", "../etc",),).toMatchObject({
      ok: false,
      reason: "unavailable",
    },);

    expect(await bridge.getCatalogModel("..", "org/x",),).toMatchObject({
      ok: false,
      reason: "unavailable",
    },);

    expect(transport.calls,).toHaveLength(1,);
  });

  test("blank query/id answer locally with zero calls", async () => {
    const transport = stubTransport(() => Response.json(searchFixture,));
    const bridge = createHonkboxCatalogSearchBridge({
      baseUrl: BASE,
      capabilities: caps(["hf",],),
      fetchFn: transport.fetchFn,
    },);

    expect(await bridge.searchCatalog("  ",),).toMatchObject({
      ok: false,
      reason: "unavailable",
      operation: "catalogSearch",
    },);

    expect(await bridge.getCatalogModel("hf", " ",),).toMatchObject({
      ok: false,
      reason: "unavailable",
      operation: "catalogDetail",
    },);

    expect(transport.calls,).toEqual([],);
  });

  test("HTTP 429 stays http-error; parse failure is malformed-response", async () => {
    const limited = stubTransport(() => new Response("slow down", { status: 429, },));
    const limitedBridge = createHonkboxCatalogSearchBridge({
      baseUrl: BASE,
      capabilities: caps(["hf",],),
      fetchFn: limited.fetchFn,
    },);

    expect(await limitedBridge.searchCatalog("llama",),).toMatchObject({
      ok: false,
      reason: "http-error",
      httpStatus: 429,
    },);

    const badBody = stubTransport(() => Response.json({ nope: true, },));
    const badBridge = createHonkboxCatalogSearchBridge({
      baseUrl: BASE,
      capabilities: caps(["hf",],),
      fetchFn: badBody.fetchFn,
    },);

    expect(await badBridge.getCatalogModel("hf", "org/x",),).toMatchObject({
      ok: false,
      reason: "malformed-response",
    },);
  });

  test("transport throw maps to unreachable, never throws", async () => {
    const transport = stubTransport(() => {
      throw new Error("ECONNREFUSED",);
    },);

    const bridge = createHonkboxCatalogSearchBridge({
      baseUrl: BASE,
      capabilities: caps(["hf",],),
      fetchFn: transport.fetchFn,
    },);

    const result = await bridge.searchCatalog("llama",);
    expect(result,).toMatchObject({ ok: false, reason: "unreachable", },);
    if (!result.ok) { expect(result.detail,).toContain("ECONNREFUSED",); }
  });
});
