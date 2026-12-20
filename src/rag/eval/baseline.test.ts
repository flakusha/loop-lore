// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  compareToBaseline,
  createLexicalRetriever,
  parseBaseline,
  RAG_EVAL_EPSILON,
  toBaseline,
} from "./baseline";
import { loadKnownAnswerFixtures, toGoldenSuite, } from "./known-answer";
import type { RunSummary, } from "./runner";
import { runSuite, summarizeRun, } from "./runner";

function summary(overrides: Partial<RunSummary>,): RunSummary {
  return { queries: 32, recallAt5: 1, mrr: 0.8, hitAt1: 0.7, hitAt3: 0.9, ...overrides, };
}

describe("compareToBaseline (RQ-4 epsilon rule)", () => {
  const baseline = toBaseline(summary({},), "synthetic", "2026-12-20T00:00:00.000Z",);

  test("synthetic drop >0.05 stays advisory (exit-0 posture)", () => {
    const comparison = compareToBaseline(summary({ hitAt3: 0.8, },), baseline, "synthetic",);
    expect(comparison.hitAt3Drop,).toBeCloseTo(0.1,);
    expect(comparison.hard,).toBe(false,);
    expect(comparison.failed,).toBe(false,);
    expect(comparison.verdict,).toBe("advisory-drop",);
  });

  test("real pairs below the 20-pair floor stay advisory", () => {
    const comparison = compareToBaseline(summary({ queries: 19, mrr: 0.5, },), baseline, "real",);
    expect(comparison.mrrDrop,).toBeGreaterThan(RAG_EVAL_EPSILON,);
    expect(comparison.hard,).toBe(false,);
    expect(comparison.failed,).toBe(false,);
    expect(comparison.verdict,).toBe("advisory-drop",);
  });

  test(">=20 real pairs with a >0.05 drop hard-fails", () => {
    const comparison = compareToBaseline(summary({ queries: 20, hitAt3: 0.84, },), baseline, "real",);
    expect(comparison.hard,).toBe(true,);
    expect(comparison.failed,).toBe(true,);
    expect(comparison.verdict,).toBe("fail",);
  });

  test("a drop of exactly epsilon passes (strict > rule)", () => {
    const comparison = compareToBaseline(summary({ queries: 25, hitAt3: 0.85, mrr: 0.75, },), baseline, "real",);
    expect(comparison.failed,).toBe(false,);
    expect(comparison.verdict,).toBe("pass",);
  });

  test("no drop passes on a hard set", () => {
    const comparison = compareToBaseline(summary({ queries: 25, hitAt3: 0.95, },), baseline, "real",);
    expect(comparison.verdict,).toBe("pass",);
  });
});

describe("baseline record/compare roundtrip", () => {
  test("toBaseline -> JSON -> parseBaseline preserves metrics", () => {
    const recorded = toBaseline(summary({ queries: 7, hitAt3: 0.5, },), "real", "2026-12-20T00:00:00.000Z",);
    const parsed = parseBaseline(JSON.stringify(recorded,),);
    expect(parsed,).toEqual(recorded,);
  });

  test("parseBaseline rejects malformed input", () => {
    expect(() => parseBaseline("not json",)).toThrow(/invalid baseline JSON/,);
    expect(() => parseBaseline('{"version":1}',)).toThrow(/required numeric/,);
  });
});

describe("lexical retriever over crafted chunks", () => {
  test("ranks the owning document of the best-matching chunk first", async () => {
    const retrieve = createLexicalRetriever([
      { id: "c-harbor", documentId: "doc-harbor", text: "Grey Harbor trades in salt and timber ships", },
      { id: "c-crypt", documentId: "doc-crypt", text: "The crypt ward breaks at moonrise over old bones", },
      { id: "c-harbor-2", documentId: "doc-harbor", text: "Salt warehouses line the Grey Harbor docks", },
    ],);

    expect(await retrieve("what is traded at Grey Harbor?",),).toEqual(["doc-harbor", "doc-crypt",],);
  });

  test("scores the shipped synthetic set through runSuite", async () => {
    const fixtures = loadKnownAnswerFixtures();
    const suite = toGoldenSuite(fixtures,);
    const results = await runSuite(suite, createLexicalRetriever(fixtures.chunks,),);
    const report = summarizeRun(results,);
    expect(report.queries,).toBe(fixtures.questions.length,);
    expect(report.mrr,).toBeGreaterThanOrEqual(0.9,);
  });
});
