// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { BaseProviderState, } from "./base";
import { makeHealthCheckDispatch, } from "./health-check";
import type { ModelInfo, } from "./types";

const state: BaseProviderState = {
  name: "test-provider",
  baseUrl: "https://provider.test",
  apiKey: "test-key",
  defaultModel: "m1",
  timeout: 5000,
  retries: 1,
  headers: {},
};

describe("makeHealthCheckDispatch", () => {
  test("reports ok with the first model id and non-negative latency", async () => {
    const dispatch = makeHealthCheckDispatch(async (): Promise<ModelInfo[]> => [{ id: "m1", }, { id: "m2", },]);
    const health = await dispatch(state,);
    expect(health.status,).toBe("ok",);
    expect(health.model,).toBe("m1",);
    expect(health.latencyMs,).toBeGreaterThanOrEqual(0,);
  });

  test("reports degraded with no model when the catalog is empty", async () => {
    const dispatch = makeHealthCheckDispatch(async (): Promise<ModelInfo[]> => []);
    const health = await dispatch(state,);
    expect(health.status,).toBe("degraded",);
    expect(health.model,).toBeUndefined();
    expect(health.latencyMs,).toBeGreaterThanOrEqual(0,);
  });

  test("reports down with the exact error message and non-negative latency", async () => {
    const dispatch = makeHealthCheckDispatch(async (): Promise<ModelInfo[]> => {
      throw new Error("catalog 503",);
    },);

    const health = await dispatch(state,);
    expect(health.status,).toBe("down",);
    expect(health.error,).toBe("catalog 503",);
    expect(health.latencyMs,).toBeGreaterThanOrEqual(0,);
  });

  test("forwards state to listModels", async () => {
    let received: BaseProviderState | undefined;
    const dispatch = makeHealthCheckDispatch(async (s: BaseProviderState,): Promise<ModelInfo[]> => {
      received = s;
      return [{ id: "m1", },];
    },);

    await dispatch(state,);
    expect(received,).toBe(state,);
  });
});
