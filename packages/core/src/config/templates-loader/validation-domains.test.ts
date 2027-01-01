// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Direct behavioural tests for the `character` domain validator
 * (`validateCharacterConfig`), including the legal-content-rating regression
 * where every non-sfw rating used to throw at load time.
 */
import { describe, expect, test, } from "bun:test";
import { VALID_CONTENT_RATINGS, } from "../../../../../src/characters/validator/constants";
import { validateCharacterConfig, } from "./validation-domains";

const RATING_LIST = VALID_CONTENT_RATINGS.join("|",);

function expectThrowExact(
  raw: Record<string, unknown>,
  expected: new(message: string,) => Error,
  message: string,
): void {
  try {
    validateCharacterConfig(raw,);
  } catch (error) {
    expect(error,).toBeInstanceOf(expected,);
    expect((error as Error).message,).toBe(message,);
    return;
  }

  throw new Error(`expected ${expected.name}: ${message}`,);
}

describe("validateCharacterConfig", () => {
  test("accepts absent, undefined and empty templates", () => {
    expect(() => validateCharacterConfig({},)).not.toThrow();
    expect(() => validateCharacterConfig({ templates: undefined, },)).not.toThrow();
    expect(() => validateCharacterConfig({ templates: [], },)).not.toThrow();
  });

  test("accepts a minimal entry and explicitly undefined optional fields", () => {
    expect(() => validateCharacterConfig({ templates: [{ name: "Hero", },], },)).not.toThrow();
    expect(() =>
      validateCharacterConfig({
        templates: [{ name: "Hero", description: undefined, content_rating: undefined, },],
      },)
    ).not.toThrow();
  });

  test("accepts string descriptions including empty string", () => {
    expect(() =>
      validateCharacterConfig({
        templates: [{ name: "Hero", description: "", },],
      },)
    ).not.toThrow();
  });

  test("accepts a legal non-sfw rating as positive control", () => {
    expect(() =>
      validateCharacterConfig({
        templates: [{ name: "Hero", description: "Bio", content_rating: "nsfw_mild", },],
      },)
    ).not.toThrow();
  });

  test("accepts every legal content rating", () => {
    for (const rating of VALID_CONTENT_RATINGS) {
      expect(() =>
        validateCharacterConfig({
          templates: [{ name: "Hero", content_rating: rating, },],
        },)
      ).not.toThrow();
    }
  });

  test("rejects non-array templates", () => {
    for (const templates of ["Hero", 42, { name: "Hero", }, null,]) {
      expectThrowExact(
        { templates, },
        Error,
        "templates must be an array of character template objects",
      );
    }
  });

  test("rejects non-object template entries", () => {
    for (const entry of [null, undefined, 42, "Hero", true,]) {
      expectThrowExact({ templates: [entry,], }, Error, "templates[0] must be an object",);
    }

    expectThrowExact(
      { templates: [{ name: "Hero", }, null,], },
      Error,
      "templates[1] must be an object",
    );
  });

  test("rejects missing, empty or non-string names", () => {
    for (const entry of [{}, { name: "", }, { name: 42, }, { name: null, }, [],]) {
      expectThrowExact(
        { templates: [entry,], },
        TypeError,
        "templates[0].name must be a non-empty string",
      );
    }

    expectThrowExact(
      { templates: [{ name: "Hero", }, { name: "", },], },
      TypeError,
      "templates[1].name must be a non-empty string",
    );
  });

  test("rejects non-string descriptions", () => {
    for (const description of [42, null, {}, [],]) {
      expectThrowExact(
        { templates: [{ name: "Hero", description, },], },
        TypeError,
        "templates[0].description must be a string",
      );
    }
  });

  test("rejects illegal content ratings including removed legacy values", () => {
    for (const rating of ["", "questionable", "explicit", "SFW", "nsfw",]) {
      expectThrowExact(
        { templates: [{ name: "Hero", content_rating: rating, },], },
        TypeError,
        `templates[0].content_rating must be one of ${RATING_LIST}, got ${JSON.stringify(rating,)}`,
      );
    }
  });

  test("rejects non-string content ratings with serialized got value", () => {
    for (const rating of [42, null, {}, ["sfw",],]) {
      expectThrowExact(
        { templates: [{ name: "Hero", content_rating: rating, },], },
        TypeError,
        `templates[0].content_rating must be one of ${RATING_LIST}, got ${JSON.stringify(rating,)}`,
      );
    }

    expectThrowExact(
      { templates: [{ name: "Hero", }, { name: "Hero 2", content_rating: "bogus", },], },
      TypeError,
      `templates[1].content_rating must be one of ${RATING_LIST}, got "bogus"`,
    );
  });
});
