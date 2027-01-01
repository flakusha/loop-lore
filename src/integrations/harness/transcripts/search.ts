// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Bounded, redacted search over configured and imported external transcripts. */
import { safeJsonParse, } from "../../../utils";
import { enabledTranscriptSources, getTranscriptAdapter, previewTranscript, requireEnabledSource, } from "./index";
import {
  finalizeState,
  MAX_HITS,
  MAX_LIMIT,
  newState,
  normalizeQuery,
  searchTranscript,
} from "./search-core";
import type {
  ExternalTranscriptSourceKind,
  ImportedTranscriptRow,
  NormalizedExternalTranscript,
  NormalizedExternalTurn,
  TranscriptSearchParams,
  TranscriptSearchResult,
} from "./types";

export { boundedSearchExcerpt, } from "./search-core";

const MAX_SESSIONS = 50;

type TranscriptsCfg = {
  enabled: boolean;
  maxBytes: number;
  maxTurns: number;
  sources: Array<{ kind: string; enabled: boolean; roots: string[] }>;
};

/** Search configured enabled sources (optionally one source/session) with hard bounds. */
export async function searchTranscripts(
  config: TranscriptsCfg | undefined,
  params: TranscriptSearchParams,
): Promise<TranscriptSearchResult> {
  const query = normalizeQuery(params,);
  const state = newState(params, query,);
  const kinds: ExternalTranscriptSourceKind[] = params.source
    ? [requireEnabledSource(config, params.source,).kind,]
    : enabledTranscriptSources(config,).map((s,) => s.kind);

  if (!config?.enabled) { throw new Error("harness transcripts are disabled",); }
  const maxSessions = Math.max(1, Math.min(MAX_SESSIONS, Math.floor(params.maxSessions ?? MAX_SESSIONS,),),);
  let scannedSessions = 0;
  let budgetHit = false;

  outer: for (const kind of kinds) {
    const source = requireEnabledSource(config, kind,);
    const adapter = getTranscriptAdapter(kind,);
    if (!adapter) { continue; }
    for (const root of source.roots) {
      let refs;
      try {
        refs = await adapter.listSessions(root, {
          maxBytes: source.maxBytes,
          maxTurns: source.maxTurns,
          limit: maxSessions,
        },);
      } catch {
        continue;
      }

      for (const ref of refs) {
        if (params.sessionId && ref.sessionId !== params.sessionId) { continue; }
        if (scannedSessions >= maxSessions) {
          budgetHit = true;
          break outer;
        }

        scannedSessions += 1;
        let transcript: NormalizedExternalTranscript;
        try {
          transcript = await previewTranscript(config, kind, ref,);
        } catch {
          continue;
        }

        searchTranscript(
          kind,
          "sources",
          ref.locatorHash,
          {
            sessionId: ref.sessionId,
            label: ref.label,
            parentSession: ref.parentSession,
            forkTrigger: ref.forkTrigger,
          },
          transcript,
          state,
        );

        if (state.capped) { break outer; }
      }
    }
  }

  const result = finalizeState(state, "sources", scannedSessions,);
  return budgetHit && !result.truncated ? { ...result, truncated: true, } : result;
}

/** Search imported normalized rows (bounded caller projection) with the same matching rules. */
export function searchImportedRows(
  rows: ImportedTranscriptRow[],
  params: TranscriptSearchParams,
): TranscriptSearchResult {
  const query = normalizeQuery(params,);
  const state = newState(params, query,);
  let scannedSessions = 0;
  for (const row of rows.slice(0, MAX_HITS,)) {
    if (state.capped) { break; }
    if (params.source && row.source_kind !== params.source) { continue; }
    if (params.sessionId && (row.source_session_id ?? undefined) !== params.sessionId) { continue; }
    const parsedResult = safeJsonParse<{
      source?: Partial<NormalizedExternalTranscript["source"]>;
      turns?: NormalizedExternalTurn[];
    }>(row.normalized_json,);

    if (!parsedResult.ok) { continue; }
    const parsed = parsedResult.value;

    const kind = (row.source_kind as ExternalTranscriptSourceKind) ?? parsed.source?.kind;
    if (!kind) { continue; }
    const source = {
      kind,
      locatorHash: row.source_locator_hash,
      sessionId: row.source_session_id ?? parsed.source?.sessionId,
      parentSession: parsed.source?.parentSession,
      forkTrigger: parsed.source?.forkTrigger,
      label: parsed.source?.label,
      format: parsed.source?.format ?? "unknown",
      ...parsed.source,
    } as NormalizedExternalTranscript["source"];

    const transcript: NormalizedExternalTranscript = {
      source,
      turns: Array.isArray(parsed.turns,) ? parsed.turns : [],
      warnings: [],
      redaction: { mode: "strict", secretsRedacted: true, },
    };

    scannedSessions += 1;
    searchTranscript(
      kind,
      "imported",
      row.source_locator_hash,
      {
        sessionId: source.sessionId,
        label: source.label,
        parentSession: source.parentSession,
        forkTrigger: source.forkTrigger,
      },
      transcript,
      state,
    );
  }

  return finalizeState(state, "imported", scannedSessions,);
}

/** Merge source + imported search results within one bounded limit. */
export function mergeSearchResults(
  left: TranscriptSearchResult,
  right: TranscriptSearchResult,
  limit: number,
): TranscriptSearchResult {
  const cappedLimit = Math.max(1, Math.min(MAX_LIMIT, Math.floor(limit,),),);
  const mergedResults = [...left.results, ...right.results,].slice(0, cappedLimit,);
  return {
    scope: "all",
    results: mergedResults,
    total: Math.min(MAX_HITS, left.total + right.total,),
    limit: cappedLimit,
    truncated: left.truncated || right.truncated || left.total + right.total > mergedResults.length,
    capped: left.capped || right.capped,
    scannedSessions: left.scannedSessions + right.scannedSessions,
    scannedTurns: left.scannedTurns + right.scannedTurns,
  };
}
