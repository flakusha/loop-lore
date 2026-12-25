// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Harness-agnostic ACP adapter engine: the shared ACP wire surface —
 * initialize → session/new → session/prompt with `agent_message_chunk`
 * collection, model switching via `session/set_config_option` — implemented
 * exactly once. Each harness file subclasses {@link GenericAcpAdapter} and
 * supplies only its wire mapping: the model config-option id, optional
 * model-id translation, and an optional quota surface. Wire facts (vendored
 * ACP protocol, newline-delimited JSON-RPC 2.0 over stdio) are documented in
 * adapter-types.ts. The engine is split across the `acp-*.ts` slices; this
 * file is the public entry point and the flavor-overridable defaults.
 */

import { AcpPrompt, } from "./acp-prompt";
import { type HarnessAcpAdapter, type HarnessQuotaSurface, type HarnessUsageReport, } from "./adapter-types";

export { type ElicitationAnswer, type GenericAcpOptions, } from "./acp-base";
export { normalizePromptInput, resolveAdditionalDirectories, } from "./acp-content";

/**
 * One live ACP connection to a harness profile. All methods may reject with
 * {@link HarnessAcpError}; the caller records the failure with its breaker.
 */
export abstract class GenericAcpAdapter extends AcpPrompt implements HarnessAcpAdapter {
  /**
   * Wire model value → core-facing `provider/id` id. Default: verbatim.
   * @param wireModelId - advertised session/new option value
   */
  protected override toCoreModelId(wireModelId: string,): string {
    return wireModelId;
  }

  /**
   * Core-facing model id → wire value, inverse of {@link toCoreModelId}.
   * @param modelId - core-facing model id, as enumerateModels returned it
   */
  protected override toWireModelId(modelId: string,): string {
    return modelId;
  }

  /**
   * Quota reports when this harness publishes them; failures are swallowed
   * by fetchUsageReports (an absent or broken surface is normal, not fatal).
   */
  protected override async fetchQuotaReports(): Promise<HarnessUsageReport[] | null> {
    return null;
  }

  /**
   * ACP flavors have no requestable quota method (see HARNESS_QUOTA_SURFACES),
   * so the generic engine declares "none"; only omp's ext method overrides.
   */
  readonly quotaSurface: HarnessQuotaSurface = "none";

  /**
   * Advertised wire model values for the established session. Default: the
   * select configOption named by modelConfigId (stable ACP v1). Override for
   * non-standard surfaces — claude-agent-acp instead returns a `models`
   * session field (SessionModelState.availableModels[].modelId), which is
   * not a configOption at all.
   * @param session - established session state (id + session/new response)
   * @returns raw wire model values, unfiltered.
   */
  protected override advertisedModelIds(session: { sessionId: string; options: unknown },): string[] {
    const select = ((session.options as { configOptions?: unknown } | null)?.configOptions as
      | Array<{ id?: unknown; options?: Array<{ value?: unknown; options?: Array<{ value?: unknown }> }> }>
      | null)
      ?.find((o,) => o.id === this.modelConfigId);

    const entries = select?.options ?? [];
    const values: string[] = [];
    for (const entry of entries) {
      if (Array.isArray(entry.options,)) {
        for (const nested of entry.options) {
          values.push(String(nested.value ?? "",),);
        }

        continue;
      }

      values.push(String(entry.value ?? "",),);
    }

    return values;
  }

  /**
   * Apply a wire model value to the session. Default: session/set_config_option
   * (stable ACP v1). Override for extension methods — claude-agent-acp
   * switches via its `unstable_setSessionModel` ({sessionId, modelId})
   * extension instead.
   * @param sessionId - established session id
   * @param wireModelId - the translated wire model value
   * @throws {JsonRpcRequestError} when the harness rejects the call
   */
  protected override async applySessionModel(sessionId: string, wireModelId: string,): Promise<void> {
    await this.rpc!.request("session/set_config_option", {
      sessionId,
      configId: this.modelConfigId,
      value: wireModelId,
    },);
  }
}
