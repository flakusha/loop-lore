// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Memory extraction service.
 *
 * After each AI response, extracts key facts and stores them as memories.
 * Runs as a background task — the user doesn't wait for it.
 */
import type { Kysely, } from "kysely";
import { callAux, } from "../aux-pipeline";
import { resolveClassifierPrompt, } from "../aux-pipeline/class-template-resolver";
import type { DB, } from "../db";
import type { GenerationMessage, } from "../generation/gen-types-options";
import { asError, jsonParseOr, } from "../utils";
import { sanitizeEmotionImpact, } from "./emotion-impact";
import { getLog, resolveReviewStatus, storeMemories, } from "./extraction-store";
import type { ExtractedMemory, ExtractionOpts, } from "./types";

/**
 * Extract memories from an AI response.
 * Uses the shared AUX runner (auxiliary role, 2s timeout, BYO-aware).
 * Returns extracted memories without storing them (caller decides when to store).
 * @param db
 * @param opts
 * @returns extracted memories; empty when the LLM call fails
 */
export async function extractMemories(
  db: Kysely<DB>,
  opts: ExtractionOpts,
): Promise<ExtractedMemory[]> {
  const { actorId, chatId, aiContent, userContent, config, userId, } = opts;

  const contextParts: string[] = [];
  if (userContent) { contextParts.push(`User: ${userContent}`,); }
  contextParts.push(`Assistant: ${aiContent}`,);
  const conversationContext = contextParts.join("\n",);

  // Pack template > systemPrompts.memory override > code default.
  const { prompt, params, } = await resolveClassifierPrompt({
    config,
    db,
    task: "memory",
    chatId,
  },);

  const fullPrompt = `${prompt}\n\nConversation:\n${conversationContext}`;
  const messages: GenerationMessage[] = [{ role: "user", content: fullPrompt, },];

  try {
    // Shared AUX policy via the task registry (2s timeout, BYO key, and the
    // 200-token cap — extraction returns a JSON array, larger than the
    // single-field classifiers); pack params win when selected.
    const response = await callAux("memory", config, db, messages, {
      userId,
      chatId,
      ...params,
    },);

    if (!response) {
      getLog().debug("Extraction AUX call failed",);
      return [];
    }

    const parsed = parseExtractionResponse(response.content,);
    if (!parsed) {
      getLog().debug("Failed to parse extraction response",);
      return [];
    }

    const result: ExtractedMemory[] = [];
    for (const m of parsed) {
      if (m.confidence >= 0.5 && m.content.length > 10) {
        // Validate the optional emotion-impact field: an LLM-hallucinated
        // shape is dropped, not the memory. Neutral normalizes to none.
        const emotionImpact = sanitizeEmotionImpact(m.emotionImpact,);
        result.push(emotionImpact ? { ...m, emotionImpact, } : m,);
      }
    }

    return result;
  } catch (error) {
    getLog().warn("Extraction failed", { error: asError(error,).message, actorId, chatId, },);
    return [];
  }
}

/**
 * Return the balanced JSON array starting at `start`, respecting quoted
 * strings and escapes so brackets inside memory text cannot close it early.
 * @param content
 * @param start
 * @returns balanced candidate or null
 */
function sliceBalancedArray(content: string, start: number,): string | null {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let index = start; index < content.length; index++) {
    const char = content[index];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (char === "\\") {
        escaped = true;
      } else if (char === '"') {
        inString = false;
      }

      continue;
    }

    if (char === '"') {
      inString = true;
    } else if (char === "[") {
      depth++;
    } else if (char === "]") {
      depth--;
      if (depth === 0) { return content.slice(start, index + 1,); }
    }
  }

  return null;
}

/**
 * Extract the first non-empty JSON array from a response. Scans balanced
 * brackets instead of a greedy regex so trailing prose or a second array
 * cannot swallow the first.
 * @param content
 * @returns parsed array, or null when no valid non-empty array exists
 */
function extractJsonArray(content: string,): ExtractedMemory[] | null {
  let searchFrom = 0;
  while (searchFrom < content.length) {
    const start = content.indexOf("[", searchFrom,);
    if (start === -1) { return null; }
    const candidate = sliceBalancedArray(content, start,);
    if (candidate) {
      const parsed = jsonParseOr<unknown>(candidate, null,);
      if (Array.isArray(parsed,) && parsed.length > 0) { return parsed as ExtractedMemory[]; }
    }

    searchFrom = start + 1;
  }

  return null;
}

/**
 * Parse the LLM extraction response into structured memories.
 * @param content
 * @returns parsed memories, or null when the payload held no array
 */
function parseExtractionResponse(content: string,): ExtractedMemory[] | null {
  const trimmed = content.trim();
  const fenceRe = /```(?:json)?\s*\n?([\s\S]*?)\n?```/;
  const fenced = fenceRe.exec(trimmed,)?.[1];
  if (fenced) {
    const parsed = extractJsonArray(fenced,);
    if (parsed) { return parsed; }
  }

  return extractJsonArray(trimmed,);
}

/**
 * Background extraction hook — call after generation completes.
 * Non-blocking: fires and forgets, errors are logged but don't propagate.
 * @param db
 * @param opts
 * @returns {Promise<void>}
 */
export async function extractAndStoreMemories(
  db: Kysely<DB>,
  opts: ExtractionOpts,
): Promise<void> {
  try {
    const memories = await extractMemories(db, opts,);
    if (memories.length > 0) {
      await storeMemories(db, opts.actorId, opts.chatId, memories, {
        sourceMessageIds: opts.sourceMessageIds ?? [opts.messageId,],
        sourceChatIds: opts.sourceChatIds ?? [opts.chatId,],
        extractionKind: opts.extractionKind ?? "single_response",
        reviewStatus: await resolveReviewStatus(db, opts,),
        userId: opts.userId ?? null,
      },);
    }
  } catch (error) {
    getLog().warn("Background extraction failed", { error: asError(error,).message, actorId: opts.actorId, },);
  }
}
