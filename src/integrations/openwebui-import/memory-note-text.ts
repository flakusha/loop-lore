// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeJsonStringify, } from "../../utils";
import { memoryNoteSupport, } from "./memory-note-support";
import type { OpenWebUiImportedMemory, OpenWebUiImportedNote, } from "./memory-note-types";

const { collectTextLeaves, isPlainObject, } = memoryNoteSupport;

/**
 * Extract plain text/markdown from an OpenWebUI note `data.content` payload.
 * Keeps this deterministic and reviewable; never executes or interprets markup.
 */
export function extractNoteContentText(dataRaw: unknown,): {
  contentText: string;
  contentFormat: "text" | "markdown" | "json" | "empty";
} {
  const data = isPlainObject(dataRaw,) ? dataRaw : null;
  const content = data ? data.content : dataRaw;

  if (typeof content === "string") {
    const text = content.trim();
    if (!text) { return { contentText: "", contentFormat: "empty", }; }
    // Heuristic: common markdown markers.
    const looksMarkdown = /(^#{1,6}\s)|(^[-*]\s)|(^\d+\.\s)|(\[[^\]]+\]\([^)]+\))|(```)/m.test(text,);
    return { contentText: text, contentFormat: looksMarkdown ? "markdown" : "text", };
  }

  if (content === null || content === undefined) {
    // Some installs may store text directly in other keys.
    if (data && typeof data.text === "string" && data.text.trim()) {
      return { contentText: data.text.trim(), contentFormat: "text", };
    }

    return { contentText: "", contentFormat: "empty", };
  }

  if (isPlainObject(content,) || Array.isArray(content,)) {
    const leaves: string[] = [];
    collectTextLeaves(content, leaves, 0,);
    const joined = leaves
      .join("\n",)
      .replace(/\n{3,}/g, "\n\n",)
      .trim();

    if (joined) {
      const looksMarkdown = /(^#{1,6}\s)|(^[-*]\s)|(^\d+\.\s)|(\[[^\]]+\]\([^)]+\))|(```)/m.test(
        joined,
      );

      return { contentText: joined, contentFormat: looksMarkdown ? "markdown" : "text", };
    }

    // Fallback: keep a reviewable JSON rendering.
    const stringified = safeJsonStringify(content, 2,);
    return {
      contentText: stringified.ok ? stringified.value : "[unserializable content]",
      contentFormat: "json",
    };
  }

  return { contentText: "", contentFormat: "empty", };
}

/**
 * Render a reviewable markdown bundle for imported memories/notes.
 * Data only; no DB writes, no secrets by default (paths already redacted by caller).
 */
export function renderOpenWebUiMemoryNoteMarkdown(extraction: {
  memories: readonly OpenWebUiImportedMemory[];
  notes: readonly OpenWebUiImportedNote[];
  warnings: readonly string[];
  optIn: boolean;
},): string {
  const lines: string[] = [];
  lines.push("# OpenWebUI Memories/Notes Import (review bundle)", "",);
  lines.push(`- opt_in: ${extraction.optIn ? "true" : "false"}`,);
  lines.push(`- memories: ${extraction.memories.length}`,);
  lines.push(`- notes: ${extraction.notes.length}`,);
  lines.push("", "## Warnings", "",);
  if (extraction.warnings.length === 0) {
    lines.push("- (none)",);
  } else {
    for (const w of extraction.warnings) { lines.push(`- ${w}`,); }
  }

  lines.push("", "## Memories", "",);
  if (extraction.memories.length === 0) {
    lines.push("_No memories imported._", "",);
  } else {
    for (const m of extraction.memories) {
      lines.push(`### Memory ${m.sourceId}`, "",);
      lines.push(`- source: ${m.source}`,);
      lines.push(`- source_id: ${m.sourceId}`,);
      lines.push(`- source_user_id: ${m.sourceUserId ?? ""}`,);
      lines.push(`- memory_type: ${m.memoryType}`,);
      lines.push(`- tags: ${m.tags.join(", ",)}`,);
      lines.push(`- folder_id: ${m.folderId ?? ""}`,);
      lines.push(`- created_at: ${m.createdAt ?? ""}`,);
      lines.push(`- updated_at: ${m.updatedAt ?? ""}`,);
      lines.push(`- content_hash: ${m.contentHash}`,);
      lines.push("", "```text", m.content, "```", "",);
    }
  }

  lines.push("## Notes", "",);
  if (extraction.notes.length === 0) {
    lines.push("_No notes imported._", "",);
  } else {
    for (const n of extraction.notes) {
      lines.push(`### Note ${n.sourceId}${n.title ? ` - ${n.title}` : ""}`, "",);
      lines.push(`- source: ${n.source}`,);
      lines.push(`- source_id: ${n.sourceId}`,);
      lines.push(`- source_user_id: ${n.sourceUserId ?? ""}`,);
      lines.push(`- title: ${n.title}`,);
      lines.push(`- folder_id: ${n.folderId ?? ""}`,);
      lines.push(`- created_at: ${n.createdAt ?? ""}`,);
      lines.push(`- updated_at: ${n.updatedAt ?? ""}`,);
      lines.push(`- content_hash: ${n.contentHash}`,);
      lines.push(`- content_format: ${n.contentFormat}`,);
      lines.push("", "````text", n.contentText, "````", "",);
    }
  }

  return lines.join("\n",);
}
