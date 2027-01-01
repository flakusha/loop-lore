// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Analyzer tests: pure ranking, neutral fallbacks and stable advisory order. */
import { describe, expect, it, } from "bun:test";
import type { GradingCharacteristicRow, } from "../../models/grading-shadow";
import {
  type CharacteristicIdentity,
  rankByCharacteristics,
} from "./characteristics";
import { INTERACTIVE_TURN, } from "./task-signal";

const NOW = Date.parse("2026-12-05T12:05:00.000Z",);
const END = "2026-12-05T12:00:00.000Z";

interface Candidate {
  name: string;
  model: string;
}

function candidate(name: string,): Candidate {
  return { name, model: name, };
}

function row(extra: Partial<GradingCharacteristicRow> = {},): GradingCharacteristicRow {
  return {
    provider: "p",
    model: "a",
    profile: "",
    tier: "",
    task_type: "",
    surface: "",
    context_band: "",
    verdict: "good",
    confidence: 1,
    sample_count: 20,
    use_scenario_tags_json: "[]",
    pitfall_tags_json: "[]",
    evidence_refs_json: "[]",
    quality_score: 1,
    error_rate: 0,
    latency_p50_ms: null,
    latency_p95_ms: null,
    cost_per_1k_observed: null,
    window_start: "2026-12-05T11:00:00.000Z",
    window_end: END,
    last_graded_at: END,
    rubric_version: "v1",
    source: "shadow",
    ...extra,
  };
}

function rank(
  rows: readonly GradingCharacteristicRow[],
  candidates: readonly Candidate[],
  options: { now?: number; maxAgeMs?: number; identity?: (c: Candidate,) => CharacteristicIdentity | null } = {},
): string[] {
  return rankByCharacteristics(candidates, {
    rows,
    now: options.now ?? NOW,
    maxAgeMs: options.maxAgeMs,
    signal: INTERACTIVE_TURN,
    identity: options.identity ?? ((c,) => ({ provider: "p", model: c.model, })),
  },).order.map((c,) => c.name);
}

describe("rankByCharacteristics", () => {
  it("is synchronous and never mutates its injected inputs", () => {
    const rows = [row(),];
    const candidates = [candidate("a",), candidate("b",),];
    const before = JSON.stringify({ rows, candidates, },);
    const result = rankByCharacteristics(candidates, {
      rows,
      now: NOW,
      identity: (c,) => ({ provider: "p", model: c.model, }),
    },);

    expect(result,).not.toBeInstanceOf(Promise,);
    expect(result.order,).not.toBe(candidates,);
    expect(JSON.stringify({ rows, candidates, },),).toBe(before,);
  });

  it("keeps the exact input order for unknown verdicts", () => {
    const input = [candidate("a",), candidate("b",), candidate("c",),];
    expect(rank([row({ model: "b", verdict: "unknown", },),], input,),).toEqual(["a", "b", "c",],);
    expect(rank([row({ model: "b", verdict: "insufficient", },),], input,),).toEqual(["a", "b", "c",],);
  });

  it("keeps the exact input order for low confidence or few samples", () => {
    const input = [candidate("a",), candidate("b",),];
    expect(rank([row({ model: "b", confidence: 0.2, },),], input,),).toEqual(["a", "b",],);
    expect(rank([row({ model: "b", sample_count: 2, },),], input,),).toEqual(["a", "b",],);
    expect(rank([row({ model: "b", confidence: Number.NaN, },),], input,),).toEqual(["a", "b",],);
  });

  it("keeps the exact input order for stale, future and unparsable windows", () => {
    const input = [candidate("a",), candidate("b",),];
    for (const windowEnd of ["2026-12-04T12:00:00.000Z", "2026-12-06T12:00:00.000Z", "not-a-date",]) {
      expect(rank([row({ model: "b", window_end: windowEnd, },),], input,),).toEqual(["a", "b",],);
    }

    expect(rank([row({ model: "b", },),], input, { maxAgeMs: 0, },),).toEqual(["a", "b",],);
  });

  it("keeps the exact input order when identity is missing or non-finite", () => {
    const input = [candidate("a",), candidate("b",),];
    expect(rank([row({ model: "b", },),], input, { identity: () => null, },),).toEqual(["a", "b",],);
    expect(rank([row({ model: "b", },),], input, { identity: () => ({ model: "", }), },),).toEqual(["a", "b",],);
    expect(rank([row({ model: "b", },),], input, { now: Number.NaN, },),).toEqual(["a", "b",],);
  });

  it("promotes good and demotes poor deterministically, preserving ties", () => {
    const input = [candidate("a",), candidate("b",), candidate("c",),];
    const rows = [row({ model: "a", verdict: "poor", },), row({ model: "c", verdict: "good", },),];
    const first = rank(rows, input,);
    expect(first,).toEqual(["c", "b", "a",],);
    expect(rank(rows, input,),).toEqual(first,);
    expect(rank([row({ model: "a", verdict: "caution", },),], input,),).toEqual(["b", "c", "a",],);
  });

  it("uses signal taskType only when the identity leaves it open", () => {
    const input = [candidate("a",), candidate("b",),];
    const rows = [row({ model: "b", task_type: "auto-gen", },),];
    expect(rank(rows, input,),).toEqual(["a", "b",],);
    expect(
      rankByCharacteristics(input, {
        rows,
        now: NOW,
        signal: INTERACTIVE_TURN,
        identity: (c,) => ({ provider: "p", model: c.model, taskType: "auto-gen", }),
      },).order.map((c,) => c.name),
    ).toEqual(["b", "a",],);
  });
});
