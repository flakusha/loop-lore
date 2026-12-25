// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for src/generation/max-tokens.ts — the shared maxTokens clamp.
 *
 * The clamp is the guard behind every path that ships an output budget to a
 * provider, so it is pinned here directly: an absurd request must come back
 * bounded by the model's own ceiling, and an unknown model must fall back to
 * the absolute ceiling instead of passing the request through.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { upsertModelCapabilities, } from "../admin/model-capabilities";
import type { DB, } from "../db/schema";
import { createTestDb, } from "../test-utils/create-test-db";
import { clampMaxTokens, clampMaxTokensToModelLimit, MAX_OUTPUT_TOKENS_CEILING, } from "./max-tokens";

let testDb: Kysely<DB>;
let testSqlite: Database;

beforeAll(async () => {
  const env = await createTestDb();
  testDb = env.db;
  testSqlite = env.sqlite;
},);

afterAll(() => {
  testSqlite.close();
},);

describe("clampMaxTokens", () => {
  test("keeps a budget under the ceiling", () => {
    expect(clampMaxTokens(512, MAX_OUTPUT_TOKENS_CEILING,),).toBe(512,);
  });

  test("clamps an absurd budget to the ceiling", () => {
    expect(clampMaxTokens(999_999_999, MAX_OUTPUT_TOKENS_CEILING,),).toBe(MAX_OUTPUT_TOKENS_CEILING,);
  });

  test("drops a budget no provider could honour", () => {
    expect(clampMaxTokens(0, MAX_OUTPUT_TOKENS_CEILING,),).toBeUndefined();
    expect(clampMaxTokens(-5, MAX_OUTPUT_TOKENS_CEILING,),).toBeUndefined();
    expect(clampMaxTokens(1.5, MAX_OUTPUT_TOKENS_CEILING,),).toBeUndefined();
    expect(clampMaxTokens(Number.NaN, MAX_OUTPUT_TOKENS_CEILING,),).toBeUndefined();
    expect(clampMaxTokens(undefined, MAX_OUTPUT_TOKENS_CEILING,),).toBeUndefined();
  });
});

describe("clampMaxTokensToModelLimit", () => {
  test("clamps to the model capability ceiling", async () => {
    await upsertModelCapabilities(testDb, "openai", [
      {
        id: "gpt-4o",
        contextWindow: 128_000,
        maxOutput: 16_384,
        toolCalling: true,
        thinking: false,
        modalities: ["text",],
        ownedBy: "openai",
      },
    ],);

    const clamped = await clampMaxTokensToModelLimit({
      requested: 999_999_999,
      db: testDb,
      provider: "openai",
      model: "gpt-4o",
    },);

    expect(clamped,).toBe(16_384,);
  });

  test("keeps a budget below the model ceiling untouched", async () => {
    await upsertModelCapabilities(testDb, "openai", [
      { id: "gpt-4o", contextWindow: 128_000, maxOutput: 16_384, },
    ],);

    const clamped = await clampMaxTokensToModelLimit({
      requested: 256,
      db: testDb,
      provider: "openai",
      model: "gpt-4o",
    },);

    expect(clamped,).toBe(256,);
  });

  test("falls back to the absolute ceiling for an unknown model", async () => {
    const clamped = await clampMaxTokensToModelLimit({
      requested: 999_999_999,
      db: testDb,
      provider: "openai",
      model: "not-in-the-registry",
    },);

    expect(clamped,).toBe(MAX_OUTPUT_TOKENS_CEILING,);
  });

  test("falls back to the absolute ceiling without a database handle", async () => {
    const clamped = await clampMaxTokensToModelLimit({
      requested: 999_999_999,
      db: null,
      provider: "openai",
      model: "gpt-4o",
    },);

    expect(clamped,).toBe(MAX_OUTPUT_TOKENS_CEILING,);
  });

  test("sends no budget when none was requested", async () => {
    const clamped = await clampMaxTokensToModelLimit({
      requested: undefined,
      db: testDb,
      provider: "openai",
      model: "gpt-4o",
    },);

    expect(clamped,).toBeUndefined();
  });
});
