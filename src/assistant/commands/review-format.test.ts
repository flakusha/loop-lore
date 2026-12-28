// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Tests for the shared review-report formatter. */
import { describe, expect, test, } from "bun:test";
import { createI18nContext, } from "../../middleware/i18n";
import { renderMessage, } from "./i18n/system-message";
import { formatReviewReport, type ReviewIssue, } from "./review-format";

const en = createI18nContext("en",).t;

describe("formatReviewReport", () => {
  test("clean report celebrates the entity", () => {
    const out = renderMessage(formatReviewReport("Character", "Lyra", [],), en,);
    expect(out,).toContain("**Character Review: Lyra**",);
    expect(out,).toContain("well-defined",);
  });

  test("groups by severity with counts and summary", () => {
    const issues: ReviewIssue[] = [
      { field: "name", issue: "missing", severity: "error", },
      { field: "avatar", issue: "blurry", severity: "warning", },
      { field: "lore", issue: "could expand", severity: "info", },
    ];

    const out = renderMessage(formatReviewReport("World", "Aether", issues,), en,);
    expect(out,).toContain("**Errors (1):**",);
    expect(out,).toContain("- ❌ name: missing",);
    expect(out,).toContain("**Warnings (1):**",);
    expect(out,).toContain("- ⚠️ avatar: blurry",);
    expect(out,).toContain("**Suggestions (1):**",);
    expect(out,).toContain("- 💡 lore: could expand",);
    expect(out,).toContain("**Summary:** 1 errors, 1 warnings, 1 suggestions",);
  });

  test("omits empty severity sections", () => {
    const out = renderMessage(
      formatReviewReport("Location", "Tavern", [
        { field: "name", issue: "missing", severity: "error", },
      ],),
      en,
    );

    expect(out,).toContain("**Errors (1):**",);
    expect(out,).not.toContain("Warnings",);
    expect(out,).not.toContain("Suggestions",);
  });
});
