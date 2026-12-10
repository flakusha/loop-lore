// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Assistant Service — Rule-based MVP
 *
 * Keyword detection → predefined responses with confidence scores.
 * Designed to be swapped for LLM-backed agent runtime later.
 *
 * Response shape: { type: "suggestion" | "info" | "error", content: string, confidence: number }
 */

import type { Config, } from "../config/schema";
import { escapeRegExp, } from "../regex/escape";

/** */
export interface AssistantResponse {
  type: "suggestion" | "info" | "error";
  content: string;
  confidence: number;
}

/** */
export interface GenerateResponseParams {
  userInput: string;
  chatMode?: string;
  context?: Record<string, unknown>;
}

// Keyword → response map
const RESPONSE_MAP: Record<string, AssistantResponse[]> = {
  help: [
    {
      type: "info",
      content: "Try sending a message to start chatting. Type /help for commands.",
      confidence: 0.9,
    },
  ],
  hello: [{ type: "info", content: "Hello! How can I help you today?", confidence: 0.8, },],
  "/help": [
    {
      type: "info",
      content: "Commands: /help — this menu. /clear — clear chat. /stats — show chat stats.",
      confidence: 1,
    },
  ],
  lore: [
    {
      type: "suggestion",
      content: "Create a world with lore entries to build rich backstory for your characters.",
      confidence: 0.7,
    },
  ],
};

// Longest keyword first: the bare `"help"` keyword also matches the input
// `"/help"` (the leading `/` is a `\W` boundary), so a map-order scan returns
// the generic help copy and the `/help` menu entry is unreachable. Matching
// longest-first routes the command to its own entry.
const ORDERED_KEYWORDS: [string, AssistantResponse[],][] = Object.entries(RESPONSE_MAP,)
  .sort((a, b,) => b[0].length - a[0].length);

// TODO(perf): precompiled per-keyword patterns (static list — zero staleness
// risk); avoids a RegExp compile per keyword per request.
const ORDERED_PATTERNS: [RegExp, AssistantResponse[],][] = ORDERED_KEYWORDS.map(
  ([keyword, responses,],) => {
    const escaped = escapeRegExp(keyword,);
    return [new RegExp(String.raw`(?:^|\W)${escaped}\b`, "i",), responses,];
  },
);

/**
 * Generate an assistant response based on user input.
 * Returns null if no match found (no response needed).
 * @param params
 * @returns GenerateResponseParams
 */
export function generateResponse(params: GenerateResponseParams,): AssistantResponse | null {
  const { userInput, } = params;
  const lower = userInput.toLowerCase().trim();

  // Check exact matches first (word boundary or start of string); patterns
  // are precompiled at module scope (longest keyword first).
  for (const [pattern, responses,] of ORDERED_PATTERNS) {
    if (pattern.test(lower,)) {
      return responses[0] ?? null;
    }
  }

  return null;
}

/**
 * @param config
 * @returns void
 */
export function isAssistantEnabled(config: Config,): boolean {
  return config.assistant?.enabled ?? false;
}
