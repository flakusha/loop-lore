// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /rewrite command — rewrite the last assistant message or given text.
 *
 * Registers the "rewrite" command. Routes to the LLM when a `complete` injection
 * is supplied with a style-specific system prompt; otherwise falls back to
 * local heuristics (filler removal, contraction expansion, capitalization).
 * @module assistant/commands/rewrite
 */

import { t, } from "elysia";
import { applyRewriteToMessage, type RewriteApplyError, } from "../../chat/service";
import { resolveProvider, } from "../../generation/providers/registry";
import type { GenerateRequest, } from "../../generation/providers/types";
import { msg, sys, } from "./i18n/system-message";
import {
  type CommandContext,
  type CommandResult,
  registerCommand,
  type SystemMessageParam,
} from "./registry";

/**
 * /rewrite valves: the style hint and the `--apply` write-back flag. The
 * dispatcher validates named args against this schema (unknown keys are
 * rejected) and fills the default style.
 */
const REWRITE_VALVES = t.Object({
  style: t.Optional(t.String({ default: "clear", description: "Rewrite style hint", },),),
  apply: t.Optional(t.String({ description: "Flag: apply the rewrite to the last assistant message", },),),
},);

/** Deps shape for /rewrite — matches `runCreateGeneration`'s `complete` signature. */
export interface RewriteDeps {
  complete?: (req: GenerateRequest,) => Promise<{ content: string }>;
  model?: string;
  /** Write-back for `--apply` — ownership + same-chat checked by the service. */
  apply?: (messageId: string, content: string,) => Promise<{ ok: true } | { ok: false; error: RewriteApplyError }>;
}

/**
 * Core `/rewrite` logic. Extractable so tests can inject a stub `complete`.
 * The production handler resolves a provider and passes the bound `complete`
 * here, mirroring `runCreateGeneration`.
 *
 * Style and `--apply` arrive through the valve-resolved `ctx.namedArgs`
 * (`/rewrite --style noir --apply`); free text arrives via
 * `ctx.positionalArgs` with the raw `args` list as fallback for direct
 * callers.
 * @param args - Raw argument tokens (fallback when no positional args)
 * @param ctx
 * @param deps
 * @returns void
 */
export async function runRewrite(
  args: string[],
  ctx: CommandContext,
  deps: RewriteDeps,
): Promise<CommandResult> {
  const named = ctx.namedArgs ?? {};
  const rest = ctx.positionalArgs ?? args;
  const applyRequested = named.apply !== undefined;
  const style = typeof named.style === "string" && named.style !== "" ? named.style : "clear";
  // A free-text regen direction (/regen custom <instruction>) arrives here as
  // a named arg. It overrides the style hint in the system prompt.
  const instruction = typeof named.instruction === "string" && named.instruction.trim() !== ""
    ? named.instruction.trim()
    : undefined;

  // The preview label must name the actual direction: a free-text instruction
  // is not a named style, so showing the default "clear" here would mislead.
  const labelText = instruction !== undefined ? "custom instruction" : style;
  const label: SystemMessageParam = instruction === undefined
    ? labelText
    : msg("assistant.rewrite.customLabel",);

  let targetId: string | undefined;

  let targetText: string | undefined;

  if (rest.length > 0) {
    targetText = rest.join(" ",);
  } else if (ctx.messages && ctx.messages.length > 0) {
    // Find last assistant/character message
    for (let i = ctx.messages.length - 1; i >= 0; i--) {
      const m = ctx.messages[i];
      if (m !== undefined && (m.role === "assistant" || m.role === "character")) {
        targetText = m.content;
        targetId = m.id;
        break;
      }
    }
  }

  if (!targetText) {
    return sys("assistant.rewrite.noText",);
  }

  const systemPrompt = instruction !== undefined
    ? `Rewrite the following text following this user instruction: ${instruction}\nPreserve the user's intent.`
    : `Rewrite the following text in ${style} style. Preserve meaning.`;

  let rewritten: string | undefined;
  if (deps.complete) {
    try {
      const result = await deps.complete({
        model: deps.model ?? "",
        messages: [
          { role: "system", content: systemPrompt, },
          { role: "user", content: targetText, },
        ],
        params: { maxTokens: 512, temperature: 0.7, },
      },);

      const content = result.content.trim();
      if (content) {
        rewritten = content;
      }
    } catch {
      // Fall through to local heuristic
    }
  }

  const fallback = rewritten === undefined;
  if (fallback && instruction !== undefined) {
    // Local heuristics ignore free-text direction — never silently apply a
    // rewrite that did not follow the user's instruction.
    return sys("assistant.rewrite.customUnavailable",);
  }

  const final = fallback ? rewriteText(targetText, style,) : (rewritten as string);
  if (applyRequested) {
    if (!targetId) {
      return sys("assistant.rewrite.nothingToApply",);
    }

    if (!deps.apply) {
      return sys("assistant.rewrite.noBackend",);
    }

    const applied = await deps.apply(targetId, final,);
    if (applied.ok) {
      return sys("assistant.rewrite.applied", { label, text: final, }, {
        actionPayload: {
          original: targetText,
          rewritten: final,
          style,
          applied: true,
          messageId: targetId,
          ...(fallback ? { fallback: true, } : {}),
        },
      },);
    }

    const reason = applied.error === "not_found"
      ? msg("assistant.rewrite.reasonNotFound",)
      : applied.error === "cross_chat"
      ? msg("assistant.rewrite.reasonCrossChat",)
      : applied.error === "invalid_payload"
      ? msg("assistant.rewrite.reasonInvalidPayload",)
      : msg("assistant.rewrite.reasonNotAuthor",);

    return sys("assistant.rewrite.cannotApply", { reason, },);
  }

  return sys("assistant.rewrite.result", {
    label,
    text: final,
    note: fallback ? msg("assistant.dispatch.fallbackNote",) : "",
  }, {
    actionPayload: {
      original: targetText,
      rewritten: final,
      style: labelText,
      ...(instruction !== undefined ? { instruction, } : {}),
      ...(fallback ? { fallback: true, } : {}),
    },
  },);
}

