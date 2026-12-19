// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Honkbox catalog discovery: all kinds stay selectable, failures are typed.
 * Each test owns a loopback server on an OS-assigned port — no global cache.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import {
  DEFAULT_HONKBOX_MODELS_TIMEOUT_MS,
  discoverHonkboxModels,
  HONKBOX_MODELS_PATH,
  honkboxModelLimits,
  type HonkboxModelRecord,
  honkboxModelRoleHints,
} from "./models";

const running: Bun.Server<never>[] = [];

/** Catalog path as the loopback stub sees it (`/v1` base + exported path). */
const catalogPath = `/v1${HONKBOX_MODELS_PATH}`;

/** Start a fresh loopback catalog stub; returns a `/v1`-inclusive base URL. */
function serving(handler: (req: Request,) => Response,): string {
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: handler,
  },);

  running.push(server,);
  return `http://127.0.0.1:${String(server.port,)}/v1`;
}

afterEach(() => {
  for (const server of running.splice(0,)) { server.stop(true,); }
},);

/** llm + sd + lora, one generic entry with defaults, one unusable entry. */
const catalog = {
  object: "list",
  data: [
    {
      id: "local-chat",
      slug: "llm:qwen2.5",
      kind: "llm",
      context_length: 32_768,
      max_output: 4_096,
    },
    { id: "sd-xl", slug: "comfy:sd-xl", kind: "sd", },
    { id: "detail-lora", slug: "comfy:detail", kind: "lora", },
    { id: "plain", },
    { slug: "no-id", kind: "llm", },
  ],
};

describe("discoverHonkboxModels", () => {
  test("requests the exported catalog path and returns every kind", async () => {
    const seen: { path?: string } = {};
    const baseUrl = serving((req,) => {
      seen.path = new URL(req.url,).pathname;

      return Response.json(catalog,);
    },);

    const result = await discoverHonkboxModels(baseUrl,);

    expect(seen.path,).toBe(catalogPath,);
    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }
    expect(result.models.map((m,) => m.kind),).toEqual(["llm", "sd", "lora", "unknown",],);
    expect(result.models[0],).toMatchObject({
      id: "local-chat",
      slug: "llm:qwen2.5",
      kind: "llm",
      contextLength: 32_768,
      maxOutput: 4_096,
    },);

    expect(result.models[3],).toMatchObject({ id: "plain", slug: "plain", kind: "unknown", },);
    expect(result.models.some((m,) => m.id === "no-id"),).toBe(false,);
  });

  test("maps discovered ids onto provider model limits", async () => {
    const baseUrl = serving(() => Response.json(catalog,));

    const result = await discoverHonkboxModels(baseUrl,);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }

    const limits = honkboxModelLimits(result.models,);
    expect(Object.keys(limits,),).toEqual(["local-chat", "sd-xl", "detail-lora", "plain",],);
    expect(limits["local-chat"],).toEqual({ contextLimit: 32_768, maxOutput: 4_096, },);
    expect(limits["plain"],).toEqual({ contextLimit: 0, maxOutput: 0, },);
  });

  test("keeps the limits map byte-identical for a catalog that carries modality", async () => {
    const withModality = {
      data: [
        {
          id: "local-chat",
          slug: "llm:qwen2.5",
          kind: "llm",
          context_length: 32_768,
          max_output: 4_096,
          modality: { input: ["text", "image",], output: ["text",], },
        },
        { id: "plain", },
      ],
    };

    const withoutModality = {
      data: [
        { id: "local-chat", slug: "llm:qwen2.5", kind: "llm", context_length: 32_768, max_output: 4_096, },
        { id: "plain", },
      ],
    };

    const withBase = serving(() => Response.json(withModality,));
    const withoutBase = serving(() => Response.json(withoutModality,));
    const withResult = await discoverHonkboxModels(withBase,);
    const withoutResult = await discoverHonkboxModels(withoutBase,);

    expect(withResult.ok,).toBe(true,);
    expect(withoutResult.ok,).toBe(true,);
    if (!withResult.ok || !withoutResult.ok) { return; }
    expect(honkboxModelLimits(withResult.models,),).toEqual(honkboxModelLimits(withoutResult.models,),);
    expect(JSON.stringify(honkboxModelLimits(withResult.models,),),).toBe(
      '{"local-chat":{"contextLimit":32768,"maxOutput":4096},"plain":{"contextLimit":0,"maxOutput":0}}',
    );
  });

  test("aborts a stalled catalog at the exported default timeout", async () => {
    const baseUrl = serving(() =>
      new Response(
        new ReadableStream<Uint8Array>({
          start() {
            // Never enqueue or close: response.text() blocks until the client's
            // default timeout aborts the request, so the stall is real.
          },
        },),
      )
    );

    const started = Date.now();
    const result = await discoverHonkboxModels(baseUrl,);
    const elapsed = Date.now() - started;

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.reason,).toBe("unreachable",);
    expect(elapsed,).toBeLessThan(DEFAULT_HONKBOX_MODELS_TIMEOUT_MS + 1_500,);
  });

  test("reports unreachable when nothing listens", async () => {
    const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("{}",), },);
    const baseUrl = `http://127.0.0.1:${String(server.port,)}/v1`;
    server.stop(true,);

    const result = await discoverHonkboxModels(baseUrl,);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.reason,).toBe("unreachable",);
  });

  test("reports non-2xx as http-error with status", async () => {
    const baseUrl = serving(() => new Response("busy", { status: 503, },));

    const result = await discoverHonkboxModels(baseUrl,);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.reason,).toBe("http-error",);
    expect(result.httpStatus,).toBe(503,);
  });

  test("reports malformed payload as malformed-response", async () => {
    const baseUrl = serving(() => Response.json({ data: "not-an-array", },));

    const result = await discoverHonkboxModels(baseUrl,);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.reason,).toBe("malformed-response",);
  });

  test("sends the bearer credential when one is configured", async () => {
    const seen: { authorization?: string | null } = {};
    const baseUrl = serving((req,) => {
      seen.authorization = req.headers.get("authorization",);

      return Response.json({ data: [], },);
    },);

    const result = await discoverHonkboxModels(baseUrl, "secret-key",);

    expect(result.ok,).toBe(true,);
    expect(seen.authorization,).toBe("Bearer secret-key",);
  });

  test("rejects blank base URL without a request", async () => {
    const result = await discoverHonkboxModels("  ",);

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.reason,).toBe("invalid-base-url",);
  });
});

