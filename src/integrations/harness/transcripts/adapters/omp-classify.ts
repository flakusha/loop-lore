// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** OMP group-dir sidecar classification and bounded JSONL head inspection. */
import fs from "node:fs";
import { basename, join, relative, } from "node:path";
import { safeJsonParse, } from "../../../../utils";
import { redactText, } from "../redaction";
import type { ExternalTranscriptSkipClass, ExternalTranscriptSkipKind, } from "../types";

const REDACT = { redactSecrets: true, redactAbsoluteHomePaths: true, } as const;
const HEAD_BYTES = 128 * 1024;
const MAX_SCAN_ENTRIES = 2000;
const SIDECAR_NAMES: Record<string, { kind: ExternalTranscriptSkipKind; reason: string }> = {
  "changes.jsonl": { kind: "changes_journal", reason: "tool_change_journal", },
  "__advisor.jsonl": { kind: "advisor_sidecar", reason: "advisor_sidecar", },
};

export interface OmpSessionHead {
  chat: boolean;
  skipKind?: ExternalTranscriptSkipKind;
  skipReason?: string;
  sessionId?: string;
  parentSession?: string;
  parentSessionId?: string;
  forkTrigger?: string;
  startedAt?: string;
  workspacePath?: string;
}

export interface OmpCollectedEntries {
  chatFiles: Array<{ path: string; inspection: OmpSessionHead }>;
  sidecars: ExternalTranscriptSkipClass[];
  sidecarCount: number;
  scanned: number;
  truncated: boolean;
}

function asObj(value: unknown,): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value,)
    ? value as Record<string, unknown>
    : null;
}

