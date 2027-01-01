// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Normalized bounded transcript export (JSONL/Markdown) with lineage metadata. */
import { basename, } from "node:path";
import { type ExportMember, newSink, writeJsonl, writeMarkdown, } from "./export-format";
import { listSessionsForSource, previewByLocator, previewTranscript, } from "./index";
import { redactText, } from "./redaction";
import type {
  ExportedSessionMeta,
  ExportLineage,
  ExternalSessionRef,
  ExternalTranscriptSourceKind,
  NormalizedExternalTranscript,
  TranscriptExportFormat,
  TranscriptExportParams,
  TranscriptExportResult,
} from "./types";

const REDACT = { redactSecrets: true, redactAbsoluteHomePaths: true, } as const;
const DEFAULT_MAX_EXPORT_BYTES = 512 * 1024;
const HARD_MAX_EXPORT_BYTES = 4 * 1024 * 1024;
const MAX_GROUP_MEMBERS = 25;

type TranscriptsCfg = {
  enabled: boolean;
  maxBytes: number;
  maxTurns: number;
  sources: Array<{ kind: string; enabled: boolean; roots: string[] }>;
};

function refFromTranscript(
  kind: ExternalTranscriptSourceKind,
  transcript: NormalizedExternalTranscript,
): ExternalSessionRef {
  return { ...transcript.source, kind, };
}

function sameSession(a: ExternalSessionRef, b: ExternalSessionRef,): boolean {
  return a.locator === b.locator && (a.sessionId ?? "") === (b.sessionId ?? "");
}

async function resolveTarget(
  config: TranscriptsCfg | undefined,
  kind: ExternalTranscriptSourceKind,
  params: TranscriptExportParams,
): Promise<ExportMember> {
  if (typeof params.locator === "string" && params.locator !== "") {
    const transcript = await previewByLocator(config, kind, params.locator, params.sessionId,);
    return { ref: refFromTranscript(kind, transcript,), transcript, };
  }

  if (typeof params.sessionId === "string" && params.sessionId !== "") {
    const refs = await listSessionsForSource(config, kind, { limit: 200, },);
    const ref = refs.find((r,) => r.sessionId === params.sessionId);
    if (!ref) { throw new Error(`transcript session not found: ${params.sessionId}`,); }
    return { ref, transcript: await previewTranscript(config, kind, ref,), };
  }

  throw new Error("locator or sessionId is required",);
}

async function collectGroupMembers(
  config: TranscriptsCfg | undefined,
  kind: ExternalTranscriptSourceKind,
  target: ExportMember,
  includeChildren: boolean,
): Promise<{ members: ExportMember[]; warnings: string[] }> {
  if (!includeChildren) { return { members: [target,], warnings: [], }; }
  const refs = await listSessionsForSource(config, kind, { limit: 200, },);
  const targetRef = target.ref;
  const rootBasename = targetRef.parentSession ? basename(targetRef.parentSession,) : basename(targetRef.locator,);
  const rootId = targetRef.parentSession ? targetRef.parentSessionId : targetRef.sessionId;
  const related = refs.filter((ref,) => {
    if (sameSession(ref, targetRef,)) { return true; }
    if (ref.locator === targetRef.locator) { return false; }
    const refBase = basename(ref.locator,);
    const parentBase = ref.parentSession ? basename(ref.parentSession,) : undefined;
    if (refBase === rootBasename) { return true; }
    if (parentBase === rootBasename) { return true; }
    return !!(rootId && ref.parentSessionId === rootId);
  },);

  const warnings: string[] = [];
  const members: ExportMember[] = [target,];
  const seen = new Set([`${targetRef.locator}\n${targetRef.sessionId ?? ""}`,],);
  for (const ref of related.slice(0, MAX_GROUP_MEMBERS,)) {
    const key = `${ref.locator}\n${ref.sessionId ?? ""}`;
    if (seen.has(key,)) { continue; }
    seen.add(key,);
    try {
      members.push({ ref, transcript: await previewTranscript(config, kind, ref,), },);
    } catch {
      warnings.push("group_member_read_skipped",);
    }
  }

  if (related.length > MAX_GROUP_MEMBERS) { warnings.push("group_member_limit_reached",); }
  members.sort((a, b,) => {
    const aRoot = (a.ref.parentSession ? 1 : 0) - (b.ref.parentSession ? 1 : 0);
    return aRoot || (a.ref.label ?? a.ref.sessionId ?? "").localeCompare(b.ref.label ?? b.ref.sessionId ?? "",);
  },);

  return { members, warnings, };
}