describe("nested model modality", () => {
  /** Discover one entry built from the given raw catalog entry. */
  async function discoverOne(entry: Record<string, unknown>,): Promise<Record<string, unknown> | undefined> {
    const baseUrl = serving(() => Response.json({ data: [entry,], },));
    const result = await discoverHonkboxModels(baseUrl,);

    if (!result.ok) { return undefined; }
    return result.models[0] as Record<string, unknown> | undefined;
  }

  test("keeps input and output apart", async () => {
    const model = await discoverOne({
      id: "local-chat",
      kind: "llm",
      modality: { input: ["text", "image",], output: ["text",], },
    },);

    expect(model,).toBeDefined();
    expect(model?.["modality"],).toEqual({ input: ["text", "image",], output: ["text",], },);
  });

  test("leaves the unnamed side absent rather than empty", async () => {
    const model = await discoverOne({
      id: "local-chat",
      kind: "llm",
      modality: { input: ["image",], },
    },);

    const modality = model?.["modality"] as { input?: string[]; output?: string[] } | undefined;
    expect(modality?.input,).toEqual(["image",],);
    expect(modality?.output,).toBeUndefined();
    expect(Object.hasOwn(modality ?? {}, "output",),).toBe(false,);
  });

  test("keeps the modality absent when the document names none", async () => {
    const model = await discoverOne({ id: "local-chat", kind: "llm", },);

    expect(model,).toBeDefined();
    expect(Object.hasOwn(model ?? {}, "modality",),).toBe(false,);
  });

  test("degrades a malformed modality to absent", async () => {
    for (const modality of ["text", ["text",], 7, null, { input: "text", output: 3, }, { input: [], output: [], },]) {
      const model = await discoverOne({ id: "local-chat", kind: "llm", modality, },);

      expect(model,).toBeDefined();
      expect(Object.hasOwn(model ?? {}, "modality",),).toBe(false,);
    }
  });

  test("parses flat tool_calling and nested capabilities flags", async () => {
    const model = await discoverOne({
      id: "local-chat",
      kind: "llm",
      tool_calling: true,
      capabilities: { chat: true, tool_calling: true, vision: false, embeddings: false, },
    },);

    expect(model,).toBeDefined();
    expect(model?.["toolCalling"],).toBe(true,);
    expect(model?.["capabilities"],).toEqual({
      chat: true,
      toolCalling: true,
      vision: false,
      embeddings: false,
    },);
  });

  test("nested tool_calling fills the flat field when flat is absent", async () => {
    const model = await discoverOne({
      id: "local-chat",
      kind: "llm",
      capabilities: { tool_calling: true, },
    },);

    expect(model?.["toolCalling"],).toBe(true,);
  });

  test("false and absent tool_calling stay honest (no fabricated hint)", async () => {
    const off = await discoverOne({ id: "local-chat", kind: "llm", tool_calling: false, },);
    expect(off?.["toolCalling"],).toBe(false,);
    expect(Object.hasOwn(off ?? {}, "capabilities",),).toBe(false,);

    const absent = await discoverOne({ id: "local-chat", kind: "llm", },);
    expect(Object.hasOwn(absent ?? {}, "toolCalling",),).toBe(false,);
  });

  test("carries an unknown future modality kind through", async () => {
    const model = await discoverOne({
      id: "local-chat",
      kind: "llm",
      modality: { input: ["text", "hologram",], output: ["text",], },
    },);

    const modality = model?.["modality"] as { input?: string[] } | undefined;
    expect(modality?.input,).toEqual(["text", "hologram",],);
  });
});

