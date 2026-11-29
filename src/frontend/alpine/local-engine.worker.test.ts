// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * local-engine.worker.test.ts — worker message protocol against runtime
 * fixtures. Load/generate failures must post the `{ kind: "error", id,
 * message }` shape the main thread maps to LocalInferenceUnavailable;
 * success paths keep the existing `ready`/`generated` shapes.
 *
 * Resource contract (shared harness, see test-utils/worker-protocol.ts):
 * per-process mkdtemp fixture dir under the worktree's gitignored .tmp/,
 * removed per test; globalThis.postMessage/onmessage restored in afterAll;
 * dispatch through this file's own captured handler.
 */

import { describe, expect, test, } from "bun:test";
import { captureHandler, flushPosts, useWorkerProtocol, } from "../../test-utils/worker-protocol";

const { posted, fixtureDir, writeFixture, } = useWorkerProtocol("worker-fixtures-local-",);

// Dynamic import is deliberate: the worker registers globalThis.onmessage
// as an import side effect (module-loading boundary test).
await import("./local-engine.worker");
const send = captureHandler();

describe("local-engine.worker protocol", () => {
  test("a failing CDN import posts the model load error shape", async () => {
    send({ kind: "load", id: 1, model: "m", device: "wasm", dtype: "fp32", cdn: "/nonexistent/nope.mjs", },);
    await flushPosts(posted,);

    const error = posted.find((p,) => p.kind === "error");
    expect(error?.id,).toBe(1,);
    expect(error?.message,).toContain("model load failed:",);
  });

  test("a rejecting pipeline step posts the generation error shape after a ready load", async () => {
    const okCdn = await writeFixture(
      "ok-cdn.mjs",
      "export async function pipeline(_kind, _model, opts) {\n" +
        "  if (opts && opts.device === 'webgpu') { throw new Error('no webgpu'); }\n" +
        "  return async () => { throw new Error('boom'); };\n" +
        "}\n",
    );

    send({ kind: "load", id: 2, model: "m", device: "wasm", dtype: "fp32", cdn: okCdn, },);
    await flushPosts(posted,);
    expect(posted,).toContainEqual({ kind: "ready", id: 2, engine: "transformers-wasm", },);

    posted.length = 0;
    send({ kind: "generate", id: 3, input: "hi", maxTokens: 5, },);
    await flushPosts(posted,);

    const error = posted.find((p,) => p.kind === "error");
    expect(error?.id,).toBe(3,);
    expect(error?.message,).toBe("generation failed: boom",);
    expect(posted.some((p,) => p.kind === "generated"),).toBe(false,);
  });
});

// fixtureDir is part of the harness contract; keep the reference used.
void fixtureDir;
