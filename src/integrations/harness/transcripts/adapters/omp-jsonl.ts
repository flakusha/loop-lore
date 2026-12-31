// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 286
// Cohesive adapter: bounded parse, tool pairing and normalization stay readable in one file.

/** OMP JSONL transcript adapter (read-only, bounded). */
import fs from "node:fs";
import { basename, relative, } from "node:path";
import { safeJsonStringify, } from "../../../../utils";
import {
  clampLimits,
  DEFAULT_MAX_LINE_BYTES,
  hashLocator,
  resolveAllowedRoot,
  resolveAllowedTranscriptFile,
  TranscriptPathError,
} from "../confinement";
import { redactText, redactUnknown, } from "../redaction";
import type {
  ExternalSessionRef,
  ExternalTranscriptAdapter,
  ExternalTranscriptLimits,
  NormalizedExternalTranscript,
  NormalizedExternalTurn,
} from "../types";

import { asArr, asObj, asStr, safeJson, } from "./json-helpers";
import { detectOmpRoot, inspectOmpPath, listOmpSessionsDetailed, parentSessionIdFrom, } from "./omp-sidecars";

function readJsonlLines(
  path: string,
  maxBytes: number,
  maxLineBytes: number,
): { lines: string[]; truncated: boolean } {
  const raw = fs.readFileSync(path,);
  const buf = raw.byteLength > maxBytes ? raw.subarray(0, maxBytes,) : raw;
  const text = buf.toString("utf8",);
  const lines: string[] = [];
  let truncated = raw.byteLength > maxBytes;
  for (const line of text.split(/\r?\n/,)) {
    if (!line) { continue; }
    if (line.length > maxLineBytes) {
      truncated = true;
      continue;
    }

    lines.push(line,);
    if (lines.length >= 20_000) {
      truncated = true;
      break;
    }
  }

  return { lines, truncated, };
}

const REDACT = { redactSecrets: true, redactAbsoluteHomePaths: true, } as const;

function redactStr(value: unknown,): string {
  return typeof value === "string" ? redactText(value, REDACT,) : "";
}

function mapContentBlocks(
  content: unknown,
): { text: string; thinking: string[]; toolCalls: NormalizedExternalTurn["toolCalls"] } {
  const blocks = asArr(content,);
  const textParts: string[] = [];
  const thinking: string[] = [];
  const toolCalls: NormalizedExternalTurn["toolCalls"] = [];
  for (const block of blocks) {
    const b = asObj(block,);
    if (!b) { continue; }
    const type = asStr(b.type,);
    if (type === "text") {
      const t = redactStr(b.text,);
      if (t) { textParts.push(t,); }
    } else if (type === "thinking") {
      const t = redactStr(b.thinking,);
      if (t) { thinking.push(t,); }
    } else if (type === "toolCall") {
      toolCalls.push({
        id: redactStr(b.id,) || `tool_${toolCalls.length}`,
        name: redactStr(b.name,) || "unknown",
        kind: asStr(b.kind,) ?? null,
        arguments: (() => {
          const s = safeJsonStringify(redactUnknown(b.arguments ?? {}, REDACT,) as Record<string, unknown>,);
          return s.ok ? s.value : "{}";
        })(),
      },);
    }
  }

  // plain string content
  if (blocks.length === 0 && typeof content === "string") {
    textParts.push(redactText(content, REDACT,),);
  }

  return { text: textParts.join("\n",), thinking, toolCalls, };
}

