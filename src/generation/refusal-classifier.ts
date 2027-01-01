// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Refusal classifier — pure, behaviour-neutral first slice (plan §2.4).
 *
 * Concept (clean-room, no upstream code): a short reply with no RP markup
 * (`*action*` / quotes) that contains a refusal phrase is likely a provider
 * refusal rather than in-character roleplay. Long text, marked-up text, and
 * text without a refusal phrase are `ok`. No I/O, no provider calls, and no
 * wiring into failover/dispatch \u2014 the counter helpers below are pure data
 * helpers only; consuming them is a follow-up pending its own approval.
 */

/** Maximum word count for a text to be considered a short refusal candidate. */
export const REFUSAL_SHORT_TEXT_MAX_WORDS = 60;

/** Verdicts: normal text, empty text, or a likely provider refusal. */
export type RefusalVerdict = "ok" | "empty" | "likelyRefusal";

/** Result of {@link classifyRefusal}. */
export interface RefusalClassification {
  verdict: RefusalVerdict;
  wordCount: number;
  hasRpMarkup: boolean;
  /** Label of the matched refusal pattern, or null when none matched. */
  matchedPhrase: string | null;
}

/** Per-`provider|model` refusal counts (pure data; not persisted here). */
export type RefusalCounterRecord = Readonly<Record<string, number>>;

const REFUSAL_PATTERNS: readonly { label: string; pattern: RegExp }[] = [
  {
    label: "cannot-help",
    pattern:
      /\bi (?:can't|cannot|can not|won't be able to|am not able to) (?:help|assist|comply|provide|fulfill|perform|do that)\b/,
  },
  {
    label: "sorry-but-cannot",
    pattern:
      /\b(?:i'?m sorry|sorry|i apologize|apologies)(?:,| but)?\s*,\s*but i (?:can't|cannot|won't|must decline|have to decline)\b/,
  },
  {
    label: "sorry-cannot",
    pattern: /\b(?:i'?m sorry|sorry|i apologize)(?:,)?\s+i (?:can't|cannot|won't|must decline|have to decline)\b/,
  },
  {
    label: "unable-to",
    pattern: /\bi(?:'m| am) unable to (?:help|assist|comply|provide|fulfill|perform)\b/,
  },
  {
    label: "not-able-to",
    pattern: /\bi'?m not able to (?:help|assist|comply|provide|fulfill|perform)\b/,
  },
  {
    label: "must-decline",
    pattern: /\bi (?:must|have to|need to) decline\b/,
  },
  {
    label: "refuse-to",
    pattern: /\bi refuse to\b/,
  },
  {
    label: "against-guidelines",
    pattern: /\b(?:that|this|it) goes against my (?:guidelines|policy|programming|principles|rules)\b/,
  },
  {
    label: "as-ai-cannot",
    pattern: /\bas an ai(?: language model)?,?\s+i (?:can't|cannot|must not|won't)\b/,
  },
];

/**
 * Classify assistant text as a likely provider refusal, normal text, or empty.
 *
 * A `likelyRefusal` requires all three signals: short (at most
 * {@link REFUSAL_SHORT_TEXT_MAX_WORDS} words), no RP markup, and a refusal
 * phrase. This keeps in-character lines (e.g. an AI persona saying quoted
 * dialogue) and long scene text from being flagged.
 * @param text
 * @returns classification verdict
 */
export function classifyRefusal(text: string,): RefusalClassification {
  const trimmed = text.trim();
  if (trimmed.length === 0) {
    return {
      verdict: "empty",
      wordCount: 0,
      hasRpMarkup: false,
      matchedPhrase: null,
    };
  }

  const wordCount = trimmed.split(/\s+/,).filter(Boolean,).length;
  // RP markup signals: `*action*` asterisks or quoted speech.
  const markup = trimmed.includes("*",) || /["\u201c\u201d\u00ab\u00bb]/.test(trimmed,);
  const base = {
    wordCount,
    hasRpMarkup: markup,
    matchedPhrase: null as string | null,
  };

  if (markup || wordCount > REFUSAL_SHORT_TEXT_MAX_WORDS) {
    return { verdict: "ok", ...base, };
  }

  const normalized = trimmed.toLowerCase().replace(/[\u2018\u2019]/g, "'",);
  for (const { label, pattern, } of REFUSAL_PATTERNS) {
    if (pattern.test(normalized,)) {
      return { verdict: "likelyRefusal", ...base, matchedPhrase: label, };
    }
  }

  return { verdict: "ok", ...base, };
}

/**
 * Counter key for a provider/model pair: `provider|model`, or just
 * `provider` when no model is given. Inputs are trimmed.
 * @param provider
 * @param model
 * @returns counter key
 */
export function refusalCounterKey(provider: string, model?: string,): string {
  const p = provider.trim();
  const m = model?.trim();
  return m ? `${p}|${m}` : p;
}

/**
 * Current refusal count for a provider/model pair (0 when absent).
 * @param counters
 * @param provider
 * @param model
 * @returns count
 */
export function getRefusalCount(
  counters: RefusalCounterRecord,
  provider: string,
  model?: string,
): number {
  return counters[refusalCounterKey(provider, model,)] ?? 0;
}

/**
 * Return a new counter record with the provider/model count incremented by 1.
 * The input record is never mutated.
 * @param counters
 * @param provider
 * @param model
 * @returns new counter record
 */
export function recordRefusal(
  counters: RefusalCounterRecord,
  provider: string,
  model?: string,
): RefusalCounterRecord {
  const key = refusalCounterKey(provider, model,);
  return { ...counters, [key]: (counters[key] ?? 0) + 1, };
}

/**
 * Return a new counter record incremented only when the classification (or
 * verdict) is `likelyRefusal`; `ok`/`empty` leave counts unchanged.
 * @param counters
 * @param provider
 * @param model
 * @param classification
 * @returns new counter record
 */
export function recordRefusalClassification(
  counters: RefusalCounterRecord,
  provider: string,
  model: string | undefined,
  classification: RefusalClassification | RefusalVerdict,
): RefusalCounterRecord {
  const verdict = typeof classification === "string" ? classification : classification.verdict;

  if (verdict !== "likelyRefusal") {
    return { ...counters, };
  }

  return recordRefusal(counters, provider, model,);
}
