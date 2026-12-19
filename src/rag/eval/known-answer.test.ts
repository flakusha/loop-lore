// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { GoldenSuite, } from "./golden/types";
import { loadKnownAnswerFixtures, parseJsonl, toGoldenSuite, } from "./known-answer";
import { runSuite, summarizeRanks, } from "./runner";

describe("known-answer fixtures", () => {
  const fixtures = loadKnownAnswerFixtures();

  test("ships 30+ unique questions backed by known chunks", () => {
    expect(fixtures.questions.length,).toBeGreaterThanOrEqual(30,);
    const questionIds = new Set(fixtures.questions.map((question,) => question.id),);
    expect(questionIds.size,).toBe(fixtures.questions.length,);

    const chunkIds = new Set(fixtures.chunks.map((chunk,) => chunk.id),);
    for (const question of fixtures.questions) {
      expect(question.expectedChunkIds.length,).toBeGreaterThan(0,);
      for (const chunkId of question.expectedChunkIds) {
        expect(chunkIds.has(chunkId,),).toBe(true,);
      }
    }
  });

  test("converts to the shared golden suite", () => {
    const suite = toGoldenSuite(fixtures,);
    expect(suite.queries.length,).toBe(fixtures.questions.length,);
    expect(suite.queries[0]?.expectedDocIds,).toEqual(["doc-tavern",],);
  });

  test("rejects unknown chunk references", () => {
    expect(() =>
      toGoldenSuite({
        chunks: [],
        questions: [{ id: "q-x", query: "x", expectedChunkIds: ["missing",], },],
      },)
    ).toThrow(/unknown chunk/,);
  });
});

describe("parseJsonl", () => {
  test("skips blank lines and reports the bad line", () => {
    expect(parseJsonl<{ a: number }>('{"a":1}\n\n{"a":2}\n',),).toEqual([{ a: 1, }, { a: 2, },],);
    expect(() => parseJsonl<unknown>('{"a":1}\nnope\n', "fixture",)).toThrow(/fixture:2: invalid JSON/,);
  });
});

describe("summarizeRanks", () => {
  test("perfect retrieval scores 1 across the board", async () => {
    const suite: GoldenSuite = {
      name: "perfect",
      queries: [
        { id: "a", query: "a", expectedDocIds: ["x",], tags: [], },
        { id: "b", query: "b", expectedDocIds: ["y",], tags: [], },
      ],
    };

    const expected = new Map(suite.queries.map((query,) => [query.query, query.expectedDocIds,] as const),);
    const results = await runSuite(suite, async (query,) => expected.get(query,) ?? [],);

    expect(summarizeRanks(results,),).toEqual({ total: 2, hitAt1: 1, hitAt3: 1, mrr: 1, },);
  });

  test("ranks a second-place hit and a miss", async () => {
    const suite: GoldenSuite = {
      name: "mixed",
      queries: [
        { id: "a", query: "a", expectedDocIds: ["x",], tags: [], },
        { id: "b", query: "b", expectedDocIds: ["y",], tags: [], },
      ],
    };

    const results = await runSuite(suite, async (query,) => query === "a" ? ["z", "x",] : ["z",],);
    const report = summarizeRanks(results,);

    expect(report.hitAt1,).toBe(0,);
    expect(report.hitAt3,).toBe(0.5,);
    expect(report.mrr,).toBe(0.25,);
  });

  test("an expected hit beyond rank 3 misses hit@3", async () => {
    const suite: GoldenSuite = {
      name: "deep",
      queries: [{ id: "a", query: "a", expectedDocIds: ["x",], tags: [], },],
    };

    const results = await runSuite(suite, async () => ["1", "2", "3", "x",],);
    expect(summarizeRanks(results,).hitAt3,).toBe(0,);
  });

  test("empty run reports zeros", () => {
    expect(summarizeRanks([],),).toEqual({ total: 0, hitAt1: 0, hitAt3: 0, mrr: 0, },);
  });
});
