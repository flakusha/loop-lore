// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Bounded transcript matching/excerpt primitives shared by source and imported search. */
import { redactText, } from "./redaction";
import type {
  ExternalTranscriptSourceKind,
  NormalizedExternalTranscript,
  NormalizedExternalTurn,
  TranscriptSearchHit,
  TranscriptSearchParams,
  TranscriptSearchResult,
} from "./types";

const REDACT = { redactSecrets: true, redactAbsoluteHomePaths: true, } as const;
const DEFAULT_LIMIT = 20;
export const MAX_LIMIT = 100;
export const MAX_HITS = 500;
const EXCERPT_CHARS = 240;

export interface SearchState {
  query: string;
  caseSensitive: boolean;
  limit: number;
  results: TranscriptSearchHit[];
  total: number;
  capped: boolean;
  scannedTurns: number;
}

/** Build one bounded, whitespace-collapsed, double-redacted excerpt around a match. */
export function boundedSearchExcerpt(
  text: string,
  query: string,
  caseSensitive = false,
  maxChars = EXCERPT_CHARS,
): string {
  const trimmedQuery = query.trim();
  const redactedFull = redactText(text, REDACT,);
  const haystack = caseSensitive ? redactedFull : redactedFull.toLowerCase();
  const needle = caseSensitive ? trimmedQuery : trimmedQuery.toLowerCase();
  const index = needle ? haystack.indexOf(needle,) : -1;
  const before = 80;
  const after = Math.max(120, maxChars - before - trimmedQuery.length,);
  const start = index >= 0 ? Math.max(0, index - before,) : 0;
  const end = index >= 0
    ? Math.min(redactedFull.length, index + trimmedQuery.length + after,)
    : Math.min(redactedFull.length, maxChars,);

  const raw = `${start > 0 ? "..." : ""}${redactedFull.slice(start, end,).replace(/\s+/g, " ",)}${
    end < redactedFull.length ? "..." : ""
  }`;

  const redacted = redactText(raw, REDACT,);
  return redacted.length > maxChars ? `${redacted.slice(0, maxChars - 3,)}...` : redacted;
}

function matchesQuery(text: string, query: string, caseSensitive: boolean,): boolean {
  if (!text) { return false; }
  if (caseSensitive) { return text.includes(query,); }
  return text.toLowerCase().includes(query.toLowerCase(),);
}

function fieldBindings(turn: NormalizedExternalTurn,): Array<{ field: TranscriptSearchHit["field"]; text: string }> {
  const fields: Array<{ field: TranscriptSearchHit["field"]; text: string }> = [
    { field: "text", text: turn.text, },
  ];

  for (const thinking of turn.thinking ?? []) {
    fields.push({ field: "thinking", text: thinking, },);
  }

  for (const call of turn.toolCalls ?? []) {
    fields.push({ field: "toolCall", text: `${call.name} ${call.arguments}`, },);
  }

  for (const result of turn.toolResults ?? []) {
    fields.push({ field: "toolResult", text: `${result.name ?? ""} ${result.content}`, },);
  }

  return fields;
}

export function searchTranscript(
  source: ExternalTranscriptSourceKind,
  scope: "sources" | "imported",
  locatorHash: string,
  meta: { sessionId?: string; label?: string; parentSession?: string; forkTrigger?: string },
  transcript: NormalizedExternalTranscript,
  state: SearchState,
): void {
  for (let turnIndex = 0; turnIndex < transcript.turns.length; turnIndex += 1) {
    if (state.capped) { return; }
    const turn = transcript.turns[turnIndex] as NormalizedExternalTurn;
    state.scannedTurns += 1;
    for (const binding of fieldBindings(turn,)) {
      if (!matchesQuery(binding.text, state.query, state.caseSensitive,)) { continue; }
      state.total += 1;
      if (state.results.length < state.limit) {
        const redactOpt = (value: string | undefined,) => value ? redactText(value, REDACT,) : undefined;
        state.results.push({
          source,
          scope,
          locatorHash,
          sessionId: meta.sessionId ?? transcript.source.sessionId,
          label: redactOpt(meta.label ?? transcript.source.label,),
          parentSession: redactOpt(meta.parentSession ?? transcript.source.parentSession,),
          forkTrigger: redactOpt(meta.forkTrigger ?? transcript.source.forkTrigger,),
          turnIndex,
          role: turn.rawType,
          timestamp: turn.timestamp,
          field: binding.field,
          excerpt: boundedSearchExcerpt(binding.text, state.query, state.caseSensitive,),
        },);
      }

      if (state.total >= MAX_HITS) {
        state.capped = true;
        return;
      }
    }
  }
}

export function normalizeQuery(params: TranscriptSearchParams,): string {
  const query = typeof params.query === "string" ? params.query.trim() : "";
  if (!query) { throw new Error("search query is required",); }
  if (query.length > 200) { throw new Error("search query is too long",); }
  return query;
}

export function newState(params: TranscriptSearchParams, query: string,): SearchState {
  const limit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(params.limit ?? DEFAULT_LIMIT,),),);
  return {
    query,
    caseSensitive: params.caseSensitive === true,
    limit,
    results: [],
    total: 0,
    capped: false,
    scannedTurns: 0,
  };
}

export function finalizeState(
  state: SearchState,
  scope: TranscriptSearchResult["scope"],
  scannedSessions: number,
): TranscriptSearchResult {
  return {
    scope,
    results: state.results,
    total: state.total,
    limit: state.limit,
    truncated: state.total > state.limit || state.capped,
    capped: state.capped,
    scannedSessions,
    scannedTurns: state.scannedTurns,
  };
}
