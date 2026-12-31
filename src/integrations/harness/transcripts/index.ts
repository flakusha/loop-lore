// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** External transcript adapters (read-only, admin-gated). */
import { safeJsonStringify, } from "../../../utils";
import { ompJsonlAdapter, } from "./adapters/omp-jsonl";
import { openCodeAdapter, } from "./adapters/opencode-sqlite";
import {
  agyAdapter,
  aiderAdapter,
  ampAdapter,
  claudeCodeAdapter,
  clineAdapter,
  codexAdapter,
  cursorAdapter,
  geminiCliAdapter,
  genericJsonlAdapter,
  genericTextAdapter,
  gooseAdapter,
  hermesAdapter,
  kiroAdapter,
  openclawAdapter,
} from "./adapters/stubs";
import { clampLimits, hashContent, hashLocator, } from "./confinement";
import { redactUnknown, } from "./redaction";
import type {
  ExternalSessionListReport,
  ExternalSessionRef,
  ExternalTranscriptAdapter,
  ExternalTranscriptSkipClass,
  ExternalTranscriptSourceKind,
  NormalizedExternalTranscript,
} from "./types";

export {
  clampLimits,
  hashContent,
  hashLocator,
  resolveAllowedRoot,
  resolveAllowedTranscriptDb,
  resolveAllowedTranscriptFile,
  TranscriptPathError,
} from "./confinement";
export { exportTranscripts, } from "./export";
export { redactText, redactUnknown, } from "./redaction";
export { boundedSearchExcerpt, mergeSearchResults, searchImportedRows, searchTranscripts, } from "./search";
export * from "./types";

type TranscriptsCfg = {
  enabled: boolean;
  maxBytes: number;
  maxTurns: number;
  sources: Array<{ kind: string; enabled: boolean; roots: string[] }>;
};

const ADAPTERS: readonly ExternalTranscriptAdapter[] = [
  ompJsonlAdapter,
  openCodeAdapter,
  agyAdapter,
  aiderAdapter,
  clineAdapter,
  openclawAdapter,
  claudeCodeAdapter,
  codexAdapter,
  geminiCliAdapter,
  gooseAdapter,
  cursorAdapter,
  kiroAdapter,
  hermesAdapter,
  ampAdapter,
  genericJsonlAdapter,
  genericTextAdapter,
];

export function getTranscriptAdapter(kind: ExternalTranscriptSourceKind,): ExternalTranscriptAdapter | undefined {
  return ADAPTERS.find((a,) => a.kind === kind);
}

/** Return configured sources that are enabled at both master and source level. */
export function enabledTranscriptSources(
  config: TranscriptsCfg | undefined,
): Array<{ kind: ExternalTranscriptSourceKind; roots: string[] }> {
  if (!config?.enabled) { return []; }
  return (config.sources ?? [])
    .filter((s,) => s.enabled)
    .map((s,) => ({ kind: s.kind as ExternalTranscriptSourceKind, roots: [...s.roots,], }));
}

/** Locate a source config; throws if not enabled.
 * @throws {Error} When transcripts are disabled or source kind is not enabled.
 */
export function requireEnabledSource(
  config: TranscriptsCfg | undefined,
  kind: ExternalTranscriptSourceKind,
): { kind: ExternalTranscriptSourceKind; roots: string[]; maxBytes: number; maxTurns: number } {
  if (!config?.enabled) { throw new Error("harness transcripts are disabled",); }
  const source = (config.sources ?? []).find((s,) => s.kind === kind && s.enabled);
  if (!source) { throw new Error(`harness transcript source not enabled: ${kind}`,); }
  const limits = clampLimits(config,);
  return { kind, roots: [...source.roots,], ...limits, };
}

