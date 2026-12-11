// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** LLM-usage analytics route surface: window parsing + plugin identity. */
import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import { llmUsageRoutes, parseSinceWindow, } from "./telemetry-llm-usage";

describe("parseSinceWindow", () => {
  test("absent value defaults to the 24h window", () => {
    const before = Date.now() - 24 * 60 * 60 * 1000;
    const ms = parseSinceWindow(undefined,);
    expect(ms,).not.toBeNull();
    expect(ms!,).toBeGreaterThanOrEqual(before - 50,);
    expect(ms!,).toBeLessThanOrEqual(Date.now(),);
  });

  test("epoch-ms digits inside the 7d clamp pass through", () => {
    const now = Date.now();
    expect(parseSinceWindow(String(now,),),).toBe(now,);
    expect(parseSinceWindow("0",),).toBeNull();
  });

  test("duration strings resolve to absolute epochs, so short spans fail the 7d clamp", () => {
    // parseExpiryMs turns "1h" into an epoch near 1970 — outside the window.
    expect(parseSinceWindow("1h",),).toBeNull();
  });

  test("garbage and beyond-7d values are rejected", () => {
    expect(parseSinceWindow("not-a-window",),).toBeNull();
    expect(parseSinceWindow(String(Date.now() - 8 * 24 * 60 * 60 * 1000,),),).toBeNull();
  });
});

describe("llmUsageRoutes", () => {
  test("returns a named Elysia plugin", () => {
    // The plugin identity check never routes a request, so an empty database
    // handle is enough to construct it.
    const plugin = llmUsageRoutes({ database: {} as never, },);
    expect(plugin,).toBeInstanceOf(Elysia,);
    expect(plugin.config.name,).toBe("telemetry-llm-usage",);
  });
});
