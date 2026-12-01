// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared maxTokens clamp for every generation path that ships a sampling
 * budget to a provider.
 *
 * `maxTokens` asks for OUTPUT tokens: the provider reserves budget for it and
 * bills for what it emits, so an unbounded value (999999999) is a cost/DoS
 * vector. The clamp bounds it by what the model can actually produce
 * (`model_capabilities.max_output`) and, when the model is unknown to the
 * registry, by the largest output the repo's own capability catalog declares.
 *
 * One implementation, two call sites: the regular generate route
 * (generate-route/resolve-options.ts) and the provisioned-resource route
 * (resource-provider.ts).
 */

import type { Kysely, } from "kysely";
import { resolveModelCapabilities, } from "../admin/model-capabilities";
import type { DB, } from "../db/schema";

/**
 * Absolute ceiling for a requested maxTokens: the largest output the repo's
 * own capability catalog declares (src/seeding/model-capabilities.ts seeds
 * 128_000 output tokens for the codex/claude models).
 */
export const MAX_OUTPUT_TOKENS_CEILING = 128_000;

/**
 * Clamp a requested maxTokens to a ceiling.
 *
 * Non-positive, non-integer, and non-finite requests are dropped so the
 * provider falls back to its own default instead of receiving garbage — the
 * same accept rule the chat-settings boundary uses
 * (frontend/alpine/chat-settings/gm-config-tuning.ts).
 * @param requested - The requested output budget.
 * @param ceiling - The highest value the caller may receive.
 * @returns The clamped value, or undefined when there is nothing to send.
 */
export function clampMaxTokens(requested: number | undefined, ceiling: number,): number | undefined {
  if (requested === undefined) { return undefined; }
  if (!Number.isFinite(requested,) || !Number.isInteger(requested,) || requested <= 0) { return undefined; }
  return Math.min(requested, ceiling,);
}

/**
 * Clamp a requested maxTokens to the output ceiling of the model that will
 * actually run, falling back to {@link MAX_OUTPUT_TOKENS_CEILING} when the
 * model is unknown to the capability registry.
 * @param opts - Clamp inputs.
 * @param opts.requested - The requested output budget.
 * @param opts.db - Database handle for the capability lookup; null/undefined skips it.
 * @param opts.provider - Provider id (registry name).
 * @param opts.model - Model id as sent to the provider.
 * @returns The clamped value, or undefined when there is nothing to send.
 */
export async function clampMaxTokensToModelLimit(opts: {
  requested: number | undefined;
  db?: Kysely<DB> | null;
  provider?: string;
  model?: string;
},): Promise<number | undefined> {
  if (opts.requested === undefined) { return undefined; }
  return clampMaxTokens(opts.requested, await resolveMaxTokensCeiling(opts.db, opts.provider, opts.model,),);
}

/**
 * Effective output ceiling for a provider/model pair: the registry's
 * `max_output` when known, else the absolute ceiling.
 * @param db - Database handle for the capability lookup; null/undefined skips it.
 * @param provider - Provider id (registry name).
 * @param model - Model id as sent to the provider.
 * @returns The ceiling to clamp against.
 */
async function resolveMaxTokensCeiling(
  db: Kysely<DB> | null | undefined,
  provider: string | undefined,
  model: string | undefined,
): Promise<number> {
  if (!db || !provider || !model) { return MAX_OUTPUT_TOKENS_CEILING; }

  const capabilities = await resolveModelCapabilities(db, provider, model,);
  const maxOutput = capabilities?.maxOutput ?? null;
  if (maxOutput === null || maxOutput <= 0) { return MAX_OUTPUT_TOKENS_CEILING; }

  return Math.min(maxOutput, MAX_OUTPUT_TOKENS_CEILING,);
}
