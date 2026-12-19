// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import type { GoldenChunk, GoldenSuite, KnownAnswerQuestion, } from "./golden/types";
import { runSuite, summarizeRun, } from "./runner";

function loadJsonl<T,>(file: string,): T[] {
  const raw = readFileSync(new URL(`./golden/${file}`, import.meta.url,), "utf8",);
  return raw.split("\n",).map((line,) => line.trim()).filter((line,) => line.length > 0)
    .map((line,) => JSON.parse(line,) as T);
}

const chunks = loadJsonl<GoldenChunk>("chunks.jsonl",);
const questions = loadJsonl<KnownAnswerQuestion>("questions.jsonl",);

function tokenSet(text: string,): Set<string> {
  return new Set(text.toLowerCase().match(/[\p{L}\p{N}]+/gu,) ?? [],);
}

describe("known-answer golden fixture", () => {
  test("has 30+ questions with expected answers and valid chunk/doc ids", () => {
    expect(chunks.length,).toBeGreaterThanOrEqual(10,);
    expect(questions.length,).toBeGreaterThanOrEqual(30,);

    const chunkById = new Map(chunks.map((chunk,) => [chunk.chunkId, chunk,] as const),);
    expect(chunkById.size,).toBe(chunks.length,);
    const chunkDocIds = new Set(chunks.map((chunk,) => chunk.documentId),);
    for (const chunk of chunks) {
      expect(chunk.chunkId.trim().length,).toBeGreaterThan(0,);
      expect(chunk.documentId.trim().length,).toBeGreaterThan(0,);
      expect(chunk.title.trim().length,).toBeGreaterThan(0,);
      expect(chunk.content.trim().length,).toBeGreaterThan(0,);
      expect(chunkDocIds.has(chunk.documentId,),).toBe(true,);
    }

    const questionIds = new Set<string>();
    for (const question of questions) {
      expect(questionIds.has(question.id,),).toBe(false,);
      questionIds.add(question.id,);
      expect(question.query.trim().length,).toBeGreaterThan(0,);
      expect(question.expectedAnswer.trim().length,).toBeGreaterThan(0,);
      expect(question.expectedDocIds.length,).toBeGreaterThan(0,);
      expect(question.expectedChunkIds?.length ?? 0,).toBeGreaterThan(0,);
      expect(question.tags.length,).toBeGreaterThan(0,);
      for (const docId of question.expectedDocIds) {
        expect(chunkDocIds.has(docId,),).toBe(true,);
      }

      for (const chunkId of question.expectedChunkIds ?? []) {
        const chunk = chunkById.get(chunkId,);
        expect(chunk,).toBeDefined();
        expect(question.expectedDocIds.includes(chunk!.documentId,),).toBe(true,);
      }
    }
  });

  test("runSuite and summarizeRun emit hit@1, hit@3, MRR and recall@5", async () => {
    const suite: GoldenSuite = {
      name: "synthetic",
      queries: [
        { id: "q1", query: "one", expectedDocIds: ["a",], tags: ["synthetic",], },
        { id: "q2", query: "two", expectedDocIds: ["c",], tags: ["synthetic",], },
        { id: "q3", query: "three", expectedDocIds: ["z",], tags: ["synthetic",], },
      ],
    };

    const actual: Record<string, string[]> = {
      one: ["a", "b",],
      two: ["x", "y", "c",],
      three: ["x", "y", "w", "z",],
    };

    const results = await runSuite(suite, (query,) => Promise.resolve(actual[query] ?? [],),);
    expect(results,).toHaveLength(3,);

    expect(results[0]!.hitAt1,).toBe(1,);
    expect(results[0]!.hitAt3,).toBe(1,);
    expect(results[0]!.mrr,).toBe(1,);
    expect(results[0]!.recallAt5,).toBe(1,);

    expect(results[1]!.hitAt1,).toBe(0,);
    expect(results[1]!.hitAt3,).toBe(1,);
    expect(results[1]!.mrr,).toBeCloseTo(1 / 3, 6,);
    expect(results[1]!.recallAt5,).toBe(1,);

    expect(results[2]!.hitAt1,).toBe(0,);
    expect(results[2]!.hitAt3,).toBe(0,);
    expect(results[2]!.mrr,).toBeCloseTo(1 / 4, 6,);
    expect(results[2]!.recallAt5,).toBe(1,);

    const summary = summarizeRun(results,);
    expect(summary.queries,).toBe(3,);
    expect(summary.hitAt1,).toBeCloseTo(1 / 3, 6,);
    expect(summary.hitAt3,).toBeCloseTo(2 / 3, 6,);
    expect(summary.mrr,).toBeCloseTo((1 + 1 / 3 + 1 / 4) / 3, 6,);
    expect(summary.recallAt5,).toBe(1,);
    expect(summarizeRun([],),).toEqual({ queries: 0, recallAt5: 0, mrr: 0, hitAt1: 0, hitAt3: 0, },);
  });

  test("checked-in questions are answerable by deterministic lexical retrieval", async () => {
    const indexed = chunks.map((chunk,) => ({
      docId: chunk.documentId,
      tokens: new Set([...tokenSet(chunk.title,), ...tokenSet(chunk.content,),],),
    }));

    const retrieve = async (query: string,): Promise<string[]> => {
      const tokens = tokenSet(query,);
      return indexed
        .map((entry,) => ({
          docId: entry.docId,
          score: [...tokens,].filter((token,) => entry.tokens.has(token,)).length,
        }))
        .sort((a, b,) => b.score - a.score || (a.docId < b.docId ? -1 : a.docId > b.docId ? 1 : 0))
        .map((entry,) => entry.docId);
    };

    const suite: GoldenSuite = { name: "known-answer", queries: questions, };
    const results = await runSuite(suite, retrieve,);
    const summary = summarizeRun(results,);
    expect(summary.queries,).toBe(questions.length,);
    expect(summary.hitAt1,).toBe(1,);
    expect(summary.hitAt3,).toBe(1,);
    expect(summary.mrr,).toBe(1,);
    expect(summary.recallAt5,).toBe(1,);
  });
});
