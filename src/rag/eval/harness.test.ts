// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { countPairs, type EvalQuery, loadEvalDataset, resolveOrigin, } from "./dataset";
import { compareToBaseline, gateExitCode, gateModeFor, toBaseline, } from "./gate";
import { buildReport, citationValidity, type EvalMetrics, type EvalReport, scoreQuery, } from "./harness";

const SCRATCH_ROOT = join(import.meta.dir, "..", "..", "..", ".tmp",);
let scratch: string | null = null;

afterEach(() => {
  if (scratch !== null) {
    rmSync(scratch, { recursive: true, force: true, },);
    scratch = null;
  }
},);

function makeReport(
  overrides: { hitAt3?: number; mrr?: number; promotable?: number } = {},
): EvalReport {
  const metrics: EvalMetrics = {
    recallAt5: 1,
    precisionAt5: 1,
    mrr: overrides.mrr ?? 1,
    ndcgAt5: 1,
    hitAt1: 1,
    hitAt3: overrides.hitAt3 ?? 1,
    citationValidity: null,
    abstention: null,
  };

  return {
    dataset: "known-answer",
    k: 5,
    queries: 0,
    pairs: { synthetic: 1, operator: 0, crossProject: 0, promotable: overrides.promotable ?? 0, },
    metrics,
    latency: { meanMs: 0, p95Ms: 0, },
    perQuery: [],
  };
}

describe("scoreQuery", () => {
  test("hand-computed rankings", () => {
    const query: EvalQuery = {
      id: "q1",
      query: "where is the tavern",
      expectedDocIds: ["a", "b",],
      citations: ["a", "z",],
    };

    const score = scoreQuery(query, ["x", "a", "c", "b", "y",], 12,);

    expect(score.recallAt5,).toBe(1,);
    expect(score.precisionAt5,).toBeCloseTo(0.4, 5,);
    expect(score.mrr,).toBe(0.5,);
    expect(score.ndcgAt5,).toBeCloseTo(0.6509, 3,);
    expect(score.hitAt1,).toBe(0,);
    expect(score.hitAt3,).toBe(1,);
    expect(score.citationValidity,).toBe(0.5,);
    expect(score.abstention,).toBeNull();
    expect(score.latencyMs,).toBe(12,);
  });

  test("abstention only scores unanswerable rows", () => {
    const noAnswer: EvalQuery = { id: "q2", query: "unknown", expectedDocIds: [], };
    expect(scoreQuery(noAnswer, [], 1,).abstention,).toBe(1,);
    expect(scoreQuery(noAnswer, ["a",], 1,).abstention,).toBe(0,);
    expect(scoreQuery({ id: "q3", query: "x", expectedDocIds: ["a",], }, ["a",], 1,).abstention,)
      .toBeNull();
  });
});

describe("citationValidity", () => {
  test("hand-computed cases", () => {
    expect(citationValidity(["a",], ["a", "b",],),).toBe(1,);
    expect(citationValidity(["a", "z",], ["a", "b",],),).toBe(0.5,);
    expect(citationValidity(["z",], ["a",],),).toBe(0,);
    expect(citationValidity([], ["a",],),).toBe(0,);
  });
});

describe("provenance", () => {
  test("rows default to synthetic and foreign projects are cross-project", () => {
    expect(resolveOrigin({ id: "a", query: "q", expectedDocIds: [], },),).toBe("synthetic",);
    expect(resolveOrigin({ id: "a", query: "q", expectedDocIds: [], provenance: { origin: "operator", }, },),)
      .toBe("operator",);

    expect(
      resolveOrigin({
        id: "a",
        query: "q",
        expectedDocIds: [],
        provenance: { origin: "operator", project: "other-project", },
      },),
    ).toBe("cross-project",);
  });

  test("counts split promotable operator pairs from cross-project ones", () => {
    const queries: EvalQuery[] = [
      { id: "s", query: "q", expectedDocIds: [], },
      { id: "o1", query: "q", expectedDocIds: [], provenance: { origin: "operator", }, },
      { id: "o2", query: "q", expectedDocIds: [], provenance: { origin: "operator", project: "loop-lore", }, },
      { id: "x", query: "q", expectedDocIds: [], provenance: { origin: "operator", project: "other", }, },
    ];

    expect(countPairs(queries,),).toEqual({ synthetic: 1, operator: 2, crossProject: 1, promotable: 2, },);
  });
});

