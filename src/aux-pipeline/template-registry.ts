// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * AUX Pipeline — Classification Task Registry
 *
 * One declarative descriptor per 0-shot classification / aux decision point,
 * keyed by `AuxTaskName`. Single source for:
 * - which prompt purpose resolves the default system prompt,
 * - whether the task prefers a configured classifier model (the former
 *   `CLASSIFIER_TASKS` set in runner.ts),
 * - the declared output label vocabulary (documentation + parse hints),
 * - per-task call overrides applied by `callAux` when the caller omits them.
 *
 * `Record<AuxTaskName, …>` is deliberate: a new `AuxTaskName` is a compile
 * error here until it gets a descriptor.
 */
import type { PromptPurpose, } from "../prompts/purposes";
import type { AuxTaskName, } from "./types";

/** Sampling/timeout overrides a task pins for its aux calls. */
export interface ClassificationCallOverrides {
  /** Per-call timeout in ms; undefined → `callAux` default (2000). */
  readonly timeoutMs?: number;
  /** Temperature; undefined → `callAux` default (0.0). */
  readonly temperature?: number;
  /** Max output tokens; undefined → `callAux` default (100). */
  readonly maxTokens?: number;
}

/** Declarative descriptor for one aux classification decision point. */
export interface ClassificationTaskDef {
  /** Decision-point id; keys the template-selection index. */
  readonly task: AuxTaskName;
  /**
   * Prompt-purpose key into `LLM_PROMPT_DEFAULTS` / `systemPrompts.<purpose>`.
   * `null` for tasks without a single fixed default: `prompt-improve` builds
   * its prompt per level (`promptImproveSystemPrompt`), and `message-action`
   * has no production caller yet (recorded dead slot).
   */
  readonly purpose: PromptPurpose | null;
  /** Declared output label vocabulary (documentation + parse validation hint). */
  readonly labels: readonly string[];
  /** Prefer the classifier model role, falling back to auxiliary. */
  readonly preferClassifier: boolean;
  /** Runner overrides applied when the caller does not pass explicit values. */
  readonly call: ClassificationCallOverrides;
}

/**
 * Factory keeping descriptor construction uniform (options-object convention).
 * @param def - the descriptor literal
 * @returns the same descriptor, typed as {@link ClassificationTaskDef}
 */
export function defineClassificationTask(
  def: ClassificationTaskDef,
): ClassificationTaskDef {
  return def;
}

