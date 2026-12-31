// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** OMP sidecar-aware session listing and detection. */
import { basename, } from "node:path";
import { hashLocator, resolveAllowedRoot, resolveAllowedTranscriptFile, } from "../confinement";
import { redactText, } from "../redaction";
import type {
  ExternalSessionListReport,
  ExternalSessionRef,
  ExternalTranscriptLimits,
  ExternalTranscriptSkipClass,
} from "../types";
import { collectOmpEntries, } from "./omp-classify";

export { inspectOmpPath, parentSessionIdFrom, } from "./omp-classify";
export type { OmpCollectedEntries, OmpSessionHead, } from "./omp-classify";

const REDACT = { redactSecrets: true, redactAbsoluteHomePaths: true, } as const;

/** Bounded OMP root listing with sidecar skip counts. */
export async function listOmpSessionsDetailed(
  root: string,
  opts: ExternalTranscriptLimits & { limit?: number; cursor?: string },
): Promise<ExternalSessionListReport> {
  const realRoot = resolveAllowedRoot(root,);
  const limit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 50,),),);
  const collected = collectOmpEntries(realRoot, { limit, },);
  const refs: ExternalSessionRef[] = [];
  const denied: ExternalTranscriptSkipClass = { kind: "denied_or_oversized", reason: "denied_or_oversized", count: 0, };
  for (const entry of collected.chatFiles) {
    try {
      const resolved = resolveAllowedTranscriptFile(realRoot, entry.path, opts.maxBytes,);
      const head = entry.inspection;
      refs.push({
        kind: "omp",
        locator: resolved.realPath,
        locatorHash: hashLocator("omp", resolved.realPath,),
        sessionId: head.sessionId,
        label: redactText(basename(entry.path,).replace(/\.jsonl$/i, "",), REDACT,),
        parentSession: head.parentSession,
        parentSessionId: head.parentSessionId,
        forkTrigger: head.forkTrigger,
        workspacePath: head.workspacePath,
        startedAt: head.startedAt,
        format: "jsonl",
        sizeBytes: resolved.sizeBytes,
        mtimeMs: resolved.mtimeMs,
      },);
    } catch {
      denied.count += 1;
    }
  }

  const sidecars = denied.count > 0 ? [...collected.sidecars, denied,] : collected.sidecars;
  return {
    sessions: refs.sort((a, b,) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0)).slice(0, limit,),
    sidecars,
    sidecarCount: collected.sidecarCount + denied.count,
    scanned: collected.scanned,
    truncated: collected.truncated,
  };
}

/** Detect at least one chat JSONL under a real allowed root. */
export function detectOmpRoot(root: string,): boolean {
  try {
    return collectOmpEntries(root, { limit: 1, maxScan: 200, },).chatFiles.length > 0;
  } catch {
    return false;
  }
}
