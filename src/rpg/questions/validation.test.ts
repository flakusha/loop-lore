// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for RPG question payload validation (pure, no DB).
 *
 * Covers resolveAnswer for choice/free_text/numeric input kinds plus
 * assertValidEffect shape checks.
 */
import { describe, expect, test, } from "bun:test";
import type { Selectable, } from "kysely";
import { RpgQuestionInputKind, } from "../../db/enums-story";
import type { DB, } from "../../db/schema";
import { QuestionError, } from "./types";
import {
  assertValidEffect,
  FREE_TEXT_MAX_LENGTH,
  resolveAnswer,
} from "./validation";

type QuestionRow = Selectable<DB["rpg_questions"]>;

function questionRow(overrides: Partial<QuestionRow> = {},): QuestionRow {
  return {
    id: "q1",
    chat_id: "chat-1",
    actor_id: "actor-1",
    type: "choice",
    prompt: "Pick one",
    options: "[]",
    time_limit: null,
    required_choice: 1,
    status: "open",
    selected_option_id: null,
    created_at: "2026-01-01 00:00:00",
    answered_at: null,
    input_kind: RpgQuestionInputKind.Choice,
    answer_value: null,
    min_value: null,
    max_value: null,
    effect: "{}",
    ...overrides,
  };
}

function captureError(fn: () => unknown,): QuestionError {
  try {
    fn();
  } catch (error) {
    if (error instanceof QuestionError) {
      return error;
    }

    throw error;
  }

  throw new Error("expected QuestionError",);
}

const options = [
  { id: "opt-1", text: "Open the door", },
  { id: "opt-2", text: "Walk away", },
];

describe("resolveAnswer — choice", () => {
  test("resolves a known option to its id and display text", () => {
    const row = questionRow();
    const result = resolveAnswer(row, options, { optionId: "opt-2", }, "q1",);

    expect(result,).toEqual({
      selectedOptionId: "opt-2",
      answerValue: null,
      display: "Walk away",
    },);
  });

  test("rejects a missing optionId as invalid_input", () => {
    const row = questionRow();
    const error = captureError(() => resolveAnswer(row, options, {}, "q1",));

    expect(error.code,).toBe("invalid_input",);
    expect(error.message,).toBe("optionId is required for choice questions",);
  });

  test("rejects an unknown option id as invalid_option", () => {
    const row = questionRow();
    const error = captureError(
      () => resolveAnswer(row, options, { optionId: "opt-404", }, "q1",),
    );

    expect(error.code,).toBe("invalid_option",);
    expect(error.message,).toBe("Invalid option for question q1: opt-404",);
  });
});

describe("resolveAnswer — free_text", () => {
  const row = questionRow({ input_kind: RpgQuestionInputKind.FreeText, },);

  test("trims surrounding whitespace and mirrors value/display", () => {
    const result = resolveAnswer(row, [], { value: "  hello world  ", }, "q1",);

    expect(result,).toEqual({
      selectedOptionId: null,
      answerValue: "hello world",
      display: "hello world",
    },);
  });

  test("accepts a value at exactly the length cap", () => {
    const value = "a".repeat(FREE_TEXT_MAX_LENGTH,);
    const result = resolveAnswer(row, [], { value, }, "q1",);

    expect(result.answerValue,).toBe(value,);
    expect(result.display,).toBe(value,);
  });

  test("rejects blank and whitespace-only strings", () => {
    for (const value of ["", "   ", "\n\t ",]) {
      const error = captureError(() => resolveAnswer(row, [], { value, }, "q1",));
      expect(error.code,).toBe("invalid_input",);
      expect(error.message,).toBe("value must not be empty",);
    }
  });

  test("rejects a non-string value", () => {
    const error = captureError(() => resolveAnswer(row, [], { value: 42, }, "q1",));

    expect(error.code,).toBe("invalid_input",);
    expect(error.message,).toBe("value must be a string for free_text questions",);
  });

  test("rejects a value over the length cap", () => {
    const value = "a".repeat(FREE_TEXT_MAX_LENGTH + 1,);
    const error = captureError(() => resolveAnswer(row, [], { value, }, "q1",));

    expect(error.code,).toBe("invalid_input",);
    expect(error.message,).toBe(
      `value must be at most ${FREE_TEXT_MAX_LENGTH} characters`,
    );
  });

  test("rejects missing/null value", () => {
    for (const answer of [{}, { value: null, },]) {
      const error = captureError(() => resolveAnswer(row, [], answer as never, "q1",));
      expect(error.code,).toBe("invalid_input",);
      expect(error.message,).toBe("value is required for free_text questions",);
    }
  });
});