function asStr(value: unknown,): string | undefined {
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

/** Derive a stable parent id from a path or id lineage field. */
export function parentSessionIdFrom(value: string,): string | undefined {
  const trimmed = value.trim().replace(/\\/g, "/",);
  if (!trimmed) { return undefined; }
  if (!trimmed.includes("/",)) { return trimmed; }
  const stem = basename(trimmed,).replace(/\.jsonl$/i, "",);
  const uuid = /_([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})$/i.exec(stem,);
  return uuid?.[1] ?? stem;
}

function readHeadLines(path: string,): string[] {
  let fd: number | undefined;
  try {
    fd = fs.openSync(path, "r",);
    const buf = Buffer.alloc(HEAD_BYTES,);
    const bytes = fs.readSync(fd, buf, 0, HEAD_BYTES, 0,);
    const text = buf.subarray(0, bytes,).toString("utf8",);
    const lines = text.split(/\r?\n/,).filter((line,) => line.trim() !== "");
    // Drop a trailing partial line when the head window cut the file mid-line.
    if (bytes === HEAD_BYTES && !text.endsWith("\n",)) { lines.pop(); }
    return lines.slice(0, 50,);
  } catch {
    return [];
  } finally {
    if (fd !== undefined) {
      try {
        fs.closeSync(fd,);
      } catch { /* best-effort close */ }
    }
  }
}

function inspectJsonlHead(path: string,): OmpSessionHead {
  const lines = readHeadLines(path,);
  let sawValid = false;
  let sawChat = false;
  let sessionMeta: OmpSessionHead | undefined;
  let lastType: string | undefined;
  for (const line of lines) {
    const parsed = safeJsonParse<unknown>(line,);
    const rec = parsed.ok ? asObj(parsed.value,) : null;
    if (!rec) { continue; }
    sawValid = true;
    const type = asStr(rec.type,);
    lastType = type ?? lastType;
    if (type === "session") {
      sawChat = true;
      const parentRaw = asStr(rec.parentSession,);
      const explicitParentId = asStr(rec.parentSessionId,);
      const parentId = explicitParentId ?? (parentRaw ? parentSessionIdFrom(parentRaw,) : undefined);
      const workspaceRaw = asStr(rec.cwd,);
      sessionMeta = {
        chat: true,
        sessionId: asStr(rec.id,),
        parentSession: parentRaw ? redactText(parentRaw, REDACT,) : undefined,
        parentSessionId: parentId,
        forkTrigger: asStr(rec.forkTrigger,),
        startedAt: asStr(rec.timestamp,),
        workspacePath: workspaceRaw ? redactText(workspaceRaw, REDACT,) : undefined,
      };
    } else if (type === "message") {
      sawChat = true;
    }
  }

  if (sawChat) { return { ...(sessionMeta ?? { chat: true, }), chat: true, }; }
  if (sawValid) {
    return {
      chat: false,
      skipKind: "non_session_jsonl",
      skipReason: lastType ? `non_session_jsonl:${lastType}` : "non_session_jsonl",
    };
  }

  return { chat: false, skipKind: "malformed_jsonl", skipReason: "malformed_or_empty_jsonl", };
}

/** Classify and bounded-inspect one OMP path (relative segments decide sidecars). */
export function inspectOmpPath(fullPath: string, relativePath: string,): OmpSessionHead {
  const rel = relativePath.replace(/\\/g, "/",);
  const segments = rel.split("/",);
  const name = basename(fullPath,);
  const lower = name.toLowerCase();
  const named = SIDECAR_NAMES[lower];
  if (named) { return { chat: false, skipKind: named.kind, skipReason: named.reason, }; }
  if (segments.includes("local",) && lower.endsWith(".log",)) {
    return { chat: false, skipKind: "log_file", skipReason: "local_log_file", };
  }

  if (lower.endsWith(".log",)) { return { chat: false, skipKind: "log_file", skipReason: "log_file", }; }
  if (lower.endsWith(".md",)) {
    return { chat: false, skipKind: "markdown_summary", skipReason: "session_summary_markdown", };
  }

  if (!lower.endsWith(".jsonl",)) {
    return { chat: false, skipKind: "other_file", skipReason: "not_jsonl", };
  }

  return inspectJsonlHead(fullPath,);
}

function addSkip(
  map: Map<string, ExternalTranscriptSkipClass>,
  kind: ExternalTranscriptSkipKind,
  reason: string,
): void {
  const key = `${kind}\n${reason}`;
  const existing = map.get(key,);
  if (existing) { existing.count += 1; }
  else { map.set(key, { kind, reason, count: 1, },); }
}

/**
 * Walk an OMP root without following symlinks, bounded by scan entries and
 * chat-file limit. Sidecar dirs/files are counted and skipped.
 */
export function collectOmpEntries(root: string, options: { limit: number; maxScan?: number },): OmpCollectedEntries {
  const skipped = new Map<string, ExternalTranscriptSkipClass>();
  const chatFiles: Array<{ path: string; inspection: OmpSessionHead }> = [];
  const limit = Math.max(1, Math.min(500, Math.floor(options.limit,),),);
  const maxScan = Math.max(1, Math.min(MAX_SCAN_ENTRIES, Math.floor(options.maxScan ?? MAX_SCAN_ENTRIES,),),);
  const stack = [root,];
  let scanned = 0;
  let truncated = false;

  while (stack.length > 0) {
    const dir = stack.pop() as string;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true, },).sort((a, b,) => a.name.localeCompare(b.name,)).reverse();
    } catch {
      continue;
    }

    for (const entry of entries) {
      if (scanned >= maxScan) {
        truncated = true;
        break;
      }

      scanned += 1;
      const full = join(dir, entry.name,);
      const rel = relative(root, full,);
      let st: fs.Stats;
      try {
        st = fs.lstatSync(full,);
      } catch {
        continue;
      }

      if (st.isSymbolicLink()) {
        addSkip(skipped, "symlink", "symlink_not_followed",);
        continue;
      }

      if (st.isDirectory()) {
        if (entry.name === "blobs") {
          addSkip(skipped, "blobs_directory", "content_addressed_blobs",);
          continue;
        }

        if (entry.name === "local") {
          let localEntries: fs.Dirent[] = [];
          try {
            localEntries = fs.readdirSync(full, { withFileTypes: true, },);
          } catch { /* ignore */ }

          for (const le of localEntries) {
            if (scanned >= maxScan) {
              truncated = true;
              break;
            }

            scanned += 1;
            const localFull = join(full, le.name,);
            const localRel = relative(root, localFull,);
            let lst: fs.Stats;
            try {
              lst = fs.lstatSync(localFull,);
            } catch {
              continue;
            }

            if (lst.isSymbolicLink()) {
              addSkip(skipped, "symlink", "symlink_not_followed",);
              continue;
            }

            if (lst.isFile()) {
              const classified = inspectOmpPath(localFull, localRel,);
              addSkip(skipped, classified.skipKind ?? "other_file", classified.skipReason ?? "local_non_log",);
            } else {
              addSkip(skipped, "other_file", "local_nested_entry",);
            }
          }

          continue;
        }

        if (chatFiles.length < limit) { stack.push(full,); }
        else { truncated = true; }

        continue;
      }

      if (!st.isFile()) { continue; }
      const classified = inspectOmpPath(full, rel,);
      if (classified.chat) {
        if (chatFiles.length < limit) {
          chatFiles.push({ path: full, inspection: classified, },);
        } else {
          truncated = true;
          break;
        }
      } else {
        addSkip(skipped, classified.skipKind ?? "other_file", classified.skipReason ?? "unclassified",);
      }
    }

    if (truncated && chatFiles.length >= limit) { break; }
  }

  const sidecars = [...skipped.values(),].sort((a, b,) =>
    a.kind.localeCompare(b.kind,) || a.reason.localeCompare(b.reason,)
  );

  const sidecarCount = sidecars.reduce((sum, c,) => sum + c.count, 0,);
  return { chatFiles, sidecars, sidecarCount, scanned, truncated, };
}