/**
 * Build the `--apply` write-back bound to this invocation's scope.
 * Returns undefined for anonymous contexts (no author to check).
 * @param ctx
 * @param db
 * @param config
 * @returns apply closure or undefined
 */
function buildApply(
  ctx: CommandContext,
  db: NonNullable<CommandContext["db"]>,
  config: NonNullable<CommandContext["config"]>,
): RewriteDeps["apply"] {
  const userId = ctx.userId;
  if (!userId) { return undefined; }
  return (messageId: string, content: string,) =>
    applyRewriteToMessage(db, {
      messageId,
      chatId: ctx.chatId,
      userId,
      userRole: null,
      content,
      config,
    },);
}

registerCommand("rewrite", async (args, ctx,): Promise<CommandResult> => {
  const { config, db, } = ctx;
  if (!db || !config) {
    return runRewrite(args, ctx, { complete: async () => ({ content: "", }), },);
  }

  try {
    const resolved = await resolveProvider({ config, userId: ctx.userId, db, },);
    return runRewrite(args, ctx, {
      complete: (req,) => resolved.provider.complete(req,),
      model: resolved.resolvedModel,
      apply: buildApply(ctx, db, config,),
    },);
  } catch {
    return runRewrite(args, ctx, { apply: buildApply(ctx, db, config,), },);
  }
}, { capabilities: ["write-chat", "network",], valves: REWRITE_VALVES, },);

/**
 * Local fallback: trim whitespace, style-based transforms, sentence punctuation.
 * @param text
 * @param style
 * @returns void
 */
function rewriteText(text: string, style: string,): string {
  let result = text.trim();

  // Remove excess whitespace
  result = result.replaceAll(/ {2,}/g, " ",);

  // Style-based transformations
  switch (style) {
    case "concise": {
      // Remove filler words
      result = result.replaceAll(/\b(just|very|really|quite|actually|basically|literally)\b/gi, "",);
      result = result.replaceAll(/\s{2,}/g, " ",);
      break;
    }

    case "dramatic": {
      // Emphasize with stronger punctuation
      result = result.replaceAll(/\.{2,}/g, "...",);
      // Capitalize key emotional words
      result = result.replaceAll(/\b(suddenly|never|always|forever|absolute)\b/gi, (w,) => w.toUpperCase(),);
      break;
    }

    case "formal": {
      // Expand contractions
      result = result
        .replaceAll(/\bdon't\b/gi, "do not",)
        .replaceAll(/\bcan't\b/gi, "cannot",)
        .replaceAll(/\bwon't\b/gi, "will not",)
        .replaceAll(/\bit's\b/gi, "it is",)
        .replaceAll(/\bi'm\b/gi, "I am",)
        .replaceAll(/\byou're\b/gi, "you are",)
        .replaceAll(/\bthey're\b/gi, "they are",);

      break;
    }

    default: {
      // "clear" — minimal changes, just cleanup
      break;
    }
  }

  // Ensure ends with sentence-ending punctuation
  if (result.length > 0 && !/[.!?…"]$/.test(result,)) {
    result += ".";
  }

  return result;
}

export { rewriteText, };
