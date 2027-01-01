// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Plugin prompt section — runs registered prompt interceptors and appends
 * their contributions to the prompt.
 *
 * Interceptors are append-only by contract: they receive a read-only view of
 * the turn and return text, never the assembled messages. Each runs in
 * registration order with the same error isolation as the plugin event bus
 * (a throwing interceptor contributes nothing and generation proceeds).
 *
 * Template chats: `pluginPrompt` is a registered section identifier, so a
 * template can link it as a section identifier (and `{{pluginPrompt}}` is a
 * known identifier). Templates that never reference it get
 * {@link appendPluginPromptFallback}, which appends the contributions as one
 * trailing system message after rendering.
 */
import type { PromptContribution, } from "../../../../packages/plugins/src/plugins/types";
import { defaultTokenCount, } from "../../../generation/context-window-config";
import type { GenerationMessage, } from "../../../generation/gen-types-options";
import { getChildLogger, } from "../../../logger";
import { registry, } from "../../../plugins/registry";
import { wrapSection, } from "../../xml-utils";
import type { AssembleContext, AssembledPrompt, SectionBuilder, } from "../types";

/** Upper bound on one assembly's interceptor output: message count and characters. */
const MAX_CONTRIBUTIONS = 20;
const MAX_CONTRIBUTION_CHARS = 8000;

/**
 * Run every registered interceptor for this assembly in registration order.
 * @param ctx - shared assembly inputs
 * @returns wrapped messages; empty for a read-only assembly or no registrations
 */
export async function buildPluginPromptMessages(ctx: AssembleContext,): Promise<GenerationMessage[]> {
  if (ctx.params.readOnly) { return []; }

  const interceptors = registry.getAllPromptInterceptors();
  if (interceptors.length === 0) { return []; }

  const contributions: PromptContribution[] = [];
  for (const { plugin, interceptor, } of interceptors) {
    try {
      const result = await interceptor.handler({
        db: ctx.db,
        actorId: ctx.actor.id,
        chatId: ctx.chat.id,
        worldId: ctx.chat.world_id ?? null,
        userId: ctx.params.userId,
        task: ctx.task ?? null,
        parentMessageId: ctx.parentMessageId ?? null,
        readOnly: false,
      },);

      if (result === null || result === undefined) { continue; }
      if (Array.isArray(result,)) { contributions.push(...result,); }
      else { contributions.push(result,); }
    } catch (error) {
      // Same isolation as emitPluginEvent: one bad interceptor must not abort
      // generation.
      // ponytail: no per-interceptor timeout; only trusted core/local plugins
      // may register, so a hung handler is the same risk as a hung section.
      // Add a Promise.race timeout with the worker bridge when community
      // interceptors are allowed.
      getChildLogger("plugin-prompt",)?.warn("plugin prompt interceptor failed", {
        plugin,
        interceptor: interceptor.name,
        error: error instanceof Error ? error.message : String(error,),
      },);
    }
  }

  return toPromptMessages(contributions,);
}

/**
 * Normalize contributions into messages: strings become wrapped system
 * sections, objects keep their declared role. The total is capped so one
 * plugin cannot crowd out the rest of the prompt.
 * @param contributions - raw interceptor output in registration order
 * @returns the capped message list
 */
function toPromptMessages(contributions: PromptContribution[],): GenerationMessage[] {
  const messages: GenerationMessage[] = [];
  let chars = 0;
  for (const contribution of contributions) {
    if (messages.length >= MAX_CONTRIBUTIONS) { break; }
    const message = typeof contribution === "string"
      ? { role: "system" as const, content: wrapSection("plugin_prompt", contribution,), }
      : { role: contribution.role, content: contribution.content, };

    if (message.content.length === 0) { continue; }
    if (chars + message.content.length > MAX_CONTRIBUTION_CHARS) {
      getChildLogger("plugin-prompt",)?.warn("plugin prompt contributions truncated at cap", {
        maxChars: MAX_CONTRIBUTION_CHARS,
      },);

      break;
    }

    chars += message.content.length;
    messages.push(message,);
  }

  return messages;
}

/**
 * Funnel-lite for template chats: a template that never references
 * `pluginPrompt` would silently skip every interceptor, so append their output
 * as one trailing system message after rendering.
 *
 * Budget invariant: the template's drop pass already ran, so the appended
 * section is dropped (and reported in `compression`) instead of pushing the
 * prompt over `tokenBudget` — rank-3 lossy semantics, matching the section
 * path.
 * @param ctx - shared assembly inputs
 * @param assembled - template assembly result
 * @returns `assembled`, with the fallback message or drop accounting added
 */
export async function appendPluginPromptFallback(
  ctx: AssembleContext,
  assembled: AssembledPrompt,
): Promise<AssembledPrompt> {
  if (assembled.sections.some((section,) => section.name === pluginPromptSection.name && !section.dropped)) {
    return assembled;
  }

  const built = await buildPluginPromptMessages(ctx,);
  if (built.length === 0) { return assembled; }

  const content = built.map((message,) => message.content).join("\n\n",);
  const tokens = defaultTokenCount(content,);
  const report = { name: pluginPromptSection.name, chars: content.length, tokens, dropped: false, };
  const compression = assembled.compression ?? {
    droppedTokens: 0,
    droppedSections: [],
    compacted: false,
    compactedTokens: 0,
  };

  if (assembled.tokenCount + tokens > assembled.tokenBudget) {
    return {
      ...assembled,
      sections: [...assembled.sections, { ...report, dropped: true, },],
      compression: {
        ...compression,
        droppedTokens: compression.droppedTokens + tokens,
        droppedSections: [...compression.droppedSections, pluginPromptSection.name,],
      },
    };
  }

  return {
    ...assembled,
    messages: [...assembled.messages, { role: "system", content, },],
    tokenCount: assembled.tokenCount + tokens,
    sections: [...assembled.sections, report,],
    compression,
  };
}

export const pluginPromptSection: SectionBuilder = {
  name: "pluginPrompt",
  enabled: (ctx,) => !ctx.params.readOnly && registry.getAllPromptInterceptors().length > 0,
  build: (ctx,) => buildPluginPromptMessages(ctx,),
};