/** Every aux decision point, keyed by task name. */
export const AUX_CLASSIFICATION_TASKS: Readonly<Record<AuxTaskName, ClassificationTaskDef>> = {
  transition: defineClassificationTask({
    task: "transition",
    purpose: "transition",
    labels: ["location_change", "context_cut", "description",],
    preferClassifier: true,
    call: {},
  },),
  intent: defineClassificationTask({
    task: "intent",
    purpose: "intent",
    labels: ["greeting", "question", "command", "roleplay", "narrative",],
    preferClassifier: true,
    call: {},
  },),
  memory: defineClassificationTask({
    task: "memory",
    purpose: "memory",
    labels: ["episodic", "semantic", "procedural",],
    preferClassifier: false,
    call: { maxTokens: 200, },
  },),
  nsfw: defineClassificationTask({
    task: "nsfw",
    purpose: "nsfw",
    labels: ["sfw", "nsfw_mild", "nsfw_moderate", "nsfw_intense", "nsfw_extreme",],
    preferClassifier: true,
    // Deterministic rating verdicts; small verdict JSON.
    call: { temperature: 0, maxTokens: 50, },
  },),
  moderation: defineClassificationTask({
    task: "moderation",
    purpose: "moderation",
    labels: ["severe", "moderate", "clean",],
    preferClassifier: true,
    // Deterministic severity verdicts; small verdict JSON.
    call: { temperature: 0, maxTokens: 50, },
  },),
  "gm-tool": defineClassificationTask({
    task: "gm-tool",
    purpose: "gmTool",
    labels: [
      "roll_dice",
      "check_stats",
      "generate_npc",
      "generate_item",
      "modify_world",
      "trigger_event",
      "summarize",
      "none",
    ],
    preferClassifier: true,
    call: {},
  },),
  "prompt-improve": defineClassificationTask({
    task: "prompt-improve",
    purpose: null, // per-level factory prompt (`promptImproveSystemPrompt`)
    labels: [],
    preferClassifier: false,
    call: { timeoutMs: 15_000, },
  },),
  "prompt-analysis": defineClassificationTask({
    task: "prompt-analysis",
    purpose: "promptAnalysis",
    labels: ["statement", "question", "action", "narration", "ooc",],
    preferClassifier: false,
    call: { timeoutMs: 15_000, },
  },),
  "injection-check": defineClassificationTask({
    task: "injection-check",
    purpose: "injectionCheck",
    labels: ["instruction_override", "role_hijack", "delimiter_smuggle", "exfiltration", "none",],
    preferClassifier: true,
    call: {},
  },),
  "message-action": defineClassificationTask({
    task: "message-action",
    purpose: null, // dead slot — no production caller (gm-tool wire-or-remove precedent)
    labels: [],
    preferClassifier: true,
    call: {},
  },),
  "chat-title": defineClassificationTask({
    task: "chat-title",
    purpose: "chatTitle",
    labels: [],
    preferClassifier: false,
    call: { maxTokens: 20, },
  },),
  "rag-ask": defineClassificationTask({
    task: "rag-ask",
    purpose: "ragAsk",
    labels: [],
    preferClassifier: false,
    call: { maxTokens: 500, },
  },),
  carriage: defineClassificationTask({
    task: "carriage",
    purpose: "carriage",
    labels: [],
    preferClassifier: false,
    // TOML ledger stays small; deterministic estimate.
    call: { maxTokens: 800, },
  },),
  adapt: defineClassificationTask({
    task: "adapt",
    // /adapt builds its system prompt inline (buildAdaptationPrompt) and
    // dispatches directly — no fixed default prompt to resolve.
    purpose: null,
    labels: [],
    preferClassifier: false,
    // Never routed through callAux; these document the command's direct
    // dispatch sampling and exec-log classification.
    call: { maxTokens: 512, temperature: 0.7, },
  },),
  "immersion-audit": defineClassificationTask({
    // Opt-in (default OFF) prose-level audit of the immersion gate's
    // deterministic verdict. The label vocabulary EXCLUDES hard-block: the
    // classifier may only downgrade severity, never upgrade (epic truth).
    task: "immersion-audit",
    purpose: null, // caller-built messages (actor claim + state snapshot context)
    labels: ["allow", "annotate", "soft-refuse",],
    preferClassifier: true,
    // Deterministic severity verdicts; one short label.
    call: { temperature: 0, maxTokens: 20, },
  },),
  "minimax-prompt": defineClassificationTask({
    task: "minimax-prompt",
    purpose: null, // caller-built messages pin the exact FL/REF heading grammar
    labels: [],
    preferClassifier: false,
    // Long structured rewrite (multi-heading, multi-shot), deterministic.
    call: { timeoutMs: 15_000, maxTokens: 2000, temperature: 0, },
  },),
  "context-compaction": defineClassificationTask({
    // Conversation fold for context-window compaction; the caller builds the
    // messages (summary instructions + the older window segments).
    task: "context-compaction",
    purpose: null,
    labels: [],
    preferClassifier: false,
    // Long input, one prose paragraph out; deterministic and generous.
    call: { timeoutMs: 15_000, maxTokens: 600, temperature: 0, },
  },),
  "image-prompt": defineClassificationTask({
    task: "image-prompt",
    purpose: null, // caller-built messages come from the image prompt templates
    labels: [],
    preferClassifier: false,
    // One short SD prompt rewrite; caller passes the profile token hint.
    call: { timeoutMs: 15_000, maxTokens: 400, temperature: 0.7, },
  },),
  "battle-summary": defineClassificationTask({
    task: "battle-summary",
    purpose: "summarize", // revives the dormant summarize default for post-battle prose
    labels: [],
    preferClassifier: false,
    // Bounded prose: short output, hard timeout so it never blocks the command.
    call: { timeoutMs: 1500, maxTokens: 200, temperature: 0.3, },
  },),
  "growth-assist": defineClassificationTask({
    task: "growth-assist",
    purpose: "summarize", // bounded proposal JSON from recent chat context
    labels: ["arc_stage_proposed", "observation", "trait_drifted",],
    preferClassifier: false,
    // Off the chat hot path; one small structured proposal.
    call: { timeoutMs: 10_000, maxTokens: 300, temperature: 0, },
  },),
};
