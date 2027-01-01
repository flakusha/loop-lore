// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// ── Shared provider health-check dispatcher ───────────────
//
// The HTTP providers share the same health probe: list the model catalog,
// report ok/degraded from its size, and map thrown errors to `down` with
// the elapsed latency.

import { asError, } from "../../utils";
import type { BaseProviderState, } from "./base";
import type { ModelInfo, } from "./types";

type HealthCheckResult = {
  status: "ok" | "degraded" | "down";
  model?: string;
  latencyMs?: number;
  error?: string;
};

/**
 * @param listModels
 * @returns {(state: S) => Promise<HealthCheckResult>}
 */
export function makeHealthCheckDispatch<S extends BaseProviderState,>(
  listModels: (state: S,) => Promise<ModelInfo[]>,
): (state: S,) => Promise<HealthCheckResult> {
  return async (state: S,): Promise<HealthCheckResult> => {
    const start = Date.now();
    try {
      const models = await listModels(state,);
      const latencyMs = Date.now() - start;
      return {
        status: models.length > 0 ? "ok" : "degraded",
        model: models[0]?.id,
        latencyMs,
      };
    } catch (error) {
      return {
        status: "down",
        error: asError(error,).message,
        latencyMs: Date.now() - start,
      };
    }
  };
}
