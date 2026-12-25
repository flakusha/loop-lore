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
    issues.push({ field: "alternate_greetings", issue: "No alternate greetings", severity: "info", },);
    return;
  }

  if (maxItems && greetings.length > maxItems) {
    issues.push({
      field: "alternate_greetings",
      issue: `Too many alternate greetings (${greetings.length}; cap ${maxItems})`,
      severity: "warning",
    },);
  }

  if (maxItemLength) {
    greetings.forEach((greeting, index,) => {
      if (greeting.length > maxItemLength) {
        issues.push({
          field: "alternate_greetings",
          issue: `Alternate greeting ${index + 1} is too long (${greeting.length} chars; cap ${maxItemLength})`,
          severity: "warning",
        },);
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
    issues.push({
      field: "tags",
      issue: `Too many tags (${tags.length}; cap ${maxItems})`,
      severity: "warning",
    },);
  }

  if (maxItemLength) {
    const oversized = tags.filter((tag,) => tag.length > maxItemLength).length;
    if (oversized > 0) {
      issues.push({
        field: "tags",
        issue: `${oversized} tag${oversized === 1 ? " exceeds" : "s exceed"} the length cap (${maxItemLength} chars)`,
        severity: "warning",
      },);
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
      issues.push({
        field,
        issue: `Prompt exceeds the shipped cap (~${tokens} tokens; cap ~${capTokens})`,
        severity: "warning",
      },);
    } else if (tokens >= Math.ceil(capTokens * 0.9,)) {
      issues.push({
        field,
        issue: `Prompt is near the shipped cap (~${tokens} tokens of ~${capTokens})`,
        severity: "warning",
      },);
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
