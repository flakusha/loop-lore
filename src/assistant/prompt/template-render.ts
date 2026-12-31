// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 267

/**
 * LLM prompt-template rendering (FEAT-065-LLM).
 *
 * A template override replaces the hardcoded PROMPT_SECTIONS ordering with an
 * explicit section list. Sections either link a built-in section builder by
 * `identifier` (its built messages are spliced in) or carry static content
 * with {{variable}} substitution. Static content is authored by the template
 * owner and rendered verbatim — the same trust level as an actor's own
 * system_prompt; cross-user untrusted wrapping is NOT applied here.
 *
 * Token-budget trimming reuses dropOverBudgetSections with the template's
 * per-section priorities; ordering follows the template's section order
 * (system-role messages are still front-loaded by reorderPromptMessages).
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { defaultTokenCount, } from "../../generation/context-window-config";
import type { GenerationMessage, } from "../../generation/gen-types-options";
import { resolveTemplateDef, } from "../../generation/template-service";
import {
  type LlmTemplatePayload,
  type LlmTemplateSection,
  parseTemplatePayload,
} from "../../generation/template-types";
import { getChildLogger, } from "../../logger";
import { expandMacros, LEGACY_TEMPLATE_MACRO_OPTIONS, type MacroRegistry, } from "../macro/engine";
import { dropOverBudgetSections, reorderPromptMessages, trimHistoryToBudget, } from "../prompt-budget";
import { PROMPT_SECTIONS, } from "./registry";
import { cacheBandForSection, } from "./types";
import type { AssembleContext, AssembledPrompt, CompressionMetadata, PromptSectionReport, } from "./types";

/** Ticket variable name → built-in section builder name. */
const VARIABLE_ALIASES: Record<string, string> = {
  chatHistory: "chatHistory",
  loreEntries: "lore",
  memories: "memories",
  examples: "examples",
  postHistory: "postHistory",
  sceneSummary: "storyContext",
  systemPrompt: "system",
};

/**
 * Every identifier a template section may link to: registered builder names
 * plus the legacy variable aliases. An identifier outside this set renders as
 * static content and is warned about.
 */
const KNOWN_SECTION_IDENTIFIERS = new Set([
  ...PROMPT_SECTIONS.map((section,) => section.name),
  ...Object.keys(VARIABLE_ALIASES,),
  ...Object.values(VARIABLE_ALIASES,),
],);

/** Scalar variables available to static section content. */
interface ScalarVars {
  charName: string;
  charDescription: string;
  charPersonality: string;
  charScenario: string;
  userName: string;
  userDescription: string;
}

/**
 * Resolve a template override id and assemble from it.
 * @param db - Kysely database handle
 * @param ctx - Shared assembly context (actor/chat/params already resolved)
 * @param templateId - Template or preset id
 * @param userId - Requesting user (row ownership enforced)
 * @returns The assembled prompt, or null when the id does not resolve to an
 *   LLM template (unknown id, not owner, wrong modality, malformed payload).
 */
export async function assembleWithTemplate(
  db: Kysely<DB>,
  ctx: AssembleContext,
  templateId: string,
  userId: string,
): Promise<AssembledPrompt | null> {
  const def = await resolveTemplateDef(db, templateId, userId,);
  if (!def) { return null; }
  if (def.preset) {
    return assembleFromTemplate(ctx, { sections: def.preset.sections as LlmTemplateSection[], },);
  }

  if (def.row.modality !== "llm") { return null; }
  const payload = parseTemplatePayload(def.row.payload, "llm",);
  if (!payload || !Array.isArray((payload as LlmTemplatePayload).sections,)) { return null; }
  return assembleFromTemplate(ctx, payload as LlmTemplatePayload,);
}

function cacheBandForTemplateSection(section: LlmTemplateSection,): GenerationMessage["cacheBand"] {
  if (section.identifier) { return cacheBandForSection(section.identifier,); }
  let band: GenerationMessage["cacheBand"] = "stable";
  for (const [alias, builtinName,] of Object.entries(VARIABLE_ALIASES,)) {
    if (!section.content.includes(`{{${alias}}}`,)) { continue; }
    const builtinBand = cacheBandForSection(builtinName,);
    if (builtinBand === "volatile") { return "volatile"; }
    if (builtinBand === "conversation") { band = "conversation"; }
  }

  return band;
}

