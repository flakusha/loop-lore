// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { chmodSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { probeLlamaServerBinary, } from "./binary-probe";
import {
  discoverLlamaServerRouter,
  llamaServerModelLimits,
  type LlamaServerModelRecord,
} from "./discovery";

const dirs: string[] = [];
const servers: { stop: () => Promise<void> }[] = [];

function makeDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "llama-discovery-",),);
  dirs.push(dir,);
  return dir;
}

function makeScript(dir: string, name: string, source: string,): string {
  const path = join(dir, name,);
  writeFileSync(path, source, { encoding: "utf8", mode: 0o755, },);
  chmodSync(path, 0o755,);
  return path;
}

function startStub(handlers: Record<string, () => Response>,): { baseUrl: string; requests: string[] } {
  const requests: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch(req,) {
      const pathname = new URL(req.url,).pathname;
      requests.push(pathname,);
      const handler = handlers[pathname];
      return handler ? handler() : new Response("not found", { status: 404, },);
    },
  },);

  servers.push({
    stop: async () => {
      await server.stop(true,);
    },
  },);

  return { baseUrl: `http://127.0.0.1:${server.port}/v1`, requests, };
}

afterEach(async () => {
  for (const server of servers.splice(0,)) { await server.stop(); }
  for (const dir of dirs.splice(0,)) { rmSync(dir, { recursive: true, force: true, },); }
},);

describe("probeLlamaServerBinary", () => {
  test("reports version, device lines and cached preset lines", async () => {
    const dir = makeDir();
    const binary = makeScript(
      dir,
      "llama-server",
      `#!/bin/sh
case "$1" in
  --version)
    echo "version: 1234 (abcdef0)"
    echo "built with clang"
    ;;
  --list-devices)
    echo "Available devices:"
    echo "  CUDA0: Test GPU (16384 MiB, 15000 MiB free)"
    echo "  CPU: 8 threads"
    ;;
  --cache-list)
    echo "Models in cache:"
    echo "org/model:Q4_K_M"
    echo "org/other:Q8_0"
    ;;
esac
`,
    );

    const probe = await probeLlamaServerBinary(binary,);

    expect(probe,).toEqual({
      ok: true,
      binary,
      version: "version: 1234 (abcdef0)",
      devices: ["CUDA0: Test GPU (16384 MiB, 15000 MiB free)", "CPU: 8 threads",],
      presets: ["org/model:Q4_K_M", "org/other:Q8_0",],
    },);
  });

  test("reports a missing binary without throwing", async () => {
    const dir = makeDir();
    const probe = await probeLlamaServerBinary(join(dir, "missing-llama-server",),);

    expect(probe.ok,).toBe(false,);
    expect(probe.version,).toBeNull();
    expect(probe.devices,).toEqual([],);
    expect(probe.presets,).toEqual([],);
    expect(probe.detail,).toContain("ENOENT",);
  });

  test("bounds a hanging command and kills the child", async () => {
    const dir = makeDir();
    const binary = makeScript(
      dir,
      "llama-hang",
      `#!${process.execPath}\nsetTimeout(() => {}, 60_000);\n`,
    );

    const started = Date.now();

    const probe = await probeLlamaServerBinary(binary, { timeoutMs: 100, },);

    expect(Date.now() - started,).toBeLessThan(2_000,);
    expect(probe.version,).toBeNull();
    expect(probe.devices,).toEqual([],);
    expect(probe.presets,).toEqual([],);
  });
});