describe("honkboxModelRoleHints", () => {
  const record = (overrides: Partial<HonkboxModelRecord>,): HonkboxModelRecord => ({
    id: "local-chat",
    slug: "llm:qwen",
    kind: "llm",
    ...overrides,
  } as HonkboxModelRecord);

  test("derives chat + vision + context from an llm record", () => {
    const hints = honkboxModelRoleHints(record({
      contextLength: 131_072,
      modality: { input: ["text", "image",], output: ["text",], },
    },),);

    expect(hints,).toEqual({ chat: true, vision: true, contextLength: 131_072, },);
  });

  test("does not flatten sides: image output yields no vision hint", () => {
    const hints = honkboxModelRoleHints(record({
      kind: "sd",
      modality: { input: ["text",], output: ["image",], },
    },),);

    expect(hints,).toEqual({},);
  });

  test("derives the tools hint only from toolCalling === true", () => {
    expect(honkboxModelRoleHints(record({ toolCalling: true, },),),).toEqual({ chat: true, tools: true, },);
    expect(honkboxModelRoleHints(record({ toolCalling: false, },),),).toEqual({ chat: true, },);
    expect(honkboxModelRoleHints(record({ kind: "sd", toolCalling: true, },),),).toEqual({ tools: true, },);
  });

  test("derives embeddings from the embedding kind only", () => {
    expect(honkboxModelRoleHints(record({ kind: "embedding", },),),).toEqual({ embeddings: true, },);
    expect(honkboxModelRoleHints(record({ kind: "embed", },),),).toEqual({},);
  });

  test("unknown kind and unnamed modality degrade to empty hints", () => {
    expect(honkboxModelRoleHints(record({ kind: "unknown", },),),).toEqual({},);
    expect(honkboxModelRoleHints(record({ modality: { input: ["audio",], }, },),),).toEqual({ chat: true, },);
  });

  test("malformed records produce empty hints and never throw", () => {
    const malformed = [
      null,
      undefined,
      "llm",
      record({ kind: 7 as never, },),
      record({ modality: { input: "image" as never, }, },),
      record({ contextLength: Number.NaN, },),
      record({ contextLength: -1, },),
    ];

    for (const model of malformed) {
      expect(() => honkboxModelRoleHints(model as HonkboxModelRecord,)).not.toThrow();
    }

    expect(honkboxModelRoleHints(null as never,),).toEqual({},);
    expect(honkboxModelRoleHints(record({ contextLength: Number.NaN, },),),).toEqual({ chat: true, },);
  });
});