/**
 * Assemble the prompt from an LLM template payload.
 * @param ctx - Shared assembly context (actor/chat/params already resolved)
 * @param payload - Parsed template payload with ordered sections
 * @returns The assembled prompt, budget-trimmed and reordered.
 */
export async function assembleFromTemplate(
  ctx: AssembleContext,
  payload: LlmTemplatePayload,
): Promise<AssembledPrompt> {
  const active = payload.sections.filter((section,) => section.enabled);
  const needed = collectNeededBuiltins(active,);

  // Run only the built-in builders the template references.
  const builtin = new Map<string, GenerationMessage[]>();
  for (const section of PROMPT_SECTIONS) {
    if (!needed.has(section.name,)) { continue; }
    if (!section.enabled(ctx,)) { continue; }
    builtin.set(section.name, await section.build(ctx,),);
  }

  const scalars = await resolveScalarVars(ctx,);
  const messages: GenerationMessage[] = [];
  const sections: PromptSectionReport[] = [];
  const priorityByName = new Map<string, number>();
  let systemPrompt: string | undefined;

  for (const [i, section,] of active.entries()) {
    const name = section.identifier || `custom:${i}`;
    if (section.identifier && !KNOWN_SECTION_IDENTIFIERS.has(section.identifier,)) {
      getChildLogger("prompt-template",)?.warn(
        "Unknown template section identifier; rendering static content",
        { identifier: section.identifier, },
      );
    }

    let built: GenerationMessage[];
    if (section.identifier && builtin.has(section.identifier,)) {
      built = builtin.get(section.identifier,) ?? [];
    } else {
      const content = substituteVars(section.content, scalars, builtin,);
      built = [{ role: section.role, content, },];
    }

    for (const msg of built) {
      if (msg.role === "system" && systemPrompt === undefined) {
        systemPrompt = msg.content;
      }

      sections.push({
        name,
        chars: msg.content.length,
        tokens: defaultTokenCount(msg.content,),
        dropped: false,
      },);

      const cacheBand = cacheBandForTemplateSection(section,);
      messages.push({ ...msg, cacheBand, },);
      priorityByName.set(name, section.priority,);
    }
  }

  let totalTokens = 0;
  for (const s of sections) {
    if (!s.dropped) { totalTokens += s.tokens; }
  }

  const drops = applyTemplateBudgetDrops(sections, ctx.tokenBudget, totalTokens, priorityByName,);
  const trimmed = trimHistoryToBudget(messages, sections, drops.totalTokens, ctx.tokenBudget,);
  const compression: CompressionMetadata = {
    droppedTokens: drops.droppedTokens + trimmed.droppedTokens,
    droppedSections: [...drops.droppedSections, ...trimmed.droppedSections,],
    compacted: false,
    compactedTokens: 0,
    ...(trimmed.totalTokens > ctx.tokenBudget
      ? { overBudgetTokens: trimmed.totalTokens - ctx.tokenBudget, }
      : {}),
  };

  return {
    messages: reorderPromptMessages(messages, sections,),
    systemPrompt,
    tokenCount: trimmed.totalTokens,
    tokenBudget: ctx.tokenBudget,
    sections,
    compression,
    ...(ctx.injectables ? { injectables: ctx.injectables.report(), } : {}),
    ...(ctx.loreTrace?.length ? { loreTrace: ctx.loreTrace, } : {}),
  };
}

/**
 * Drop over-budget sections using the template's per-section priority map
 * and return the remaining token total plus drop accounting.
 * @param sections - Section reports mutated in place when dropped
 * @param tokenBudget - Maximum token budget
 * @param totalTokens - Total tokens before drops
 * @param priorityByName - Template priority map (higher drops first; 0 immune)
 * @returns Remaining tokens and drop accounting
 */