export async function listSessionsForSourceDetailed(
  config: TranscriptsCfg | undefined,
  kind: ExternalTranscriptSourceKind,
  opts: { limit?: number; cursor?: string },
): Promise<ExternalSessionListReport> {
  const source = requireEnabledSource(config, kind,);
  const adapter = getTranscriptAdapter(kind,);
  if (!adapter) { throw new Error(`no transcript adapter for kind: ${kind}`,); }
  const out: ExternalSessionRef[] = [];
  const sidecars = new Map<string, ExternalTranscriptSkipClass>();
  let sidecarCount = 0;
  let scanned = 0;
  let truncated = false;
  for (const root of source.roots) {
    const limitOpts = { maxBytes: source.maxBytes, maxTurns: source.maxTurns, ...opts, };
    const report: ExternalSessionListReport = adapter.listSessionsDetailed
      ? await adapter.listSessionsDetailed(root, limitOpts,)
      : {
        sessions: await adapter.listSessions(root, limitOpts,),
        sidecars: [],
        sidecarCount: 0,
        scanned: 0,
        truncated: false,
      };

    out.push(...report.sessions,);
    sidecarCount += report.sidecarCount;
    scanned += report.scanned;
    truncated ||= report.truncated;
    for (const s of report.sidecars) {
      const key = `${s.kind}\\n${s.reason}`;
      const existing = sidecars.get(key,);
      if (existing) { existing.count += s.count; }
      else { sidecars.set(key, { ...s, },); }
    }
  }

  const max = Math.max(1, Math.min(200, opts.limit ?? 50,),);
  const sessions = out.sort((a, b,) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0)).slice(0, max,);
  if (out.length > max) { truncated = true; }
  return {
    sessions,
    sidecars: [...sidecars.values(),].sort((a, b,) =>
      a.kind.localeCompare(b.kind,) || a.reason.localeCompare(b.reason,)
    ),
    sidecarCount,
    scanned,
    truncated,
  };
}

export async function listSessionsForSource(
  config: TranscriptsCfg | undefined,
  kind: ExternalTranscriptSourceKind,
  opts: { limit?: number; cursor?: string },
): Promise<ExternalSessionRef[]> {
  return (await listSessionsForSourceDetailed(config, kind, opts,)).sessions;
}

export async function previewTranscript(
  config: TranscriptsCfg | undefined,
  kind: ExternalTranscriptSourceKind,
  ref: ExternalSessionRef,
): Promise<NormalizedExternalTranscript> {
  const source = requireEnabledSource(config, kind,);
  const adapter = getTranscriptAdapter(kind,);
  if (!adapter) { throw new Error(`no transcript adapter for kind: ${kind}`,); }
  let lastErr: unknown;
  for (const root of source.roots) {
    try {
      const parsed = await adapter.parseSession(ref, root, { maxBytes: source.maxBytes, maxTurns: source.maxTurns, },);
      return {
        ...parsed,
        turns: redactUnknown(parsed.turns, {
          redactSecrets: true,
          redactAbsoluteHomePaths: true,
        },) as NormalizedExternalTranscript["turns"],
        warnings: [...parsed.warnings,],
        redaction: { mode: "strict", secretsRedacted: true, },
      };
    } catch (err) {
      lastErr = err;
    }
  }

  throw (lastErr instanceof Error ? lastErr : new Error("transcript preview denied",));
}

export async function previewByLocator(
  config: TranscriptsCfg | undefined,
  kind: ExternalTranscriptSourceKind,
  locator: string,
  sessionId?: string,
): Promise<NormalizedExternalTranscript> {
  requireEnabledSource(config, kind,);
  const ref: ExternalSessionRef = {
    kind,
    locator,
    locatorHash: hashLocator(kind, `${locator}${sessionId ? `#${sessionId}` : ""}`,),
    sessionId,
    format: kind === "opencode" ? "sqlite" : kind === "omp" ? "jsonl" : kind === "agy" ? "protobuf-sqlite" : "unknown",
  };

  return previewTranscript(config, kind, ref,);
}

export function normalizedTranscriptHash(transcript: NormalizedExternalTranscript,): string {
  const serialized = safeJsonStringify({ source: transcript.source, turns: transcript.turns, },);
  return hashContent(serialized.ok ? serialized.value : "{}",);
}
