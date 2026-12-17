// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 376
// Cohesive adapter: DB paging, legacy JSON fallback and part mapping share one connection lifecycle.

/** OpenCode transcript adapter (read-only SQLite / legacy JSON, bounded). */
import { Database, } from "bun:sqlite";
import { existsSync, readdirSync, readFileSync, statSync, } from "node:fs";
import { join, } from "node:path";
import { safeJsonParse, safeJsonStringify, } from "../../../../utils";
import {
  clampLimits,
  hashLocator,
  resolveAllowedRoot,
  resolveAllowedTranscriptDb,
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

function safeJson(text: string,): unknown {
  const parsed = safeJsonParse<unknown>(text,);
  return parsed.ok ? parsed.value : null;
}

const REDACT = { redactSecrets: true, redactAbsoluteHomePaths: true, } as const;
const r = (v: unknown,): string => typeof v === "string" ? redactText(v, REDACT,) : "";

function findDb(root: string,): string | null {
  const candidate = join(root, "opencode.db",);
  if (existsSync(candidate,)) { return candidate; }
  return null;
}

function openRo(dbPath: string,): Database {
  // bun:sqlite supports readonly option
  return new Database(dbPath, { readonly: true, strict: false, } as never,);
}

function hasTable(db: Database, name: string,): boolean {
  try {
    const row = db.query("SELECT name FROM sqlite_master WHERE type='table' AND name=?",).get(name,) as
      | { name?: string }
      | null;

    return !!row?.name;
  } catch {
    return false;
  }
}

function mapPartToText(
  data: unknown,
): {
  text: string;
  thinking: string;
  toolCalls: NormalizedExternalTurn["toolCalls"];
  toolResults: NormalizedExternalTurn["toolResults"];
} {
  const out = {
    text: "",
    thinking: "",
    toolCalls: [] as NormalizedExternalTurn["toolCalls"],
    toolResults: [] as NormalizedExternalTurn["toolResults"],
  };

  const obj = asObj(data,);
  if (!obj) {
    if (typeof data === "string") { out.text = r(data,); }
    return out;
  }

  // common shapes: {type:"text",text:"..."}, {type:"reasoning",text:"..."}, tool-invocation/result
  const type = asStr(obj.type,);
  if (type === "text" || type === "output_text") {
    out.text = r(obj.text ?? obj.content ?? "",);
  } else if (type === "reasoning" || type === "thinking") {
    out.thinking = r(obj.text ?? obj.content ?? "",);
  } else if (type === "tool-invocation" || type === "tool_call" || type === "tool-call") {
    out.toolCalls.push({
      id: r(obj.toolCallId ?? obj.id ?? obj.callID ?? "tool",),
      name: r(obj.toolName ?? obj.name ?? "unknown",),
      kind: asStr(obj.kind,) ?? null,
      arguments: (() => {
        const s = safeJsonStringify(
          redactUnknown(obj.args ?? obj.input ?? obj.arguments ?? {}, REDACT,) as Record<string, unknown>,
        );

        return s.ok ? s.value : "{}";
      })(),
    },);
  } else if (type === "tool-result" || type === "tool_result") {
    const isError = obj.isError === true;
    out.toolResults.push({
      toolCallId: r(obj.toolCallId ?? obj.id ?? obj.callID ?? "",),
      name: r(obj.toolName ?? obj.name ?? "tool",) || null,
      status: isError ? "failed" : "completed",
      content: r(
        typeof obj.result === "string" ? obj.result : (() => {
          const s = safeJsonStringify(redactUnknown(obj.result ?? obj.output ?? obj.content ?? "", REDACT,),);
          return s.ok ? s.value : "";
        })(),
      ),
      error: isError,
    },);
  } else if (typeof obj.text === "string") {
    out.text = r(obj.text,);
  } else if (typeof obj.content === "string") {
    out.text = r(obj.content,);
  }

  return out;
}

function normalizeMessages(
  rows: Array<{ id: string; type: string; data: string; time_created?: number | string | null }>,
  maxTurns: number,
): {
  turns: NormalizedExternalTurn[];
  warnings: string[];
} {
  const turns: NormalizedExternalTurn[] = [];
  const warnings: string[] = [];
  for (const row of rows) {
    if (turns.length >= maxTurns) {
      warnings.push("turn_limit_reached",);
      break;
    }

    const data = asObj(safeJson(row.data,),) ?? {};
    const role = asStr(data.role,) ??
      (row.type === "user" ? "user" : row.type === "assistant" ? "assistant" : row.type);

    if (role !== "user" && role !== "assistant") { continue; }
    const textParts: string[] = [];
    const thinking: string[] = [];
    const toolCalls: NormalizedExternalTurn["toolCalls"] = [];
    const toolResults: NormalizedExternalTurn["toolResults"] = [];

    // message.data may contain content/text
    if (typeof data.text === "string") { textParts.push(r(data.text,),); }
    const content = data.content;
    if (typeof content === "string") { textParts.push(r(content,),); }
    else if (Array.isArray(content,)) {
      for (const part of content) {
        const mapped = mapPartToText(part,);
        if (mapped.text) { textParts.push(mapped.text,); }
        if (mapped.thinking) { thinking.push(mapped.thinking,); }
        toolCalls.push(...mapped.toolCalls,);
        toolResults.push(...mapped.toolResults,);
      }
    }

    const turn: NormalizedExternalTurn = {
      text: textParts.filter(Boolean,).join("\n",),
      thinking,
      modes: [],
      toolCalls,
      toolResults,
      plans: [],
      sourceEventId: row.id,
      timestamp: row.time_created == null ? undefined : String(row.time_created,),
      rawType: role,
    };

    if (turn.text || turn.thinking.length || turn.toolCalls.length || turn.toolResults.length) {
      turns.push(turn,);
    }
  }

  return { turns, warnings, };
}

function listFromDb(dbPath: string, limit: number,): ExternalSessionRef[] {
  const db = openRo(dbPath,);
  try {
    const table = hasTable(db, "session_v2",) ? "session_v2" : hasTable(db, "session",) ? "session" : null;
    if (!table) { return []; }
    const rows = db.query(
      `SELECT id, title, directory, time_created, time_updated FROM ${table} ORDER BY COALESCE(time_updated, time_created) DESC LIMIT ?`,
    ).all(limit,) as Array<Record<string, unknown>>;

    return rows.map((row,) => {
      const sessionId = asStr(row.id,) ?? "";
      return {
        kind: "opencode" as const,
        locator: dbPath,
        locatorHash: hashLocator("opencode", `${dbPath}#${sessionId}`,),
        sessionId,
        workspacePath: asStr(row.directory,) ? r(row.directory,) : undefined,
        startedAt: row.time_created == null ? undefined : String(row.time_created,),
        updatedAt: row.time_updated == null ? undefined : String(row.time_updated,),
        format: "sqlite" as const,
      };
    },).filter((s,) => s.sessionId);
  } finally {
    db.close();
  }
}

function parseFromDb(
  dbPath: string,
  sessionId: string,
  opts: ExternalTranscriptLimits,
): NormalizedExternalTranscript {
  const limits = clampLimits(opts,);
  const db = openRo(dbPath,);
  try {
    const msgTable = hasTable(db, "session_message",) ? "session_message" : hasTable(db, "message",) ? "message" : null;
    const partTable = hasTable(db, "session_part",) ? "session_part" : hasTable(db, "part",) ? "part" : null;
    if (!msgTable) {
      return {
        source: {
          kind: "opencode",
          locator: dbPath,
          locatorHash: hashLocator("opencode", `${dbPath}#${sessionId}`,),
          sessionId,
          format: "sqlite",
        },
        turns: [],
        warnings: ["no_message_table",],
        redaction: { mode: "strict", secretsRedacted: true, },
      };
    }

    // paged fetch
    const rows = db.query(
      `SELECT id, type, data, time_created FROM ${msgTable} WHERE session_id = ? ORDER BY seq ASC LIMIT ?`,
    ).all(sessionId, Math.max(limits.maxTurns * 4, 200,),) as Array<
      { id: string; type: string; data: string; time_created?: number | string | null }
    >;

    // if parts exist, attach part text to turns by message_id (simple)
    const partRows = partTable
      ? db.query(
        `SELECT message_id, type, data, ordinal FROM ${partTable} WHERE session_id = ? ORDER BY message_id ASC, ordinal ASC LIMIT ?`,
      ).all(sessionId, limits.maxTurns * 20,) as Array<
        { message_id: string; type: string; data: string; ordinal: number }
      >
      : [];

    const partsByMsg = new Map<string, unknown[]>();
    for (const p of partRows) {
      const arr = partsByMsg.get(p.message_id,) ?? [];
      const parsed = safeJson(p.data,);
      const obj = asObj(parsed,);
      if (obj) { arr.push({ ...obj, type: obj.type ?? p.type, },); }
      else if (typeof parsed === "string") { arr.push({ type: "text", text: parsed, },); }

      partsByMsg.set(p.message_id, arr,);
    }

    // merge parts into message content when message has no content
    const mergedRows = rows.map((row,) => {
      const data = asObj(safeJson(row.data,),) ?? {};
      if (!data.content && partsByMsg.has(row.id,)) {
        data.content = partsByMsg.get(row.id,);
      }

      const s = safeJsonStringify(data,);
      return { ...row, data: s.ok ? s.value : "{}", };
    },);

    const normalized = normalizeMessages(mergedRows, limits.maxTurns,);
    // fetch session metadata
    const sessionTable = hasTable(db, "session_v2",) ? "session_v2" : hasTable(db, "session",) ? "session" : null;
    let workspacePath: string | undefined;
    let startedAt: string | undefined;
    let updatedAt: string | undefined;
    if (sessionTable) {
      const srow = db.query(`SELECT directory, time_created, time_updated FROM ${sessionTable} WHERE id = ? LIMIT 1`,)
        .get(sessionId,) as
          | Record<string, unknown>
          | null;

      workspacePath = srow?.directory ? r(srow.directory,) : undefined;
      startedAt = srow?.time_created == null ? undefined : String(srow.time_created,);
      updatedAt = srow?.time_updated == null ? undefined : String(srow.time_updated,);
    }

    return {
      source: {
        kind: "opencode",
        locator: dbPath,
        locatorHash: hashLocator("opencode", `${dbPath}#${sessionId}`,),
        sessionId,
        workspacePath,
        startedAt,
        updatedAt,
        format: "sqlite",
      },
      turns: normalized.turns,
      warnings: normalized.warnings,
      redaction: { mode: "strict", secretsRedacted: true, },
    };
  } finally {
    db.close();
  }
}

function listLegacy(root: string, limit: number,): ExternalSessionRef[] {
  const storage = join(root, "storage", "session",);
  if (!existsSync(storage,)) { return []; }
  const refs: ExternalSessionRef[] = [];
  let projects: string[] = [];
  try {
    projects = readdirSync(storage,);
  } catch {
    return [];
  }

  for (const proj of projects) {
    const dir = join(storage, proj,);
    let files: string[] = [];
    try {
      files = readdirSync(dir,);
    } catch {
      continue;
    }

    for (const file of files) {
      if (!file.endsWith(".json",)) { continue; }
      const full = join(dir, file,);
      try {
        const st = statSync(full,);
        if (!st.isFile()) { continue; }
        const sessionId = file.replace(/\.json$/, "",);
        refs.push({
          kind: "opencode",
          locator: full,
          locatorHash: hashLocator("opencode", `${full}#${sessionId}`,),
          sessionId,
          format: "json",
          sizeBytes: st.size,
          mtimeMs: st.mtimeMs,
        },);
      } catch { /* skip */ }

      if (refs.length >= limit) { return refs; }
    }
  }

  return refs;
}

function parseLegacy(
  ref: ExternalSessionRef,
  root: string,
  opts: ExternalTranscriptLimits,
): NormalizedExternalTranscript {
  const limits = clampLimits(opts,);
  const file = resolveAllowedTranscriptFile(root, ref.locator, limits.maxBytes,);
  const raw = readFileSync(file.realPath, "utf8",);
  const data = asObj(safeJson(raw,),) ?? {};
  const sessionId = asStr(data.id,) ?? ref.sessionId;
  // legacy layout: message files are separate; MVP: return session metadata + warning
  return {
    source: {
      kind: "opencode",
      locator: file.realPath,
      locatorHash: hashLocator("opencode", `${file.realPath}#${sessionId ?? ""}`,),
      sessionId,
      workspacePath: asStr(data.directory,) ? r(data.directory,) : undefined,
      startedAt: asObj(data.time,)?.created == null ? undefined : String((data.time as JsonObj).created,),
      updatedAt: asObj(data.time,)?.updated == null ? undefined : String((data.time as JsonObj).updated,),
      format: "json",
      sizeBytes: file.sizeBytes,
      mtimeMs: file.mtimeMs,
    },
    turns: [],
    warnings: ["legacy_session_metadata_only",],
    redaction: { mode: "strict", secretsRedacted: true, },
  };
}

export const openCodeAdapter: ExternalTranscriptAdapter = {
  kind: "opencode",

  async detect(root: string,): Promise<boolean> {
    try {
      const real = resolveAllowedRoot(root,);
      return !!findDb(real,) || existsSync(join(real, "storage", "session",),);
    } catch {
      return false;
    }
  },

  async listSessions(root: string, opts: ExternalTranscriptLimits & { limit?: number; cursor?: string },): Promise<
    ExternalSessionRef[]
  > {
    const realRoot = resolveAllowedRoot(root,);
    const limit = Math.max(1, Math.min(200, Math.floor(opts.limit ?? 50,),),);
    const dbPath = findDb(realRoot,);
    if (dbPath) {
      const allowed = resolveAllowedTranscriptDb(realRoot, dbPath,);
      return listFromDb(allowed.realPath, limit,);
    }

    return listLegacy(realRoot, limit,);
  },

  async parseSession(ref: ExternalSessionRef, root: string, opts: ExternalTranscriptLimits,): Promise<
    NormalizedExternalTranscript
  > {
    const realRoot = resolveAllowedRoot(root,);
    if (ref.format === "json") {
      return parseLegacy(ref, realRoot, opts,);
    }

    const dbPath = findDb(realRoot,) ?? ref.locator;
    const allowed = resolveAllowedTranscriptDb(realRoot, dbPath,);
    return parseFromDb(allowed.realPath, ref.sessionId ?? "", opts,);
  },
};