describe("resolveAnswer — numeric", () => {
  const row = questionRow({ input_kind: RpgQuestionInputKind.Numeric, },);

  test("parses numeric strings and trims them", () => {
    const result = resolveAnswer(row, [], { value: " 42 ", }, "q1",);

    expect(result,).toEqual({
      selectedOptionId: null,
      answerValue: "42",
      display: "42",
    },);
  });

  test("accepts finite numbers and decimal strings", () => {
    expect(resolveAnswer(row, [], { value: 3.5, }, "q1",).answerValue,).toBe("3.5",);
    expect(resolveAnswer(row, [], { value: "-2.25", }, "q1",).answerValue,).toBe("-2.25",);
  });

  test("rejects unparseable, blank, and non-finite values", () => {
    for (const value of ["", "   ", "abc", Number.NaN, Number.POSITIVE_INFINITY,]) {
      const error = captureError(() => resolveAnswer(row, [], { value, }, "q1",));
      expect(error.code,).toBe("invalid_value",);
      expect(error.message,).toContain("value must be a finite number",);
    }
  });

  test("enforces stored min/max bounds inclusively", () => {
    const bounded = questionRow({
      input_kind: RpgQuestionInputKind.Numeric,
      min_value: 1,
      max_value: 10,
    },);

    expect(resolveAnswer(bounded, [], { value: 1, }, "q1",).answerValue,).toBe("1",);
    expect(resolveAnswer(bounded, [], { value: 10, }, "q1",).answerValue,).toBe("10",);

    const below = captureError(() => resolveAnswer(bounded, [], { value: 0, }, "q1",));
    expect(below.code,).toBe("invalid_value",);
    expect(below.message,).toBe("value must be at least 1",);

    const above = captureError(() => resolveAnswer(bounded, [], { value: 11, }, "q1",));
    expect(above.code,).toBe("invalid_value",);
    expect(above.message,).toBe("value must be at most 10",);
  });

  test("applies bounds independently when only one is stored", () => {
    const minOnly = questionRow({
      input_kind: RpgQuestionInputKind.Numeric,
      min_value: -5,
    },);

    expect(resolveAnswer(minOnly, [], { value: 1000, }, "q1",).answerValue,).toBe("1000",);
    expect(captureError(() => resolveAnswer(minOnly, [], { value: -6, }, "q1",)).code,)
      .toBe("invalid_value",);

    const maxOnly = questionRow({
      input_kind: RpgQuestionInputKind.Numeric,
      max_value: 5,
    },);

    expect(resolveAnswer(maxOnly, [], { value: -1000, }, "q1",).answerValue,).toBe("-1000",);
    expect(captureError(() => resolveAnswer(maxOnly, [], { value: 6, }, "q1",)).code,)
      .toBe("invalid_value",);
  });
});

describe("assertValidEffect", () => {
  test("accepts an empty effect and valid quest/grant effects", () => {
    expect(() => assertValidEffect({},)).not.toThrow();
    expect(
      () =>
        assertValidEffect({
          quest: { questId: "quest-1", progressDelta: 2, complete: true, },
          grantItemId: "item-1",
        },),
    ).not.toThrow();

    expect(() => assertValidEffect({ quest: { questId: "quest-1", }, },)).not.toThrow();
  });

  test("rejects empty or non-string quest ids", () => {
    for (const questId of ["", "   ", 42,]) {
      const error = captureError(() => assertValidEffect({ quest: { questId: questId as string, }, },));
      expect(error.code,).toBe("invalid_input",);
      expect(error.message,).toBe("Effect quest id must not be empty",);
    }
  });

  test("rejects non-integer or non-finite progressDelta", () => {
    for (const progressDelta of [Number.NaN, Number.POSITIVE_INFINITY, 1.5,]) {
      const error = captureError(() => assertValidEffect({ quest: { questId: "quest-1", progressDelta, }, },));
      expect(error.code,).toBe("invalid_input",);
      expect(error.message,).toBe("Effect quest progressDelta must be a finite integer",);
    }
  });

  test("rejects non-boolean complete", () => {
    const error = captureError(() =>
      assertValidEffect({
        quest: { questId: "quest-1", complete: "yes" as unknown as boolean, },
      },)
    );

    expect(error.code,).toBe("invalid_input",);
    expect(error.message,).toBe("Effect quest complete must be a boolean",);
  });

  test("rejects empty or non-string grantItemId", () => {
    for (const grantItemId of ["", "   ", 7,]) {
      const error = captureError(() => assertValidEffect({ grantItemId: grantItemId as string, },));
      expect(error.code,).toBe("invalid_input",);
      expect(error.message,).toBe("Effect grantItemId must not be empty",);
    }
  });
});
