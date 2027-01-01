// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Pure formatting/highlighting/safe-link helpers for RAG citation display.
// Content is untrusted: helpers return plain strings/segments, never HTML.

import type { RagChunkHit, RagCitationSegment, RagCitationState, } from "./types-rag";

const MAX_HIGHLIGHT_TOKENS = 16;
const MAX_TOKEN_LENGTH = 64;
const MAX_HIGHLIGHT_TEXT = 20_000;
const DEFAULT_PREVIEW_CHARS = 220;

/**
 * @param value
 * @returns the trimmed non-empty string, or null
 */
function cleanString(value: unknown,): string | null {
  return typeof value === "string" && value.trim() !== "" ? value.trim() : null;
}

/**
 * @param value
 * @returns regex-literal escaped text
 */
function escapeRegex(value: string,): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&",);
}

/**
 * @param query
 * @returns bounded, deduplicated, lower-case query tokens
 */
function queryTokens(query: string,): string[] {
  if (typeof query !== "string") { return []; }
  const seen = new Set<string>();
  const tokens: string[] = [];
  for (const raw of query.trim().split(/\s+/u,)) {
    if (raw === "") { continue; }
    const token = raw.slice(0, MAX_TOKEN_LENGTH,).toLowerCase();
    if (token === "" || seen.has(token,)) { continue; }
    seen.add(token,);
    tokens.push(token,);
    if (tokens.length >= MAX_HIGHLIGHT_TOKENS) { break; }
  }

  return tokens;
}

/**
 * Format one hit as a citation line.
 * @param hit - retrieved chunk
 * @param index - zero-based result position
 * @returns `[n] Title — sourceKind/sourceId` with safe fallbacks
 */
export function formatCitation(hit: RagChunkHit, index: number,): string {
  const position = Number.isFinite(index,) && index >= 0 ? Math.floor(index,) + 1 : 1;
  const chunkIndex = typeof hit.chunkIndex === "number" ? `chunk ${String(hit.chunkIndex,)}` : "chunk";
  const label = cleanString(hit.title,) ?? cleanString(hit.sourceId,) ??
    cleanString(hit.documentId,) ?? chunkIndex;

  const sourceParts = [hit.sourceKind, hit.sourceId,]
    .map((part,) => cleanString(part,))
    .filter((part,): part is string => part !== null);

  const source = sourceParts.length > 0 ? ` — ${sourceParts.join("/",)}` : "";
  return `[${String(position,)}] ${label}${source}`;
}

/**
 * Split text into plain/highlighted spans using case-insensitive literal
 * query tokens. Adjacent spans of the same kind are merged.
 * @param text - untrusted hit content
 * @param query - user query
 * @returns spans only (no HTML), preserving the full text
 */
export function highlightSegments(text: string, query: string,): RagCitationSegment[] {
  const source = typeof text === "string" ? text : "";
  if (source === "") { return []; }
  const tokens = queryTokens(query,);
  if (tokens.length === 0) { return [{ text: source, hit: false, },]; }

  const bounded = source.slice(0, MAX_HIGHLIGHT_TEXT,);
  const pattern = new RegExp(tokens.map(escapeRegex,).join("|",), "gi",);
  const segments: RagCitationSegment[] = [];
  const push = (value: string, hit: boolean,): void => {
    if (value === "") { return; }
    const last = segments[segments.length - 1];
    if (last && last.hit === hit) { last.text += value; }
    else { segments.push({ text: value, hit, },); }
  };

  let lastIndex = 0;
  for (const match of bounded.matchAll(pattern,)) {
    const start = match.index ?? 0;
    const value = match[0];
    if (value.length === 0) { continue; }
    push(bounded.slice(lastIndex, start,), false,);
    push(value, true,);
    lastIndex = start + value.length;
  }

  push(bounded.slice(lastIndex,), false,);
  if (bounded.length < source.length) { push(source.slice(MAX_HIGHLIGHT_TEXT,), false,); }
  return segments;
}

/**
 * Bounded preview around the first query match.
 * @param content - untrusted hit content
 * @param query - user query
 * @param maxChars - maximum characters in the window
 * @returns preview string with ellipses when truncated
 */
export function contextPreview(content: string, query: string, maxChars = DEFAULT_PREVIEW_CHARS,): string {
  const source = typeof content === "string" ? content : "";
  const limit = Number.isFinite(maxChars,) ? Math.max(1, Math.trunc(maxChars,),) : DEFAULT_PREVIEW_CHARS;
  if (source.length <= limit) { return source; }

  const tokens = queryTokens(query,);
  let matchIndex = -1;
  if (tokens.length > 0) {
    const pattern = new RegExp(tokens.map(escapeRegex,).join("|",), "i",);
    const match = pattern.exec(source,);
    if (match && match.index !== undefined) { matchIndex = match.index; }
  }

  const anchor = matchIndex >= 0 ? matchIndex : 0;
  let start = Math.max(0, anchor - Math.floor(limit * 0.3,),);
  const end = Math.min(source.length, start + limit,);
  if (end - start < limit) { start = Math.max(0, end - limit,); }
  const prefix = start > 0 ? "…" : "";
  const suffix = end < source.length ? "…" : "";
  return `${prefix}${source.slice(start, end,)}${suffix}`;
}

/**
 * Allow only http(s) absolute URLs or single-slash root-relative paths.
 * @param sourceUri - candidate source URI
 * @returns safe href, or null when rejected
 */
export function sourceHref(sourceUri?: string | null,): string | null {
  const raw = typeof sourceUri === "string" ? sourceUri.trim() : "";
  if (raw === "" || raw.includes("\\",) || /[\u0000-\u001f\u007f]/.test(raw,)) { return null; }
  if (raw.startsWith("/",)) {
    return raw.startsWith("//",) ? null : raw;
  }

  if (/^https?:\/\//i.test(raw,)) {
    try {
      const parsed = new URL(raw,);
      if ((parsed.protocol === "http:" || parsed.protocol === "https:") && parsed.hostname !== "") {
        return raw;
      }
    } catch {
      return null;
    }
  }

  return null;
}

/**
 * @returns fresh Alpine citation state/methods for a RAG hit component
 */
export function createRagCitationState(): RagCitationState {
  return {
    expandedChunks: {},
    citationLabel: formatCitation,
    citationSegments(
      this: RagCitationState,
      hit: RagChunkHit,
      query: string,
    ): RagCitationSegment[] {
      const expanded = this.expandedChunks[hit.chunkId] === true;
      const text = expanded ? hit.content : contextPreview(hit.content, query,);
      return highlightSegments(text, query,);
    },
    citationExpandable(hit: RagChunkHit, query: string,): boolean {
      return contextPreview(hit.content, query,) !== hit.content;
    },
    citationExpanded(this: RagCitationState, chunkId: string,): boolean {
      return this.expandedChunks[chunkId] === true;
    },
    citationToggle(this: RagCitationState, chunkId: string,): void {
      this.expandedChunks = {
        ...this.expandedChunks,
        [chunkId]: !this.expandedChunks[chunkId],
      };
    },
    citationHref(hit: RagChunkHit,): string | null {
      return sourceHref(hit.sourceUri,);
    },
    citationSourceLabel(hit: RagChunkHit,): string {
      const parts = [hit.sourceKind, hit.sourceId,]
        .filter((part,) => typeof part === "string" && part.trim() !== "");

      return parts.length > 0 ? parts.join("/",) : "Source";
    },
  };
}
