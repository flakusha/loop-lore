// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /review character data-cap checks: alternate greetings, tags, and prompt
 * token caps, using the shipped validator constants as the single source.
 */

import { cardTags, } from "../../characters/card-settings";
import { parseAlternateGreetings, } from "../../characters/greetings";
import { CONSTRAINTS, } from "../../characters/validator/constants";
import { estimateTokens, } from "../../chat/token-utils";
import type { ReviewIssue, } from "./review-format";
import { reviewIssue, } from "./review-i18n";

/** Prompt fields checked against their shipped character length caps. */
type PromptCharacterFields = {
  system_prompt: string | null;
  post_history_instructions: string | null;
  mes_example: string | null;
  scenario: string | null;
  welcome_message: string | null;
};

/** Flag missing/over-cap alternate greetings using the shipped validator caps. */
function inspectAlternateGreetings(
  raw: unknown,
  issues: ReviewIssue[],
): void {
  const maxItems = CONSTRAINTS["alternate_greetings"]?.maxItems;
  const maxItemLength = CONSTRAINTS["alternate_greetings"]?.maxItemLength;
  const greetings = parseAlternateGreetings(raw,);
  if (greetings.length === 0) {
    issues.push(reviewIssue("info", "alternate_greetings", "assistant.review.noAlternateGreetings",),);
    return;
  }

  if (maxItems && greetings.length > maxItems) {
    issues.push(reviewIssue("warning", "alternate_greetings", "assistant.review.tooManyGreetings", {
      count: greetings.length,
      cap: maxItems,
    },),);
  }

  if (maxItemLength) {
    greetings.forEach((greeting, index,) => {
      if (greeting.length > maxItemLength) {
        issues.push(reviewIssue("warning", "alternate_greetings", "assistant.review.greetingTooLong", {
          index: index + 1,
          length: greeting.length,
          cap: maxItemLength,
        },),);
      }
    },);
  }
}

/** Flag excessive/oversized tags stored in the card settings blob. */
function inspectTags(settings: string | null, issues: ReviewIssue[],): void {
  const maxItems = CONSTRAINTS["tags"]?.maxItems;
  const maxItemLength = CONSTRAINTS["tags"]?.maxItemLength;
  const tags = cardTags(settings,) ?? [];
  if (maxItems && tags.length > maxItems) {
    issues.push(reviewIssue("warning", "tags", "assistant.review.tooManyTags", {
      count: tags.length,
      cap: maxItems,
    },),);
  }

  if (maxItemLength) {
    const oversized = tags.filter((tag,) => tag.length > maxItemLength).length;
    if (oversized > 0) {
      issues.push(reviewIssue(
        "warning",
        "tags",
        oversized === 1 ? "assistant.review.tagExceedsCap" : "assistant.review.tagsExceedCap",
        { count: oversized, cap: maxItemLength, },
      ),);
    }
  }
}

/** Warn when prompt fields approach or exceed the shipped length caps (~4 chars/token). */
function inspectPromptCaps(character: PromptCharacterFields, issues: ReviewIssue[],): void {
  const fields = [
    "system_prompt",
    "post_history_instructions",
    "mes_example",
    "scenario",
    "welcome_message",
  ] as const;

  for (const field of fields) {
    const text = character[field];
    const maxChars = CONSTRAINTS[field]?.maxLength;
    if (!text || !maxChars) { continue; }
    const capTokens = Math.ceil(maxChars / 4,);
    const tokens = estimateTokens(text,);
    if (tokens > capTokens) {
      issues.push(reviewIssue("warning", field, "assistant.review.promptExceedsCap", {
        tokens,
        cap: capTokens,
      },),);
    } else if (tokens >= Math.ceil(capTokens * 0.9,)) {
      issues.push(reviewIssue("warning", field, "assistant.review.promptNearCap", {
        tokens,
        cap: capTokens,
      },),);
    }
  }
}

/**
 * Run the character cap/content checks into the shared review issue list.
 * @param character - actor row fields needed by the checks
 * @param issues - review issue accumulator
 */
export function inspectCharacterChecks(
  character: PromptCharacterFields & { alternate_greetings: unknown; settings: string | null },
  issues: ReviewIssue[],
): void {
  inspectAlternateGreetings(character.alternate_greetings, issues,);
  inspectTags(character.settings, issues,);
  inspectPromptCaps(character, issues,);
}
