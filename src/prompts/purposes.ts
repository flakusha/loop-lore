// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Known LLM prompt purposes — the typed set of generation domains resolved
 * through {@link resolveSystemPrompt}.
 *
 * Custom purposes remain legal: configs may define `systemPrompts.<custom>`
 * under any key name and consumers may resolve them, but the purposes
 * below are first-class and type-checked.
 *
 * Legacy purposes (chat/summarize/imagePrompt/ooc) are retained for backward
 * compatibility and documented as dormant — no runtime consumer today (actors
 * define their own `system_prompt`; SD image prompts use the image template
 * system, not this registry).
 */
export const PROMPT_PURPOSES = [
  "chat",
  "summarize",
  "imagePrompt",
  "ooc", // legacy
  "assistant",
  "gm",
  "nsfw",
  "nsfwPolicy",
  "nsfwPolicySfw", // SFW-only variant injected when NSFW is disallowed
  "vn",
  "vnChoices", // generation domains
  "vnQuestions",
  "transition",
  "intent",
  "memory", // aux classifiers
  "gmTool", // aux classifier
  "moderation", // aux classifier
  "injectionCheck", // aux classifier (prompt-injection confirm)
  "carriage", // aux generation (hidden carriage authoring)
  "promptAnalysis", // aux classifier (prompt quality analysis)
  "chatTitle", // aux generation (chat title suggestion)
  "ragAsk", // aux generation (RAG question answering)
  "caption", // aux generation (image alt-text captioning)
] as const;

/** Union of the known, typed prompt purposes. */
export type PromptPurpose = (typeof PROMPT_PURPOSES)[number];
