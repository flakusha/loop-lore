// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * AUX Pipeline — Zero-shot effort/budget classification (TASK-0-shot-aux-classification).
 *
 * Pre-dispatch, a decision-model `choice` question asks which reasoning-effort
 * level (off/low/medium/high) the incoming turn requires, with per-level
 * criteria in the option text; an optional `score` question maps to a budget
 * band. Budget bands are fractions of the request's configured output-token
 * budget (maxTokens) applied to the llama.cpp `reasoning_budget` hard cap:
 * small = 0.25, medium = 0.5, large = 1.0.
 *
 * The classifier call is capped: the decision transport exposes neither an
 * effort field nor a token-cap field on its request options, so the only
 * enforceable cap is a hard short timeout ({@link EFFORT_CLASSIFIER_TIMEOUT_MS}),
 * which bounds the call's cost regardless of answer size. Any failure,
 * timeout, refusal or malformed answer resolves `null` and the caller keeps
 * its configured defaults silently.
 */
import type { Config, } from "../config/schema";
import type { GenerationMessage, } from "../generation/gen-types-options";
import {
  callDecisionModel,
  type DecisionCallOptions,
  type DecisionQuestion,
  type DecisionResponse,
} from "./decision-client";
import { findDecisionBaseUrl, } from "./decision-registry";

/** Reasoning-effort level the classifier can select. */
export type EffortLevel = "off" | "low" | "medium" | "high";

/** Budget band the optional score question maps to. */
export type BudgetBand = "small" | "medium" | "large";

/** Hard timeout for the classifier call itself, so it cannot recurse expensively. */
export const EFFORT_CLASSIFIER_TIMEOUT_MS = 1000;

/** Question id of the effort `choice` question. */
export const EFFORT_CHOICE_ID = "effort_level";

/** Question id of the budget `score` question. */
export const EFFORT_SCORE_ID = "effort_budget";

/** Budget band → fraction of the request's configured output-token budget. */
const BUDGET_BAND_FRACTIONS: Record<BudgetBand, number> = {
  small: 0.25,
  medium: 0.5,
  large: 1.0,
};

/** Valid classification outcome. `budgetBand` is null when the score answer is absent. */
export interface EffortClassification {
  readonly reasoningEffort: EffortLevel;
  readonly budgetBand: BudgetBand | null;
}

/** Wire vocabulary for the override: llama.cpp per-request `reasoning_effort` level names. */
export type WireEffortLevel = "none" | "low" | "medium" | "high";

/**
 * Translate a classifier level to the wire vocabulary: classifier "off"
 * maps to llama.cpp's per-request "none"; the other levels pass through unchanged.
 */
function wireEffort(level: EffortLevel,): WireEffortLevel {
  return level === "off" ? "none" : level;
}

/** reasoningEffort / reasoningBudget overrides to merge into the provider request. */
export interface EffortOverride {
  readonly reasoningEffort?: WireEffortLevel;
  readonly reasoningBudget?: number;
}

/** Build the effort `choice` + budget `score` questions with per-level criteria. */
function buildEffortQuestions(): DecisionQuestion[] {
  return [
    {
      id: EFFORT_CHOICE_ID,
      type: "choice",
      instructions: "Which reasoning-effort level does answering this turn require?",
      criteria: {
        off: "Greeting, chit-chat, or a one-word acknowledgement with no task",
        low: "Short factual answer or simple single-step reply",
        medium: "An ordinary role-play turn with scene continuity",
        high: "Multi-step reasoning, several characters to coordinate, long-form narration, or rules/arithmetic",
      },
    },
    {
      id: EFFORT_SCORE_ID,
      type: "score",
      instructions: "How much reasoning-budget headroom does the turn need relative to the output budget?",
      criteria: [
        "Small: minimal thinking, the answer is immediate",
        "Medium: ordinary thinking before the reply",
        "Large: extensive thinking across the whole output budget",
      ],
    },
  ];
}

/** Map a score answer (1-based over the 3 criteria) to a budget band. */
function bandFromScore(score: number,): BudgetBand | null {
  if (!Number.isInteger(score,) || score < 1 || score > 3) { return null; }
  const bands: readonly BudgetBand[] = ["small", "medium", "large",];
  return bands[score - 1] ?? null;
}

