// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

export function recallAtK(actual: string[], expected: string[], k: number,): number {
  if (expected.length === 0) { return 1; }

  const top = new Set(actual.slice(0, k,),);
  const hit = expected.filter((e,) => top.has(e,)).length;

  return hit / expected.length;
}

/** 1-based rank of the first relevant item, or null when none is present. */
export function firstRelevantRank(actual: string[], expected: string[],): number | null {
  const exp = new Set(expected,);
  for (let i = 0; i < actual.length; i++) {
    const item = actual[i];
    if (item !== undefined && exp.has(item,)) { return i + 1; }
  }

  return null;
}
export function mrr(actual: string[], expected: string[],): number {
  const rank = firstRelevantRank(actual, expected,);
  return rank === null ? 0 : 1 / rank;
}

export function hitAtK(actual: string[], expected: string[], k: number,): number {
  if (expected.length === 0 || k <= 0) { return 0; }
  const top = new Set(actual.slice(0, k,),);
  return expected.some((item,) => top.has(item,)) ? 1 : 0;
}

const TOKEN_PATTERN = /[\p{L}\p{N}]+/gu;
const SENTENCE_PATTERN = /[^.!?\n]+[.!?]?/gu;

function tokens(text: string,): string[] {
  return text.normalize("NFKC",).toLowerCase().match(TOKEN_PATTERN,) ?? [];
}

function lexicallySupported(sentence: string, contexts: string[],): boolean {
  const sentenceTokens = tokens(sentence,);
  if (sentenceTokens.length === 0) { return false; }
  const contextTokens = new Set(contexts.flatMap((context,) => tokens(context,)),);
  return sentenceTokens.every((token,) => contextTokens.has(token,));
}
const CONTENT_STOPWORDS = new Set([
  "a",
  "an",
  "and",
  "are",
  "as",
  "at",
  "be",
  "been",
  "being",
  "but",
  "by",
  "can",
  "could",
  "did",
  "do",
  "does",
  "for",
  "from",
  "had",
  "has",
  "have",
  "he",
  "her",
  "him",
  "his",
  "how",
  "i",
  "if",
  "in",
  "into",
  "is",
  "it",
  "its",
  "me",
  "my",
  "no",
  "not",
  "of",
  "on",
  "or",
  "our",
  "she",
  "should",
  "so",
  "than",
  "that",
  "the",
  "their",
  "them",
  "then",
  "there",
  "these",
  "they",
  "this",
  "those",
  "to",
  "too",
  "us",
  "was",
  "we",
  "were",
  "what",
  "when",
  "where",
  "which",
  "who",
  "whom",
  "why",
  "will",
  "with",
  "would",
  "you",
  "your",
],);

function contentTokens(text: string,): string[] {
  if (typeof text !== "string") { return []; }
  const tokens = text.normalize("NFKC",).toLowerCase().match(TOKEN_PATTERN,);
  if (!tokens) { return []; }
  return tokens.filter((token,) => !CONTENT_STOPWORDS.has(token,));
}

/**
 * Groundedness: share of answer sentences fully supported by the contexts.
 * Deterministic lexical proxy by default; empty answer or no usable
 * sentences scores 0.
 * @param answer - generated answer text
 * @param contexts - retrieved context passages
 * @param options - optional sentence judge (default: every content token appears in the contexts)
 * @returns fraction in [0, 1]
 */
export function faithfulness(
  answer: string,
  contexts: string[],
  options: FaithfulnessOptions = {},
): number {
  const isSupported = options.isSupported ?? lexicallySupported;
  const sentences = (answer.match(SENTENCE_PATTERN,) ?? [])
    .map((sentence,) => sentence.trim())
    .filter((sentence,) => tokens(sentence,).length > 0);

  if (sentences.length === 0) { return 0; }
  return sentences.filter((sentence,) => isSupported(sentence, contexts,)).length / sentences.length;
}

function lexicalRelevance(answer: string, query: string,): number {
  const queryTokens = new Set(tokens(query,),);
  if (queryTokens.size === 0) { return 0; }
  const answerTokens = new Set(tokens(answer,),);
  let hit = 0;
  for (const token of queryTokens) { if (answerTokens.has(token,)) { hit++; } }
  return hit / queryTokens.size;
}

/**
 * Answer relevance: share of query terms the answer covers. Deterministic
 * lexical proxy by default; empty answer or query scores 0.
 * @param answer - generated answer text
 * @param query - user question
 * @param options - optional relevance judge (default: query-token recall in the answer)
 * @returns fraction in [0, 1]
 */
export function answerRelevance(
  answer: string,
  query: string,
  options: AnswerRelevanceOptions = {},
): number {
  if (answer.trim() === "" || query.trim() === "") { return 0; }
  const score = options.score ?? lexicalRelevance;
  const value = score(answer, query,);
  if (!Number.isFinite(value,)) { return 0; }
  return Math.min(1, Math.max(0, value,),);
}

export function ndcgAtK(
  actual: string[],
  grades: Record<string, number>,
  k: number,
): number {
  const dcg = (items: string[],) =>
    items.slice(0, k,).reduce((acc, id, i,) => {
      const g = grades[id] ?? 0;
      return acc + (Math.pow(2, g,) - 1) / Math.log2(i + 2,);
    }, 0,);

  const ideal = Object.entries(grades,)
    .sort((a, b,) => b[1] - a[1])
    .map(([id,],) => id);

  const idcg = dcg(ideal,);
  if (idcg === 0) { return 0; }
  return dcg(actual,) / idcg;
}

export function precisionAtK(actual: string[], expected: string[], k: number,): number {
  const top = actual.slice(0, k,);
  if (top.length === 0) { return 0; }
  const exp = new Set(expected,);
  return top.filter((a,) => exp.has(a,)).length / top.length;
}

/**
 * Judge for one answer sentence against the retrieved contexts. The default
 * is lexical support; an AUX model can be injected here without making the
 * metric depend on one.
 */
export type SupportScorer = (sentence: string, contexts: string[],) => boolean;

/** Optional judges for {@link faithfulness}. */
export interface FaithfulnessOptions {
  isSupported?: SupportScorer;
}

/**
 * Judge answer relevance. The default is query-token recall; an AUX model can
 * be injected here without making the metric depend on one.
 */
export type RelevanceScorer = (answer: string, query: string,) => number;

/** Optional judges for {@link answerRelevance}. */
export interface AnswerRelevanceOptions {
  score?: RelevanceScorer;
}
export interface Citation {
  id: string;
}

export function citationClickThrough(citations: Citation[], clicks: string[],): number {
  if (citations.length === 0) { return 0; }
  const clicked = new Set(clicks,);
  const hit = citations.filter((c,) => clicked.has(c.id,)).length;
  return hit / citations.length;
}
