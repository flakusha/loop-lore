// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * wllama-engine.worker.test.ts — worker message protocol against runtime
 * fixtures. Load/generate failures must post the `{ kind: "error", id,
 * message }` shape the main thread maps to LocalInferenceUnavailable;
 * success paths keep the existing `ready`/`generated` shapes, and a throw
 * while a request is prepared posts the guarded `worker request failed:`
 * shape.
 *
 * Resource contract (shared harness, see test-utils/worker-protocol.ts):
 * per-process mkdtemp fixture dir under the worktree's gitignored .tmp/,
 * removed per test; globalThis.postMessage/onmessage restored in afterAll;
 * dispatch through this file's own captured handler.
 */

import { describe, expect, test as bunTest, } from "bun:test";
import { captureHandler, flushPosts, useWorkerProtocol, } from "../../test-utils/worker-protocol";

// Serial: tests share one worker handler + posted-message log — --concurrent interleaving breaks them.
const test = bunTest.serial;

const { posted, writeFixture, } = useWorkerProtocol("worker-fixtures-wllama-",);

// Dynamic import is deliberate: the worker registers globalThis.onmessage
// as an import side effect (module-loading boundary test).
await import("./wllama-engine.worker");
const send = captureHandler();

describe("wllama-engine.worker protocol", () => {
  test("a load without modelSource posts the model load error shape", async () => {
    send({ kind: "load", id: 1, model: "m", device: "wasm", cdn: "/nonexistent/nope.mjs", },);
    await flushPosts(posted,);

    const error = posted.find((p,) => p.kind === "error");
    expect(error?.id,).toBe(1,);
    expect(error?.message,).toBe("model load failed: wllama load needs a GGUF modelSource (repo + file)",);
  });

  test("a rejecting completion posts the generation error shape after a ready load", async () => {
    const okCdn = await writeFixture(
      "ok-cdn.mjs",
      "export class Wllama {\n" +
        "  async loadModelFromUrl() {}\n" +
        "  async exit() {}\n" +
        "  async createChatCompletion() { throw new Error('gguf boom'); }\n" +
        "}\n" +
        "export const LoggerWithoutDebug = class {};\n",
    );

    send({
      kind: "load",
      id: 2,
      model: "m",
      device: "wasm",
      cdn: okCdn,
      modelSource: { repo: "r", file: "f.gguf", },
      wasmUrl: "https://example.invalid/wasm",
    },);

    await flushPosts(posted,);
    expect(posted,).toContainEqual({ kind: "ready", id: 2, engine: "wllama-wasm", },);

    posted.length = 0;
    send({ kind: "generate", id: 3, input: "hi", maxTokens: 5, },);
    await flushPosts(posted,);

    const error = posted.find((p,) => p.kind === "error");
    expect(error?.id,).toBe(3,);
    expect(error?.message,).toBe("generation failed: gguf boom",);
    expect(posted.some((p,) => p.kind === "generated"),).toBe(false,);
  });

  test("a throw while the request is prepared posts the guarded error shape", async () => {
    posted.length = 0;
    // `toMessages` stringifies non-string/non-array inputs; a null-prototype
    // object makes that String() conversion throw (verified: Bun raises
    // "No default value") before the try/catch in the handler, exercising
    // the caller's guard. Main-thread payloads cannot be such objects —
    // structured clone yields ordinary objects — so this is direct-dispatch
    // only, which is exactly the new path the guard exists for.
    send({ kind: "generate", id: 4, input: Object.create(null,), maxTokens: 5, },);
    await flushPosts(posted,);

    const error = posted.find((p,) => p.kind === "error");
    expect(error?.id,).toBe(4,);
    expect(error?.message ?? "",).toMatch(/^worker request failed: /,);
  });

  test("unload posts unloaded and a later generate reports no loaded model", async () => {
    posted.length = 0;
    send({ kind: "unload", id: 5, },);
    await flushPosts(posted,);
    expect(posted,).toContainEqual({ kind: "unloaded", id: 5, },);

    posted.length = 0;
    send({ kind: "generate", id: 6, input: "hi", maxTokens: 1, },);
    await flushPosts(posted,);
    const error = posted.find((p,) => p.kind === "error");
    expect(error?.id,).toBe(6,);
    expect(error?.message,).toBe("no browser model loaded",);
  });
});
