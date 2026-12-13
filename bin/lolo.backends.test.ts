// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * CLI wiring: `lolo backends` forwards configured binary paths and the
 * ComfyUI base URL into the shared preflight resolver.
 */
import { describe, expect, mock, spyOn, test, } from "bun:test";

const preflightCalls: Record<string, unknown>[] = [];

mock.module("../src/services/backends", () => ({
  preflight: async (options: Record<string, unknown>,) => {
    preflightCalls.push(options,);
    return [{ id: "sqlite", status: "builtin", },];
  },
}),);

mock.module("../src/config/load", () => ({
  loadConfig: () => ({
    server: {},
    generation: {
      autoStart: {
        llamaCpp: { binaryPath: "/opt/llama-server", },
        sdCpp: { binaryPath: "/opt/sd-server", },
        llamaSwap: { binaryPath: "/opt/llama-swap", },
        honkbox: { binaryPath: "/opt/honkbox", },
        comfyui: { baseUrl: "http://127.0.0.1:9999", },
      },
    },
  }),
}),);

// Deferred so the mock.module seams above apply before lolo's imports resolve.
const { main, } = await import("./lolo");

describe("lolo backends preflight wiring", () => {
  test("forwards configured binaryPath values and comfyui baseUrl", async () => {
    process.exitCode = undefined;
    const writes: string[] = [];
    const writeSpy = spyOn(process.stdout, "write",).mockImplementation(
      ((text: string,) => {
        writes.push(text,);
        return true;
      }) as never,
    );

    try {
      await main(["backends", "--json",],);
    } finally {
      writeSpy.mockRestore();
      process.exitCode = undefined;
    }

    expect(preflightCalls.length,).toBe(1,);
    expect(preflightCalls[0]?.binaryPaths,).toEqual({
      "llama-server": "/opt/llama-server",
      "sd-server": "/opt/sd-server",
      "llama-swap": "/opt/llama-swap",
      honkbox: "/opt/honkbox",
    },);

    expect(preflightCalls[0]?.urls,).toEqual({ comfyui: "http://127.0.0.1:9999", },);
    expect(writes.join("",),).toContain("sqlite",);
  });
});
