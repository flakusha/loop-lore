// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { inspectCharacterChecks, } from "./review-checks";
import type { ReviewIssue, } from "./review-format";

function character(overrides: Record<string, unknown> = {},) {
  return {
    alternate_greetings: null,
    settings: null,
    system_prompt: null,
    post_history_instructions: null,
    mes_example: null,
    scenario: null,
    welcome_message: null,
    ...overrides,
  } as Parameters<typeof inspectCharacterChecks>[0];
}

describe("inspectCharacterChecks", () => {
  test("flags missing alternate greetings and clean prompts produce nothing else", () => {
    const issues: ReviewIssue[] = [];
    inspectCharacterChecks(character(), issues,);

    expect(issues,).toMatchObject([
      { field: "alternate_greetings", issue: "No alternate greetings", severity: "info", },
    ],);
  });

  test("warns on over-cap alternate greetings and oversized entries", () => {
    const greetings = [...Array.from({ length: 10, }, () => "hi",), "x".repeat(5001,),];
    const issues: ReviewIssue[] = [];
    inspectCharacterChecks(
      character({ alternate_greetings: JSON.stringify(greetings,), },),
      issues,
    );

    expect(issues,).toMatchObject([
      {
        field: "alternate_greetings",
        issue: "Too many alternate greetings (11; cap 10)",
        severity: "warning",
      },
      {
        field: "alternate_greetings",
        issue: "Alternate greeting 11 is too long (5001 chars; cap 5000)",
        severity: "warning",
      },
    ],);
  });

  test("malformed or non-array alternate greetings parse as none", () => {
    for (const raw of ["not json", "  ", JSON.stringify(["", 3, "   ",],), { nope: true, },]) {
      const issues: ReviewIssue[] = [];
      inspectCharacterChecks(character({ alternate_greetings: raw, },), issues,);

      expect(issues,).toMatchObject([
        { field: "alternate_greetings", issue: "No alternate greetings", severity: "info", },
      ],);
    }
  });

  test("flags oversized tag lists and oversized tags from card settings", () => {
    const tags = [...Array.from({ length: 20, }, (_, i,) => `tag-${i}`,), "z".repeat(33,),];
    const issues: ReviewIssue[] = [];
    inspectCharacterChecks(
      character({
        alternate_greetings: ["hi",],
        settings: JSON.stringify({ tags, },),
      },),
      issues,
    );

    expect(issues,).toMatchObject([
      { field: "tags", issue: "Too many tags (21; cap 20)", severity: "warning", },
      { field: "tags", issue: "1 tag exceeds the length cap (32 chars)", severity: "warning", },
    ],);
  });

  test("pluralizes the oversized-tag warning and ignores clean settings", () => {
    const oversized: ReviewIssue[] = [];
    inspectCharacterChecks(
      character({
        alternate_greetings: ["hi",],
        settings: JSON.stringify({ tags: ["a".repeat(33,), "b".repeat(33,),], },),
      },),
      oversized,
    );

    expect(oversized,).toMatchObject([
      { field: "tags", issue: "2 tags exceed the length cap (32 chars)", severity: "warning", },
    ],);

    const clean: ReviewIssue[] = [];
    inspectCharacterChecks(
      character({ alternate_greetings: ["hi",], settings: "not json", },),
      clean,
    );

    expect(clean,).toMatchObject([],);
  });

  test("warns when prompt tokens approach or exceed the shipped caps", () => {
    const issues: ReviewIssue[] = [];
    inspectCharacterChecks(
      character({
        alternate_greetings: ["hi",],
        system_prompt: "a".repeat(10001,),
        scenario: "a".repeat(4500,),
        welcome_message: "a".repeat(5001,),
      },),
      issues,
    );

    expect(issues,).toMatchObject([
      {
        field: "system_prompt",
        issue: "Prompt exceeds the shipped cap (~2501 tokens; cap ~2500)",
        severity: "warning",
      },
      {
        field: "scenario",
        issue: "Prompt is near the shipped cap (~1125 tokens of ~1250)",
        severity: "warning",
      },
      {
        field: "welcome_message",
        issue: "Prompt exceeds the shipped cap (~1251 tokens; cap ~1250)",
        severity: "warning",
      },
    ],);
  });

  test("appends to the shared issue list without disturbing earlier entries", () => {
    const existing: ReviewIssue = { field: "name", issue: "Missing", severity: "error", };
    const issues: ReviewIssue[] = [existing,];
    inspectCharacterChecks(character({ alternate_greetings: ["hi",], },), issues,);

    expect(issues,).toMatchObject([existing,],);
    inspectCharacterChecks(character(), issues,);
    expect(issues,).toMatchObject([
      existing,
      { field: "alternate_greetings", issue: "No alternate greetings", severity: "info", },
    ],);
  });
});
