// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Size limits for the explicit `prompt` array on the generation route.
 *
 * An explicit prompt bypasses the prompt assembler (build-prompt.ts returns
 * the array verbatim), so the assembler's own token budget never applies to
 * it. These caps bound what the server accepts before any provider work
 * starts.
 */

/**
 * Max messages in one explicit prompt array — the cap the request schemas use
 * for client-supplied lists (`maxItems: 200`, src/validation/schemas/chat.ts).
 */
export const MAX_PROMPT_MESSAGES = 200;

/**
 * Max characters in one prompt message — the cap the chat schema puts on
 * user-supplied prompt text (`maxLength: 20_000`, src/validation/schemas/chat.ts).
 */
export const MAX_PROMPT_MESSAGE_CHARS = 20_000;

/**
 * Max characters across the whole prompt array (message content + inline
 * image payloads): the assembler's default token budget (32_000 tokens,
 * src/assistant/prompt-assembler.ts) at the repo's 4 chars-per-token
 * estimate (src/chat/token-utils.ts).
 */
export const MAX_PROMPT_TOTAL_CHARS = 128_000;

/**
 * Validate an explicit prompt array against the size caps.
 * @param prompt - The client-supplied prompt array.
 * @returns An error message when the array is over the caps, else null.
 */
export function validatePromptArray(prompt: readonly unknown[],): string | null {
  if (prompt.length > MAX_PROMPT_MESSAGES) {
    return `prompt must have at most ${MAX_PROMPT_MESSAGES} messages`;
  }

  let totalChars = 0;
  for (const message of prompt) {
    if (message === null || typeof message !== "object") {
      return "prompt messages must be objects";
    }

    const entry = message as { content?: unknown; images?: unknown };
    if (typeof entry.content !== "string") {
      return "prompt message content must be a string";
    }

    if (entry.content.length > MAX_PROMPT_MESSAGE_CHARS) {
      return `prompt message content must be at most ${MAX_PROMPT_MESSAGE_CHARS} characters`;
    }

    totalChars += entry.content.length;

    if (entry.images !== undefined) {
      if (!Array.isArray(entry.images,)) {
        return "prompt images must be an array";
      }

      for (const image of entry.images) {
        const payload = (image ?? {}) as { base64?: unknown };
        if (typeof payload.base64 !== "string") {
          return "prompt image payload must be a base64 string";
        }

        totalChars += payload.base64.length;
      }
    }

    if (totalChars > MAX_PROMPT_TOTAL_CHARS) {
      return `prompt must be at most ${MAX_PROMPT_TOTAL_CHARS} characters in total`;
    }
  }

  return null;
}
