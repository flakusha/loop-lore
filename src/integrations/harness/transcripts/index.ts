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
  ExternalSessionRef,
  ExternalTranscriptAdapter,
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
export { redactText, redactUnknown, } from "./redaction";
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

export async function listSessionsForSource(
  config: TranscriptsCfg | undefined,
  kind: ExternalTranscriptSourceKind,
  opts: { limit?: number; cursor?: string },
): Promise<ExternalSessionRef[]> {
  const source = requireEnabledSource(config, kind,);
  const adapter = getTranscriptAdapter(kind,);
  if (!adapter) { throw new Error(`no transcript adapter for kind: ${kind}`,); }
  const out: ExternalSessionRef[] = [];
  for (const root of source.roots) {
    const refs = await adapter.listSessions(root, { maxBytes: source.maxBytes, maxTurns: source.maxTurns, ...opts, },);
    out.push(...refs,);
  }

  return out.sort((a, b,) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0)).slice(
    0,
    Math.max(1, Math.min(200, opts.limit ?? 50,),),
  );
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
