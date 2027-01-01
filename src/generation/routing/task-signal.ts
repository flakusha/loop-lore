// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Task signals — explicit classification of an LLM request.
 *
 * Every dispatch call site declares what kind of work it is doing so the
 * router can pick a model without asking one. Classification is a pure
 * local function: routing an LLM call by first making an LLM call would
 * deadlock (and cost money on every turn).
 *
 * `TaskType` is closed: one member per dispatch surface — the two chat-facing
 * generation routes, the AUX pipeline jobs (which reuse `AuxTaskName`
 * verbatim so a new AUX job is a compile error until it is classified), the
 * outbound ACP harness dispatch, and the background transports (embeddings,
 * rerank) — each with its own signal so a per-task routing rule can fire.
 */
import type { AuxTaskName, } from "../../aux-pipeline/types";
import type { HarnessTaskType, } from "../../harness/types";
import type { RoutingConstraints, } from "./routing-config";

/** Closed set of classified work classes. */
export type TaskType = "interactive-turn" | "auto-gen" | "harness" | AuxTaskName | "background" | "reranking";

/**
 * Declared class of harness work. Unlike `TaskType` (a dispatch surface), a
 * task class describes the work itself and drives tier-pool choice plus the
 * default-off free review/grading floor.
 */
export type HarnessTaskClass = "planning" | "design" | "review" | "grading" | "mechanical";

/** Capability names a signal can require of a candidate model. */
export type TaskCapability = "text" | "image" | "embeddings" | "rerank" | "streaming" | "tools" | "thinking";

/** Closed set of provider-ToS use classes a dispatch can require. */
export const TOS_USE_CLASSES = [
  "coding", // harness/programming turns, including repo tool use
  "chat", // interactive user<->model conversation
  "roleplay", // story mode, character chat, proactive continuation
  "assistant", // user-facing assistant commands / content features
  "image-generation", // image/video/audio generation
  "agentic-tool-use", // tool-calling loop; composes with another use
  "background-aux", // titles, tags, embeddings, rerank, moderation, memory, translation
] as const;

/** One provider-ToS use class; see {@link TOS_USE_CLASSES}. */
export type TosUseClass = (typeof TOS_USE_CLASSES)[number];

/** What the dispatcher knows about the request before it reaches a provider. */
export interface TaskSignal extends RoutingConstraints {
  taskType: TaskType;
  /** Prompt size in characters; compared against a candidate's `contextWindow`. */
  contextSize?: number;
  /** Rough token estimate for the whole exchange. */
  estimatedTokens?: number;
  /** Capabilities a candidate must have to be eligible. */
  requiresCapabilities?: TaskCapability[];
  /** Explicit ToS use classes; overrides {@link usesForTaskType}. */
  uses?: TosUseClass[];
  /** Higher = more important; higher priority may be routed to a stronger model. */
  priority?: number;
  /** Wall-clock budget for the call. */
  budgetMs?: number;
  /** Token budget for the call. */
  budgetTokens?: number;
}

/**
 * Dense-script ranges (~1 token/codepoint): CJK unified ext/Han,
 * Hangul (Jamo + syllables), Hiragana/Katakana, Bopomofo, fullwidth
 * forms, emoji/pictographs and misc symbols/dingbats. Surrogate pairs
 * in astral ranges count once per codepoint (iteration is by code
 * point, never UTF-16 unit).
 */
function isDenseCodePoint(cp: number,): boolean {
  return (
    (cp >= 0x1100 && cp <= 0x11ff) || /* Hangul Jamo */
    (cp >= 0x2300 && cp <= 0x27bf) || /* misc technical / symbols / dingbats */
    (cp >= 0x2e80 && cp <= 0x33ff) || /* CJK radicals..compat, kana, Hangul compat */
    (cp >= 0x3400 && cp <= 0x4dbf) || /* CJK ext A */
    (cp >= 0x4e00 && cp <= 0x9fff) || /* CJK unified */
    (cp >= 0xa960 && cp <= 0xa97f) || /* Hangul Jamo ext A */
    (cp >= 0xac00 && cp <= 0xd7af) || /* Hangul syllables */
    (cp >= 0xd7b0 && cp <= 0xd7ff) || /* Hangul Jamo ext B */
    (cp >= 0xf900 && cp <= 0xfaff) || /* CJK compat ideographs */
    (cp >= 0xfe30 && cp <= 0xfe6f) || /* CJK compat / small forms */
    (cp >= 0xff00 && cp <= 0xffef) || /* fullwidth / halfwidth */
    (cp >= 0x1f000 && cp <= 0x1faff) || /* emoji / pictographs */
    (cp >= 0x20000 && cp <= 0x2fa1f) || /* CJK ext B.. compat supplement */
    (cp >= 0x30000 && cp <= 0x3134f) /* CJK ext G/H */
  );
}

