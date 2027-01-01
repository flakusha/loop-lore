// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Translatable pieces of the /review report: catalog-keyed issues and the
 * per-severity sections of the report. Split from `review-format.ts` so the
 * formatter itself stays a thin composer.
 */
import { createI18nContext, } from "../../middleware/i18n";
import { msg, renderMessage, } from "./i18n/system-message";
import type { SystemMessageParam, } from "./registry";
import type { ReviewIssue, } from "./review-format";

/** Report line prefix per severity. */
const SEVERITY_PREFIX: Record<ReviewIssue["severity"], string> = {
  error: "❌",
  warning: "⚠️",
  info: "💡",
};

/** Heading key per severity, interpolated with the group's count. */
const SEVERITY_HEADING: Record<ReviewIssue["severity"], string> = {
  error: "assistant.review.errorsHeading",
  warning: "assistant.review.warningsHeading",
  info: "assistant.review.suggestionsHeading",
};

/**
 * An issue whose text comes from a catalog key: the English render rides the
 * payload (`issue`), the descriptor renders the report per locale.
 * @param severity - error, warning or info
 * @param field - The reviewed field name (an identifier, kept as-is)
 * @param key - quoted `assistant.review.*` catalog key
 * @param params - values interpolated as `{name}`
 */
export function reviewIssue(
  severity: ReviewIssue["severity"],
  field: string,
  key: string,
  params?: Readonly<Record<string, SystemMessageParam>>,
): ReviewIssue {
  const message = msg(key, params,);
  return {
    field,
    issue: renderMessage(message, createI18nContext("en",).t,),
    severity,
    message,
  };
}

/** The report's per-severity sections (empty string when a group is empty) and its summary line. */
export function reviewSections(
  issues: ReviewIssue[],
): Record<"errors" | "warnings" | "suggestions" | "summary", SystemMessageParam> {
  const group = (severity: ReviewIssue["severity"],): ReviewIssue[] => issues.filter((i,) => i.severity === severity);
  const section = (severity: ReviewIssue["severity"],): SystemMessageParam => {
    const members = group(severity,);
    return members.length === 0
      ? ""
      : msg("assistant.review.section", {
        heading: msg(SEVERITY_HEADING[severity], { count: members.length, },),
        lines: members.map((i,) =>
          msg("assistant.review.issueLine", {
            prefix: SEVERITY_PREFIX[severity],
            field: i.field,
            issue: i.message ?? i.issue,
          },)
        ),
      },);
  };

  return {
    errors: section("error",),
    warnings: section("warning",),
    suggestions: section("info",),
    summary: msg("assistant.review.summary", {
      errors: group("error",).length,
      warnings: group("warning",).length,
      info: group("info",).length,
    },),
  };
}