function applyTemplateBudgetDrops(
  sections: PromptSectionReport[],
  tokenBudget: number,
  totalTokens: number,
  priorityByName: ReadonlyMap<string, number>,
): { totalTokens: number; droppedTokens: number; droppedSections: string[] } {
  const droppedSections: string[] = [];
  if (totalTokens <= tokenBudget) {
    return { totalTokens, droppedTokens: 0, droppedSections, };
  }

  const remaining = dropOverBudgetSections(
    sections,
    tokenBudget,
    totalTokens,
    (reportName,) => priorityByName.get(reportName,) ?? 0,
  );

  for (const s of sections) {
    if (s.dropped) { droppedSections.push(s.name,); }
  }

  return {
    totalTokens: remaining,
    droppedTokens: totalTokens - remaining,
    droppedSections,
  };
}

/**
 * Collect the set of built-in section names a template needs: linked
 * identifiers plus any builtin referenced through {{variable}} aliases in
 * static content.
 * @param sections - Enabled template sections
 * @returns the needed builtin identifiers
 */
function collectNeededBuiltins(sections: LlmTemplatePayload["sections"],): Set<string> {
  const needed = new Set<string>();
  for (const section of sections) {
    if (section.identifier) { needed.add(section.identifier,); }
    for (const [alias, builtinName,] of Object.entries(VARIABLE_ALIASES,)) {
      if (section.content.includes(`{{${alias}}}`,)) { needed.add(builtinName,); }
    }
  }

  return needed;
}

/**
 * Substitute {{variables}} in static template content: scalars from the
 * actor/chat context, builtin section names and aliases as the joined text
 * of that section's built messages. The scan is delegated to the shared
 * macro engine with the LEGACY_TEMPLATE_MACRO_OPTIONS preset (values expand,
 * exact token names, no escape syntax) — unlike the pre-engine sweep, this
 * also makes replacement-pattern (`$&`) values safe.
 * @param content - Raw template content
 * @param scalars - Scalar variable map
 * @param builtin - Built section messages keyed by builder name
 * @returns the substituted content
 */
function substituteVars(
  content: string,
  scalars: ScalarVars,
  builtin: Map<string, GenerationMessage[]>,
): string {
  // ponytail: summary stays empty until the prompt lane threads CompactResult.summary pre-substitution (compactor runs post-assembly in prepare-generation); duplicate-recap suppression deferred with it.
  const registry: MacroRegistry = { ...scalars, summary: "", };
  for (const [alias, builtinName,] of Object.entries(VARIABLE_ALIASES,)) {
    const joined = (builtin.get(builtinName,) ?? [])
      .map((msg,) => msg.content).join("\n\n",);

    registry[alias] = joined;
    if (builtinName !== alias) { registry[builtinName] = joined; }
  }

  return expandMacros(content, registry, LEGACY_TEMPLATE_MACRO_OPTIONS,);
}

/**
 * Resolve scalar variables from the assembly context. The user persona
 * (when the user impersonates or selected one) feeds {{userName}} /
 * {{userDescription}}; unknown values stay empty strings.
 * @param ctx - Shared assembly context
 * @returns the scalar variable map (unknown values stay empty strings)
 */
async function resolveScalarVars(ctx: AssembleContext,): Promise<ScalarVars> {
  const vars: ScalarVars = {
    charName: ctx.actor.display_name ?? "",
    charDescription: ctx.actor.description ?? "",
    charPersonality: ctx.actor.personality ?? "",
    charScenario: ctx.actor.scenario ?? "",
    userName: "",
    userDescription: "",
  };

  const userId = ctx.params.userId;
  if (!userId) { return vars; }
  const participant = await ctx.db
    .selectFrom("chat_participants",)
    .select(["impersonate_actor_id", "persona_id",],)
    .where("chat_id", "=", ctx.params.chatId,)
    .where("actor_id", "=", userId,)
    .executeTakeFirst();

  if (!participant) { return vars; }

  if (participant.impersonate_actor_id) {
    const impersonated = await ctx.db.selectFrom("actors",)
      .select(["display_name", "description",],)
      .where("id", "=", participant.impersonate_actor_id,)
      .executeTakeFirst();

    vars.userName = impersonated?.display_name ?? "";
    vars.userDescription = impersonated?.description ?? "";
    return vars;
  }

  if (participant.persona_id) {
    const persona = await ctx.db.selectFrom("personas",)
      .select(["name", "description",],)
      .where("id", "=", participant.persona_id,)
      .executeTakeFirst();

    vars.userName = persona?.name ?? "";
    vars.userDescription = persona?.description ?? "";
  }

  return vars;
}