function metaFor(member: ExportMember,): ExportedSessionMeta {
  const src = member.transcript.source;
  const redacted = (value: string | undefined,) => value ? redactText(value, REDACT,) : undefined;
  return {
    source: src.kind,
    locatorHash: src.locatorHash,
    sessionId: src.sessionId,
    label: redacted(src.label ?? basename(src.locator,).replace(/\.jsonl$/i, "",),) || undefined,
    parentSession: redacted(src.parentSession,),
    parentSessionId: src.parentSessionId,
    forkTrigger: redacted(src.forkTrigger,),
    workspacePath: redacted(src.workspacePath,),
    startedAt: src.startedAt,
    updatedAt: src.updatedAt,
    sizeBytes: src.sizeBytes,
    mtimeMs: src.mtimeMs,
    format: src.format,
    turnCount: member.transcript.turns.length,
  };
}

function buildLineage(metas: ExportedSessionMeta[], target: ExportMember,): ExportLineage {
  const rootMeta = metas.find((m,) => !m.parentSession) ?? metas[0];
  const children = metas.filter((m,) => m !== rootMeta && (m.parentSession || m.parentSessionId)).map((m,) => ({
    sessionId: m.sessionId,
    label: m.label,
    forkTrigger: m.forkTrigger,
  }));

  return {
    rootSessionId: rootMeta?.sessionId ?? rootMeta?.label,
    parentSession: target.ref.parentSession,
    forkTrigger: target.ref.forkTrigger ?? rootMeta?.forkTrigger,
    children,
  };
}

/** Normalize a session/fork group into bounded JSONL or Markdown with strict redaction. */
export async function exportTranscripts(
  config: TranscriptsCfg | undefined,
  params: TranscriptExportParams,
): Promise<TranscriptExportResult> {
  const format: TranscriptExportFormat = params.format === "markdown" ? "markdown" : "jsonl";
  const target = await resolveTarget(config, params.source, params,);
  const group = await collectGroupMembers(config, params.source, target, params.includeChildren === true,);
  const metas = group.members.map(metaFor,);
  const lineage = buildLineage(metas, target,);
  const maxBytes = Math.max(
    1024,
    Math.min(HARD_MAX_EXPORT_BYTES, Math.floor(params.maxBytes ?? DEFAULT_MAX_EXPORT_BYTES,),),
  );

  const sink = newSink(maxBytes,);
  if (format === "markdown") { writeMarkdown(sink, metas, group.members, lineage,); }
  else { writeJsonl(sink, metas, group.members,); }

  const warnings = [...new Set([...group.warnings, ...group.members.flatMap((m,) => m.transcript.warnings),],),];
  if (sink.truncated) { warnings.push("export_size_limit_reached",); }
  const content = sink.parts.join("",);
  return {
    format,
    mediaType: format === "markdown" ? "text/markdown; charset=utf-8" : "application/x-ndjson",
    content,
    bytes: Buffer.byteLength(content, "utf8",),
    truncated: sink.truncated || warnings.some((w,) => w === "truncated" || w === "turn_limit_reached"),
    warnings,
    redaction: { mode: "strict", secretsRedacted: true, },
    lineage,
    sessions: metas,
  };
}
