// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 286
// Cohesive adapter: bounded parse, tool pairing and normalization stay readable in one file.

/** OMP JSONL transcript adapter (read-only, bounded). */
import { readdirSync, readFileSync, statSync, } from "node:fs";
import { join, } from "node:path";
import { safeJsonParse, safeJsonStringify, } from "../../../../utils";
import { isSecretBasename, } from "../../env-scrub";
import {
  clampLimits,
  DEFAULT_MAX_LINE_BYTES,
  hashLocator,
  resolveAllowedRoot,
  resolveAllowedTranscriptFile,
} from "../confinement";
import { redactText, redactUnknown, } from "../redaction";
import type {
  ExternalSessionRef,
  ExternalTranscriptAdapter,
  ExternalTranscriptLimits,
  NormalizedExternalTranscript,
  NormalizedExternalTurn,
} from "../types";

type JsonObj = Record<string, unknown>;

function asObj(v: unknown,): JsonObj | null {
  return typeof v === "object" && v !== null && !Array.isArray(v,) ? v as JsonObj : null;
}

function asStr(v: unknown,): string | undefined {
  return typeof v === "string" ? v : undefined;
}

function asArr(v: unknown,): unknown[] {
  return Array.isArray(v,) ? v : [];
}

function safeJson(line: string,): unknown {
  const parsed = safeJsonParse<unknown>(line,);
  return parsed.ok ? parsed.value : null;
}

function collectJsonlFiles(root: string, limit: number,): string[] {
  const out: string[] = [];
  const stack = [root,];
  while (stack.length > 0 && out.length < limit) {
    const dir = stack.pop() as string;
    let entries: string[] = [];
    try {
      entries = readdirSync(dir,).sort().reverse();
    } catch {
      continue;
    }

    for (const name of entries) {
      if (out.length >= limit) { break; }
      const full = join(dir, name,);
      let st;
      try {
        st = statSync(full,);
      } catch {
        continue;
      }

      if (st.isDirectory()) {
        // skip side dirs that look huge/noisy only by depth cap? allow one level
        stack.push(full,);
        continue;
      }

      if (st.isFile() && name.endsWith(".jsonl",) && !isSecretBasename(name,)) {
        out.push(full,);
      }
    }
  }

  return out;
}

function readJsonlLines(
  path: string,
  maxBytes: number,
  maxLineBytes: number,
): { lines: string[]; truncated: boolean } {
  const raw = readFileSync(path,);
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

  // collect tool results first pass (bounded)
  for (const line of lines) {
    const rec = asObj(safeJson(line,),);
    if (!rec) { continue; }
    if (asStr(rec.type,) === "session") {
      sessionId = asStr(rec.id,) ?? sessionId;
      workspacePath = redactStr(rec.cwd,) || workspacePath;
      startedAt = asStr(rec.timestamp,) ?? startedAt;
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

  return { turns, warnings, sessionId, workspacePath, startedAt, };
}

export const ompJsonlAdapter: ExternalTranscriptAdapter = {
  kind: "omp",

  async detect(root: string,): Promise<boolean> {
    try {
      const real = resolveAllowedRoot(root,);
      const files = collectJsonlFiles(real, 1,);
      return files.length > 0;
    } catch {
      return false;
    }
  },

  async listSessions(root: string, opts: ExternalTranscriptLimits & { limit?: number; cursor?: string },): Promise<
    ExternalSessionRef[]
  > {
    const realRoot = resolveAllowedRoot(root,);
    const limit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 50,),),);
    const files = collectJsonlFiles(realRoot, 500,);
    const refs: ExternalSessionRef[] = [];
    for (const file of files) {
      try {
        const resolved = resolveAllowedTranscriptFile(realRoot, file, opts.maxBytes,);
        refs.push({
          kind: "omp",
          locator: resolved.realPath,
          locatorHash: hashLocator("omp", resolved.realPath,),
          format: "jsonl",
          sizeBytes: resolved.sizeBytes,
          mtimeMs: resolved.mtimeMs,
        },);
      } catch {
        // skip denied/oversized
      }

      if (refs.length >= limit) { break; }
    }

    return refs.sort((a, b,) => (b.mtimeMs ?? 0) - (a.mtimeMs ?? 0)).slice(0, limit,);
  },

  async parseSession(ref: ExternalSessionRef, root: string, opts: ExternalTranscriptLimits,): Promise<
    NormalizedExternalTranscript
  > {
    const limits = clampLimits(opts,);
    const file = resolveAllowedTranscriptFile(root, ref.locator, limits.maxBytes,);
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
