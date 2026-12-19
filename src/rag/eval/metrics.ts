// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

export function recallAtK(actual: string[], expected: string[], k: number,): number {
  if (expected.length === 0) { return 1; }

  const top = new Set(actual.slice(0, k,),);
  const hit = expected.filter((e,) => top.has(e,)).length;

  return hit / expected.length;
}

export function mrr(actual: string[], expected: string[],): number {
  const exp = new Set(expected,);
  for (let i = 0; i < actual.length; i++) {
    const item = actual[i];
    if (item !== undefined && exp.has(item,)) { return 1 / (i + 1); }
  }

  return 0;
}

export function hitAtK(actual: string[], expected: string[], k: number,): number {
  if (expected.length === 0 || k <= 0) { return 0; }
  const top = new Set(actual.slice(0, k,),);
  return expected.some((item,) => top.has(item,)) ? 1 : 0;
}

const TOKEN_PATTERN = /[\p{L}\p{N}]+/gu;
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
 * Deterministic groundedness proxy: share of answer content tokens that
 * appear in at least one context. Stopwords and punctuation are ignored.
 * Returns 0 for an empty answer or empty support.
 * @param answer - generated answer text
 * @param contexts - retrieved context strings
 * @returns score in [0, 1]
 */
export function faithfulness(answer: string, contexts: readonly string[],): number {
  const answerTokens = contentTokens(answer,);
  if (answerTokens.length === 0) { return 0; }
  const contextTokens = new Set<string>();
  for (const context of contexts) {
    for (const token of contentTokens(context,)) { contextTokens.add(token,); }
  }

  if (contextTokens.size === 0) { return 0; }
  let supported = 0;
  for (const token of answerTokens) {
    if (contextTokens.has(token,)) { supported += 1; }
  }

  return supported / answerTokens.length;
}

/**
 * Deterministic answer-relevance proxy: share of query content tokens that
 * appear in the answer. Stopwords and punctuation are ignored. Returns 0 when
 * either side has no content tokens.
 * @param answer - generated answer text
 * @param query - user question text
 * @returns score in [0, 1]
 */
export function answerRelevance(answer: string, query: string,): number {
  const queryTokens = new Set(contentTokens(query,),);
  if (queryTokens.size === 0) { return 0; }
  const answerTokens = new Set(contentTokens(answer,),);
  if (answerTokens.size === 0) { return 0; }
  let matched = 0;
  for (const token of queryTokens) {
    if (answerTokens.has(token,)) { matched += 1; }
  }

  return matched / queryTokens.size;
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

export interface Citation {
  id: string;
}

export function citationClickThrough(citations: Citation[], clicks: string[],): number {
  if (citations.length === 0) { return 0; }
  const clicked = new Set(clicks,);
  const hit = citations.filter((c,) => clicked.has(c.id,)).length;
  return hit / citations.length;
}
