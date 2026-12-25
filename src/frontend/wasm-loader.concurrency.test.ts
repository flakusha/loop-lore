// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Concurrency regression for the wasm loader: concurrent first callers must
 * share one in-flight fetch instead of each compiling a discarded module.
 */
import { afterAll, expect, mock, test, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../test-utils/isolate-only";

const host = globalThis as Record<string, unknown>;
const hadPreexisting = Object.prototype.hasOwnProperty.call(host, "__loopLoreWasm",);
const preexisting = host.__loopLoreWasm;
// Skip autoInit: its eager fetch would consume the first call under test.
host.__loopLoreWasm = null;

let fetches = 0;
let gate: Promise<void> | null = null;

if (ISOLATED) {
  mock.module("./fe-fetch", () => ({
    feFetch: async () => {
      fetches += 1;
      if (gate) { await gate; }
      return new Response("{}", { status: 404, },);
    },
    getCsrfToken: () => "",
  }),);
}

const { getWasmModule, } = await import("./wasm-loader");

afterAll(() => {
  if (hadPreexisting) { host.__loopLoreWasm = preexisting; }
  else { delete host.__loopLoreWasm; }
},);

describeOrSkip("getWasmModule — concurrent first load", () => {
  test("concurrent callers share one in-flight fetch", async () => {
    const signal = Promise.withResolvers<void>();
    gate = signal.promise;
    const before = fetches;

    const first = getWasmModule();
    const second = getWasmModule();
    const third = getWasmModule();

    expect(fetches - before,).toBe(1,);

    signal.resolve();
    expect(await first,).toBeNull();
    expect(await second,).toBeNull();
    expect(await third,).toBeNull();
    gate = null;
  });
},);