function normalizeOmp(
  lines: string[],
  maxTurns: number,
): {
  turns: NormalizedExternalTurn[];
  warnings: string[];
  sessionId?: string;
  workspacePath?: string;
  startedAt?: string;
  parentSession?: string;
  parentSessionId?: string;
  forkTrigger?: string;
} {
  const warnings: string[] = [];
  const turns: NormalizedExternalTurn[] = [];
  const toolResultById = new Map<
    string,
    { name: string; content: string; isError: boolean; toolCallId: string; timestamp?: string }
  >();

  let sessionId: string | undefined;
  let workspacePath: string | undefined;
  let startedAt: string | undefined;
  let parentSession: string | undefined;
  let parentSessionId: string | undefined;
  let forkTrigger: string | undefined;
  let malformedLines = 0;

  // collect tool results first pass (bounded)
  for (const line of lines) {
    const rec = asObj(safeJson(line,),);
    if (!rec) {
      malformedLines += 1;
      continue;
    }

    if (asStr(rec.type,) === "session") {
      sessionId = asStr(rec.id,) ?? sessionId;
      workspacePath = redactStr(rec.cwd,) || workspacePath;
      startedAt = asStr(rec.timestamp,) ?? startedAt;
      const parentRaw = asStr(rec.parentSession,);
      const parentIdRaw = asStr(rec.parentSessionId,);
      if (parentRaw || parentIdRaw) {
        parentSession = parentRaw ? redactStr(parentRaw,) : parentSession;
        parentSessionId = parentIdRaw ?? (parentRaw ? parentSessionIdFrom(parentRaw,) : undefined) ?? parentSessionId;
      }

      forkTrigger = redactStr(rec.forkTrigger,) || forkTrigger;
      continue;
    }

    if (asStr(rec.type,) !== "message") { continue; }
    const msg = asObj(rec.message,);
    if (!msg) { continue; }
    if (asStr(msg.role,) !== "toolResult") { continue; }
    const id = asStr(msg.toolCallId,) ?? "";
    if (!id) { continue; }
    const content = asArr(msg.content,).map((c,) => {
      const o = asObj(c,);
      return o && asStr(o.type,) === "text" ? redactStr(o.text,) : "";
    },).filter(Boolean,).join("\n",);

    toolResultById.set(id, {
      name: redactStr(msg.toolName,) || "tool",
      content,
      isError: msg.isError === true,
      toolCallId: id,
      timestamp: asStr(rec.timestamp,),
    },);
  }

  for (const line of lines) {
    if (turns.length >= maxTurns) {
      warnings.push("turn_limit_reached",);
      break;
    }

    const rec = asObj(safeJson(line,),);
    if (!rec) { continue; }
    const type = asStr(rec.type,);
    if (type !== "message") { continue; }
    const msg = asObj(rec.message,);
    if (!msg) { continue; }
    const role = asStr(msg.role,);
    if (role !== "user" && role !== "assistant") { continue; }
    const mapped = mapContentBlocks(msg.content,);
    const toolResults = mapped.toolCalls.map((tc,) => {
      const tr = toolResultById.get(tc.id,);
      const isError = tr?.isError ?? false;
      return {
        toolCallId: tc.id,
        name: tr?.name ?? tc.name ?? null,
        status: tr ? (isError ? "failed" : "completed") : "unknown",
        content: tr?.content ?? "",
        error: isError,
      };
    },);

    const turn: NormalizedExternalTurn = {
      text: mapped.text,
      thinking: mapped.thinking,
      modes: [],
      toolCalls: mapped.toolCalls,
      toolResults,
      plans: [],
      sourceEventId: asStr(rec.id,),
      parentEventId: asStr(rec.parentId,),
      timestamp: asStr(rec.timestamp,),
      rawType: role,
    };

    // keep non-empty turns only
    if (turn.text || turn.thinking.length || turn.toolCalls.length || turn.toolResults.length) {
      turns.push(turn,);
    }
  }

  if (malformedLines > 0) { warnings.push("malformed_lines_skipped",); }
  return { turns, warnings, sessionId, workspacePath, startedAt, parentSession, parentSessionId, forkTrigger, };
}

export const ompJsonlAdapter: ExternalTranscriptAdapter = {
  kind: "omp",

  async detect(root: string,): Promise<boolean> {
    try {
      return detectOmpRoot(resolveAllowedRoot(root,),);
    } catch {
      return false;
    }
  },

  async listSessions(root: string, opts: ExternalTranscriptLimits & { limit?: number; cursor?: string },): Promise<
    ExternalSessionRef[]
  > {
    const report = await listOmpSessionsDetailed(root, opts,);
    return report.sessions;
  },

  async listSessionsDetailed(root: string, opts: ExternalTranscriptLimits & { limit?: number; cursor?: string },) {
    return listOmpSessionsDetailed(root, opts,);
  },

  async parseSession(ref: ExternalSessionRef, root: string, opts: ExternalTranscriptLimits,): Promise<
    NormalizedExternalTranscript
  > {
    const limits = clampLimits(opts,);
    const file = resolveAllowedTranscriptFile(root, ref.locator, limits.maxBytes,);
    const realRoot = resolveAllowedRoot(root,);
    const classification = inspectOmpPath(file.realPath, relative(realRoot, file.realPath,),);
    if (!classification.chat) {
      throw new TranscriptPathError(
        `transcript locator is not a chat session (${classification.skipKind ?? "unknown"}: ${
          classification.skipReason ?? "skipped"
        })`,
      );
    }

    const { lines, truncated, } = readJsonlLines(
      file.realPath,
      limits.maxBytes,
      opts.maxLineBytes ?? DEFAULT_MAX_LINE_BYTES,
    );

    const normalized = normalizeOmp(lines, limits.maxTurns,);
    const warnings = [...normalized.warnings,];
    if (truncated) { warnings.push("truncated",); }
    return {
      source: {
        kind: "omp",
        locator: file.realPath,
        locatorHash: hashLocator("omp", file.realPath,),
        sessionId: normalized.sessionId ?? ref.sessionId,
        label: redactStr(basename(file.realPath,).replace(/\.jsonl$/i, "",),),
        parentSession: normalized.parentSession ?? ref.parentSession,
        parentSessionId: normalized.parentSessionId ?? ref.parentSessionId,
        forkTrigger: normalized.forkTrigger ?? ref.forkTrigger,
        workspacePath: normalized.workspacePath ?? ref.workspacePath,
        startedAt: normalized.startedAt ?? ref.startedAt,
        updatedAt: ref.updatedAt,
        sizeBytes: file.sizeBytes,
        mtimeMs: file.mtimeMs,
        format: "jsonl",
      },
      turns: normalized.turns,
      warnings,
      redaction: { mode: "strict", secretsRedacted: true, },
    };
  },
};