describe("discoverLlamaServerRouter", () => {
  test("reads /props at the origin root and /models under the /v1 base", async () => {
    const stub = startStub({
      "/props": () => Response.json({ role: "router", build_info: "b2134-abcdef0", },),
      "/v1/models": () =>
        Response.json({
          data: [
            {
              id: "org/model:Q4_K_M",
              source: "cache",
              status: { value: "unloaded", args: ["llama-server",], },
              architecture: { input_modalities: ["text", "image",], output_modalities: ["text",], },
              context_length: 8192,
              owned_by: "llamacpp",
              aliases: ["alias-one",],
              tags: ["chat",],
            },
            { source: "cache", },
            { id: "  ", },
            "nope",
          ],
        },),
    },);

    const result = await discoverLlamaServerRouter(stub.baseUrl,);

    expect(result,).toEqual({
      ok: true,
      info: {
        role: "router",
        buildInfo: "b2134-abcdef0",
        models: [{
          id: "org/model:Q4_K_M",
          source: "cache",
          status: "unloaded",
          architecture: { inputModalities: ["text", "image",], outputModalities: ["text",], },
          contextLength: 8192,
          ownedBy: "llamacpp",
          aliases: ["alias-one",],
          tags: ["chat",],
        },],
      },
    },);

    expect(stub.requests,).toEqual(["/props", "/v1/models",],);
  });

  test("rejects invalid base URLs", async () => {
    for (const baseUrl of ["", "   ", "not a url", "ftp://127.0.0.1:1/v1",]) {
      const result = await discoverLlamaServerRouter(baseUrl,);
      expect(result.ok,).toBe(false,);
      if (!result.ok) { expect(result.reason,).toBe("invalid-base-url",); }
    }
  });

  test("reports unreachable when nothing listens", async () => {
    const holder = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: () => new Response("ok",), },);
    const port = holder.port;
    await holder.stop(true,);

    const result = await discoverLlamaServerRouter(`http://127.0.0.1:${port}/v1`, { timeoutMs: 1_000, },);

    expect(result.ok,).toBe(false,);
    if (!result.ok) {
      expect(result.reason,).toBe("unreachable",);
      expect(result.httpStatus,).toBeUndefined();
    }
  });

  test("reports http-error for non-2xx props and models responses", async () => {
    const propsDown = startStub({ "/props": () => new Response("down", { status: 503, },), },);
    const propsResult = await discoverLlamaServerRouter(propsDown.baseUrl,);
    expect(propsResult.ok,).toBe(false,);
    if (!propsResult.ok) {
      expect(propsResult.reason,).toBe("http-error",);
      expect(propsResult.httpStatus,).toBe(503,);
    }

    const modelsDown = startStub({
      "/props": () => Response.json({ role: "router", },),
      "/v1/models": () => new Response("boom", { status: 500, },),
    },);

    const modelsResult = await discoverLlamaServerRouter(modelsDown.baseUrl,);
    expect(modelsResult.ok,).toBe(false,);
    if (!modelsResult.ok) {
      expect(modelsResult.reason,).toBe("http-error",);
      expect(modelsResult.httpStatus,).toBe(500,);
    }
  });

  test("reports malformed-response for non-object props and missing data array", async () => {
    const badProps = startStub({ "/props": () => Response.json(["not-object",],), },);
    const propsResult = await discoverLlamaServerRouter(badProps.baseUrl,);
    expect(propsResult.ok,).toBe(false,);
    if (!propsResult.ok) { expect(propsResult.reason,).toBe("malformed-response",); }

    const badModels = startStub({
      "/props": () => Response.json({ role: "router", },),
      "/v1/models": () => Response.json({ data: "not-an-array", },),
    },);

    const modelsResult = await discoverLlamaServerRouter(badModels.baseUrl,);
    expect(modelsResult.ok,).toBe(false,);
    if (!modelsResult.ok) { expect(modelsResult.reason,).toBe("malformed-response",); }
  });
});

describe("llamaServerModelLimits", () => {
  test("maps discovered context lengths and defaults missing ones to zero", () => {
    const models: LlamaServerModelRecord[] = [
      { id: "org/model-a:Q4_K_M", contextLength: 8192, },
      { id: "org/model-b:Q8_0", },
    ];

    expect(llamaServerModelLimits(models,),).toEqual({
      "org/model-a:Q4_K_M": { contextLimit: 8192, maxOutput: 0, },
      "org/model-b:Q8_0": { contextLimit: 0, maxOutput: 0, },
    },);
  });
});