/**
 * Classify the effort (and optional budget band) for one turn via the injected
 * decision transport. The call itself carries a fixed short timeout so it can
 * never recurse expensively; every failure mode resolves `null`.
 * @param opts - Injectable transport call plus conversation context
 * @returns Classification, or null on refusal/failure/malformed answer
 */
export async function classifyEffort(opts: {
  call: (callOpts: DecisionCallOptions,) => Promise<DecisionResponse | null>;
  context: {
    /** Latest user-visible turn text the decision model classifies. */
    readonly lastUserMessage: string;
    /** Decision endpoint base URL (loopback only, enforced by the transport). */
    readonly baseUrl: string;
    /** Decision model id. */
    readonly model: string;
  };
},): Promise<EffortClassification | null> {
  try {
    const response = await opts.call({
      baseUrl: opts.context.baseUrl,
      model: opts.context.model,
      state: [{ role: "user", content: opts.context.lastUserMessage, },],
      questions: buildEffortQuestions(),
      timeoutMs: EFFORT_CLASSIFIER_TIMEOUT_MS,
    },);

    if (!response) { return null; }
    const choice = response.answers[EFFORT_CHOICE_ID];
    if (choice === undefined || choice.type !== "choice") { return null; }
    const level = choice.choice as EffortLevel;
    if (level !== "off" && level !== "low" && level !== "medium" && level !== "high") { return null; }
    const score = response.answers[EFFORT_SCORE_ID];
    const budgetBand = score !== undefined && score.type === "score" && score.score !== undefined
      ? bandFromScore(score.score,)
      : null;

    return { reasoningEffort: level, budgetBand, };
  } catch {
    return null;
  }
}

/** Latest user/character turn text, trimmed and capped for the classifier state. */
export function lastUserTurnText(messages: readonly GenerationMessage[],): string | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const m = messages[i];
    if (m === undefined) { continue; }
    if ((m.role === "user" || m.role === "character") && m.content.trim().length > 0) {
      return m.content.trim().slice(0, 2000,);
    }
  }

  return null;
}

/**
 * Resolve the effort/budget override for one dispatch, honoring precedence:
 * flag off → no call; an explicit per-request reasoningEffort wins → no call;
 * otherwise classify and map the band to a `reasoningBudget` fraction of
 * maxTokens. Null on any gap keeps the configured defaults silently.
 * @param opts - Config, conversation messages, resolved output budget, any
 *   explicit request effort, and an injectable transport (tests stub it)
 * @returns Override fields to spread into the provider request, or null
 */
export async function resolveEffortOverride(opts: {
  config: Config;
  messages: readonly GenerationMessage[];
  maxTokens?: number;
  requestedEffort?: string;
  call?: (callOpts: DecisionCallOptions,) => Promise<DecisionResponse | null>;
},): Promise<EffortOverride | null> {
  if (opts.config.generation?.effortClassifier?.enabled !== true) { return null; }
  if (opts.requestedEffort !== undefined) { return null; }
  const role = opts.config.generation?.modelRoles?.classifier;
  if (!role) { return null; }
  const baseUrl = findDecisionBaseUrl(opts.config, role.provider,);
  if (!baseUrl) { return null; }
  const lastUserMessage = lastUserTurnText(opts.messages,);
  if (lastUserMessage === null) { return null; }

  const classification = await classifyEffort({
    call: opts.call ?? callDecisionModel,
    context: { lastUserMessage, baseUrl, model: role.model, },
  },);

  if (!classification) { return null; }

  if (classification.budgetBand === null || opts.maxTokens === undefined || opts.maxTokens <= 0) {
    return { reasoningEffort: wireEffort(classification.reasoningEffort,), };
  }

  return {
    reasoningEffort: wireEffort(classification.reasoningEffort,),
    reasoningBudget: Math.max(1, Math.round(BUDGET_BAND_FRACTIONS[classification.budgetBand] * opts.maxTokens,),),
  };
}
