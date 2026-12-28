// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { createI18nContext, } from "../../middleware/i18n";
import { renderMessage, } from "./i18n/system-message";
import type { ReviewIssue, } from "./review-format";
import { reviewIssue, reviewSections, } from "./review-i18n";

const en = createI18nContext("en",).t;
const de = createI18nContext("de",).t;

describe("reviewIssue", () => {
  test("carries the English text for the payload and the keyed message for the report", () => {
    const issue = reviewIssue("warning", "tags", "assistant.review.tooManyTags", { count: 3, cap: 2, },);
    expect(issue,).toMatchObject({
      field: "tags",
      issue: "Too many tags (3; cap 2)",
      severity: "warning",
      message: { key: "assistant.review.tooManyTags", params: { count: 3, cap: 2, }, },
    },);
  });
});

describe("reviewSections", () => {
  const issues: ReviewIssue[] = [
    reviewIssue("error", "name", "assistant.review.nameTooShort",),
    reviewIssue("info", "lore", "assistant.review.missingLore",),
    { field: "legacy", issue: "plain text", severity: "warning", },
  ];

  test("renders each severity group in order and leaves empty groups out", () => {
    const sections = reviewSections(issues,);
    expect(sections.errors,).toMatchObject({ key: "assistant.review.section", },);
    expect(sections.warnings,).toMatchObject({ key: "assistant.review.section", },);
    expect(sections.suggestions,).toMatchObject({ key: "assistant.review.section", },);
    const report = renderMessage({
      key: "assistant.review.report",
      params: { label: "World", name: "W", ...sections, },
    }, en,);

    expect(report,).toContain("**Errors (1):**",);
    expect(report,).toContain("- ❌ name: Name too short",);
    expect(report,).toContain("- ⚠️ legacy: plain text",);
    expect(report,).toContain("**Suggestions (1):**",);
    expect(report,).toContain("**Summary:** 1 errors, 1 warnings, 1 suggestions",);
  });

  test("translates a section and falls back to an empty string for a missing group", () => {
    const sections = reviewSections([issues[1]!,],);
    expect(sections.errors,).toBe("",);
    expect(sections.warnings,).toBe("",);
    const german = renderMessage({
      key: "assistant.review.report",
      params: { label: "Welt", name: "W", ...sections, },
    }, de,);

    expect(german,).toContain("Fehlende Lore",);
    expect(german,).not.toContain("Missing lore",);
  });
});