describe("gate", () => {
  test("promotes to hard at 20 operator pairs", () => {
    const pairs = (promotable: number,) => ({ synthetic: 0, operator: promotable, crossProject: 0, promotable, });
    expect(gateModeFor(pairs(19,),),).toBe("advisory",);
    expect(gateModeFor(pairs(20,),),).toBe("hard",);
  });

  test("epsilon boundary is strict", () => {
    const baseline = toBaseline(makeReport({ hitAt3: 0.9, mrr: 0.8, },),);

    const atBoundary = compareToBaseline(makeReport({ hitAt3: 0.85, mrr: 0.8, },), baseline,);
    expect(atBoundary.regressions,).toEqual([],);

    const past = compareToBaseline(makeReport({ hitAt3: 0.84, mrr: 0.8, },), baseline,);
    expect(past.regressions.map((regression,) => regression.metric),).toEqual(["hitAt3",],);
    expect(past.passed,).toBe(false,);
  });

  test("advisory never fails the process, hard does", () => {
    const baseline = toBaseline(makeReport({ hitAt3: 1, mrr: 1, },),);
    const advisory = compareToBaseline(makeReport({ hitAt3: 0.5, mrr: 0.5, },), baseline,);
    expect(advisory.mode,).toBe("advisory",);
    expect(gateExitCode(advisory,),).toBe(0,);

    const hard = compareToBaseline(makeReport({ hitAt3: 0.5, mrr: 0.5, promotable: 20, },), baseline,);
    expect(hard.mode,).toBe("hard",);
    expect(gateExitCode(hard,),).toBe(1,);
  });
});

describe("loadEvalDataset", () => {
  test("merges operator pairs when the file exists", () => {
    scratch = mkdtempSync(join(SCRATCH_ROOT, "rag-eval-",),);
    writeFileSync(
      join(scratch, "chunks.jsonl",),
      JSON.stringify({ id: "c1", documentId: "doc-1", text: "hello world", },) + "\n",
    );

    writeFileSync(
      join(scratch, "questions.jsonl",),
      JSON.stringify({ id: "q1", query: "hello", expectedChunkIds: ["c1",], },) + "\n",
    );

    writeFileSync(
      join(scratch, "operator-questions.jsonl",),
      JSON.stringify({
        id: "op-1",
        query: "hello",
        expectedDocIds: ["doc-1",],
        provenance: { origin: "operator", },
      },) + "\n",
    );

    const dataset = loadEvalDataset(scratch,);
    expect(dataset.queries,).toHaveLength(2,);
    expect(resolveOrigin(dataset.queries[0]!,),).toBe("synthetic",);
    expect(resolveOrigin(dataset.queries[1]!,),).toBe("operator",);
    expect(countPairs(dataset.queries,).promotable,).toBe(1,);
  });

  test("the bundled dataset is synthetic-only until operator pairs land", () => {
    const dataset = loadEvalDataset();
    expect(dataset.queries.length,).toBeGreaterThanOrEqual(30,);
    expect(countPairs(dataset.queries,).operator,).toBe(0,);
  });

  test("buildReport aggregates per-query metrics", () => {
    const dataset = { name: "tiny", queries: [{ id: "q", query: "q", expectedDocIds: ["a",], },], };
    const report = buildReport(dataset, [scoreQuery(dataset.queries[0]!, ["a",], 4,),],);
    expect(report.metrics.hitAt1,).toBe(1,);
    expect(report.metrics.citationValidity,).toBeNull();
    expect(report.latency.meanMs,).toBe(4,);
    expect(report.pairs.synthetic,).toBe(1,);
  });
});