/**
 * Script-aware token estimate for a prompt, summed over message
 * contents. Per-codepoint bucket weights (in quarter tokens):
 * ASCII/whitespace/punctuation = 1 (~4 chars/token, as before),
 * other non-ASCII letters (Cyrillic, Arabic, Hebrew, Devanagari,
 * Greek, Latin extended, ...) = 2 (~2 chars/token), dense scripts
 * (see `isDenseCodePoint`: CJK/Hangul/Kana/Han, emoji/pictographs)
 * = 4 (~1 token/codepoint). Result is ceil(quarters / 4); empty
 * input is 0 and pure-ASCII input matches the old ceil(chars/4).
 * Honest only at a call site that already holds the prompt text;
 * the generate route passes the ASSEMBLED messages (system +
 * history + lore, post style/chat-format transforms), so its
 * estimate covers what is dispatched. Still an estimate; provider
 * 429s remain the backstop.
 * ponytail: per-script bucketing, not BPE - combining marks, ZWJ
 * emoji sequences and rare-char byte splits are approximated;
 * upgrade path is a real per-family tokenizer behind this same
 * seam if error misleads prognosis.
 * @param messages - prompt messages (content-only view)
 * @returns estimated tokens for the prompt
 */
export function estimateTokensForPrompt(messages: readonly { content: string }[],): number {
  let quarters = 0;
  for (const m of messages) {
    for (const ch of m.content) {
      const cp = ch.codePointAt(0,)!;
      quarters += cp < 0x80 ? 1 : isDenseCodePoint(cp,) ? 4 : 2;
    }
  }

  return Math.ceil(quarters / 4,);
}

/** User-facing chat turn (generate route). Latency-sensitive. */
export const INTERACTIVE_TURN: TaskSignal = Object.freeze({ taskType: "interactive-turn", },);

/** Proactive / continuation generation (auto-gen). */
export const AUTO_GEN: TaskSignal = Object.freeze({ taskType: "auto-gen", },);

/** Off the chat hot path: embeddings. */
export const BACKGROUND: TaskSignal = Object.freeze({ taskType: "background", },);

/** Dedicated cross-encoder rerank: off the chat hot path, own routing rule. */
export const RERANKING: TaskSignal = Object.freeze({
  taskType: "reranking",
  requiresCapabilities: ["rerank",] as TaskCapability[],
},);

/**
 * Map an AUX pipeline job to its signal. Each `AuxTaskName` doubles as a task
 * class, so the mapping is the identity — it exists to make the AUX
 * dispatch site state its class explicitly instead of sharing one blind
 * Auxiliary model.
 * @param task - AUX job name
 * @returns The signal for that job.
 */
export function toTaskSignal(task: AuxTaskName,): TaskSignal {
  return { taskType: task, };
}

/**
 * Default provider-ToS use classes for a dispatch surface.
 *
 * `agentic-tool-use` is composable: it is added to the surface use when the
 * dispatch advertises tool calling, and every returned use must pass.
 * `auto-gen` defaults to `chat`; story/character callers declare `roleplay`
 * through {@link TaskSignal.uses} because the signal does not carry the mode.
 * @param taskType - caller-declared task class
 * @param requiresCapabilities - capabilities the dispatch requires
 * @returns the use classes the dispatch must be eligible for
 */
export function usesForTaskType(
  taskType: TaskType,
  requiresCapabilities?: readonly TaskCapability[],
): TosUseClass[] {
  const tools = requiresCapabilities?.includes("tools",) === true;
  if (taskType === "harness") { return tools ? ["coding", "agentic-tool-use",] : ["coding",]; }
  if (taskType === "interactive-turn") { return tools ? ["chat", "agentic-tool-use",] : ["chat",]; }
  if (taskType === "auto-gen") { return ["chat",]; }
  // Embeddings/rerank are provider-API mechanics with no user-facing
  // surface; the ToS pool filter has always left them on the programming
  // side (no-op), so they keep classifying as `coding` here.
  if (taskType === "background" || taskType === "reranking") { return ["coding",]; }
  return ["background-aux",];
}

/**
 * Required use classes for a signal, honoring an explicit
 * {@link TaskSignal.uses} override.
 * @param signal - the dispatch signal
 * @returns the required use classes
 */
export function usesForSignal(signal: TaskSignal,): TosUseClass[] {
  return signal.uses ?? usesForTaskType(signal.taskType, signal.requiresCapabilities,);
}

/**
 * Map a routing task class onto the exec log's `HarnessTaskType` union.
 *
 * The two vocabularies are deliberately different: routing needs one class per
 * dispatch surface (so a new AUX job is classified individually), while the log
 * groups the AUX family into one rollup bucket. The final fall-through IS the
 * AUX family: `TaskType` is `interactive-turn | auto-gen | harness |
 * AuxTaskName | background | reranking`, so once the named members below
 * are excluded, TypeScript has narrowed the rest to `AuxTaskName`. No
 * hand-maintained name list to drift.
 * @param taskType - routing class
 * @returns The exec-log task type.
 */
export function toHarnessTaskType(taskType: TaskType,): HarnessTaskType {
  if (taskType === "interactive-turn") { return "chat"; }
  if (taskType === "auto-gen") { return "auto-gen"; }
  // An outbound ACP dispatch: its own bucket, distinct from the local
  // provider calls the other classes record.
  if (taskType === "harness") { return "harness"; }
  // embeddings uses the shared background transport; rerank has its own
  // signal but is still a memory-side operation in the exec log.
  if (taskType === "background" || taskType === "reranking") { return "memory"; }
  return "aux";
}
