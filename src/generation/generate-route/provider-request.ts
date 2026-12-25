// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Generation Route — provider request assembly.
 *
 * Builds the provider-request object from a resolved provider and
 * generation options. Extracted from handler.ts to keep that orchestrator
 * under the size gate.
 */

import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import type { ResolvedProvider, } from "../providers/registry";
import type { GenerateRequest as ProviderRequest, } from "../providers/types";
import type { GenerationMessage, } from "../types";
import { gatePluginToolsByRole, } from "./tool-gate";
import type { GenerateRequest, } from "./types";

/**
 * Assemble the provider request for a resolved provider.
 *
 * Plugin-tool gating: if the generating actor has a plugin agent role
 * assigned, expose only the tools that role declares; otherwise expose all
 * registered plugin tools (lookup is best-effort — failures default to all).
 * @param opts
 * @param opts.input
 * @param opts.resolved
 * @param opts.messages
 * @param opts.database
 * @param opts.abortSignal
 * @param opts.stream
 * @returns {Promise<GenerateRequest>}
 */
export async function buildProviderRequest(opts: {
  input: GenerateRequest;
  resolved: ResolvedProvider;
  messages: GenerationMessage[];
  database: Kysely<DB>;
  abortSignal: AbortSignal;
  stream: boolean;
},): Promise<ProviderRequest> {
  const { input, resolved, messages, database, abortSignal, stream, } = opts;

  let roleRow: { agent_role: string | null } | undefined;
  let lookupFailed = false;
  try {
    roleRow = await database
      .selectFrom("actors",)
      .select(["agent_role",],)
      .where("id", "=", input.actorId,)
      .executeTakeFirst();
  } catch {
    // A FAILED lookup is not the same as "this character has no persona" —
    // only the latter may widen the surface. Fail closed: no tools.
    lookupFailed = true;
  }

  // The actor's chat participant role decides `minRole` authorization. A miss or
  // a failure ranks lowest (guest) — it must never widen the tool surface.
  let participantRole: string | null = null;
  try {
    const participant = await database
      .selectFrom("chat_participants",)
      .select(["role_in_chat",],)
      .where("chat_id", "=", input.chatId,)
      .where("actor_id", "=", input.actorId,)
      .executeTakeFirst();

    participantRole = participant?.role_in_chat ?? null;
  } catch {
    participantRole = null;
  }

  const pluginTools = lookupFailed ? [] : gatePluginToolsByRole(roleRow?.agent_role ?? null, participantRole,);

  const tools = pluginTools.length > 0
    ? Array.from(pluginTools, (t,) => ({
      type: "function" as const,
      function: { name: t.name, description: t.description, parameters: t.parameters, },
    }),)
    : undefined;

  return {
    model: resolved.resolvedModel,
    messages,
    tools,
    apiKey: resolved.resolvedApiKey,
    resolveApiKey: resolved.resolveApiKey,
    ledgerUserId: resolved.userId,
    params: {
      stream,
      temperature: input.temperature,
      maxTokens: input.maxTokens,
      topP: input.topP,
      stop: input.stop,
      presencePenalty: input.presencePenalty,
      frequencyPenalty: input.frequencyPenalty,
      minP: input.minP,
      topK: input.topK,
      typicalP: input.typicalP,
      repeatPenalty: input.repeatPenalty,
      dryMultiplier: input.dryMultiplier,
      dryBase: input.dryBase,
      dryAllowedLength: input.dryAllowedLength,
      xtcProbability: input.xtcProbability,
      dynatempRange: input.dynatempRange,
      dynatempExponent: input.dynatempExponent,
      reasoningBudget: input.reasoningBudget,
      reasoningEffort: input.reasoningEffort,
      chatTemplateKwargs: input.chatTemplateKwargs,
      reasoningFormat: input.reasoningFormat,
      cachePrompt: input.cachePrompt,
      grammar: input.grammar,
      responseFormat: input.responseFormat,
    },
    signal: abortSignal,
  };
}
