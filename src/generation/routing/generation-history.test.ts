// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for generation/routing/generation-history.ts — performed-history
 * ordering for generation failover (autorouting Slice 6 priors).
 * Failure-dominated entries demote but are never excluded; the
 * all-unhealthy case keeps the original order; expired events stop
 * counting; the callWithFailover seam records outcomes that
 * buildFailoverList then applies (pinned lists unaffected).
 */
import { describe, expect, test, } from "bun:test";
import type { Config, } from "../../config/schema";
import { callWithFailover, } from "../providers/call-with-failover";
import { buildFailoverList, registerProvider, unregisterProvider, } from "../providers/registry";
import type { GenerateResponse, LLMProvider, } from "../providers/types";
import { clearGenerationHistory, GenerationPerformedHistory, } from "./generation-history";
import { AUTO_GEN, } from "./task-signal";

const names = (candidates: readonly { name: string }[],): string[] => candidates.map((c,) => c.name);

describe("GenerationPerformedHistory", () => {
  test("failure-dominated provider deprioritizes behind healthy ones, order otherwise stable", () => {
    const history = new GenerationPerformedHistory();
    history.record({ provider: "gen-a", ok: false, },);
    history.record({ provider: "gen-a", ok: false, },);

    const ordered = history.order(
      [{ name: "gen-a", }, { name: "gen-b", }, { name: "gen-c", },],
      (c,) => ({ provider: c.name, }),
    );

    expect(names(ordered,),).toEqual(["gen-b", "gen-c", "gen-a",],);
  });

  test("all-unhealthy candidates keep original order (never excluded)", () => {
    const history = new GenerationPerformedHistory();
    history.record({ provider: "gen-a", ok: false, },);
    history.record({ provider: "gen-b", ok: false, },);

    const ordered = history.order(
      [{ name: "gen-a", }, { name: "gen-b", },],
      (c,) => ({ provider: c.name, }),
    );

    expect(names(ordered,),).toEqual(["gen-a", "gen-b",],);
  });

  test("recent success cancels failure-domination; per-model keys do not share history", () => {
    const history = new GenerationPerformedHistory();
    history.record({ provider: "gen-a", ok: false, },);
    history.record({ provider: "gen-a", ok: true, },);
    history.record({ provider: "gen-a", ok: true, },);

    const ordered = history.order(
      [{ name: "gen-a", }, { name: "gen-b", },],
      (c,) => ({ provider: c.name, }),
    );

    expect(names(ordered,),).toEqual(["gen-a", "gen-b",],);

    // A failure on gen-a|m-alt does not demote the gen-a default entry.
    history.record({ provider: "gen-a", model: "m-alt", ok: false, },);
    expect(history.health({ provider: "gen-a", model: "m-alt", },),).toEqual({ successes: 0, failures: 1, },);
    expect(history.health({ provider: "gen-a", },).failures,).toBe(1,);
  });

  test("expired failures stop deprioritizing (rolling window, lazy expiry)", () => {
    let now = 1_000_000;
    const history = new GenerationPerformedHistory(() => now);
    history.record({ provider: "gen-a", ok: false, },);

    now += 600_001; // past the 10-minute window

    const ordered = history.order(
      [{ name: "gen-a", }, { name: "gen-b", },],
      (c,) => ({ provider: c.name, }),
    );

    expect(names(ordered,),).toEqual(["gen-a", "gen-b",],);
    expect(history.health({ provider: "gen-a", },),).toEqual({ successes: 0, failures: 0, },);
  });
});

function fakeProvider(ok: boolean,): LLMProvider {
  return {
    capabilities: {} as unknown as LLMProvider["capabilities"],
    complete: async () => {
      if (!ok) { throw new Error("gh provider failure",); }
      return {
        content: "ok",
        finishReason: "stop",
        usage: { promptTokens: 3, completionTokens: 2, totalTokens: 5, },
      } as GenerateResponse;
    },
    stream: async () => {
      throw new Error("unused",);
    },
    healthCheck: async () => ({ status: "ok", }),
    listModels: async () => [],
  };
}

describe("generation-history seam (shared store)", () => {
  test("callWithFailover failure demotes provider in buildFailoverList; pinned unaffected", async () => {
    clearGenerationHistory();
    const failing = fakeProvider(false,);
    const passing = fakeProvider(true,);
    registerProvider("gh-a", failing,);
    registerProvider("gh-b", passing,);
    try {
      const cfg = {
        generation: {
          providers: {
            openaiCompatible: [
              { name: "gh-a", model: "m", baseUrl: "https://api.example.com/v1", apiKey: "k", models: {}, },
              { name: "gh-b", model: "m", baseUrl: "https://api.example.com/v1", apiKey: "k", models: {}, },
            ],
          },
          defaultModels: { "gh-a": "m", "gh-b": "m", },
        },
      } as unknown as Config;

      await callWithFailover(
        [{ name: "gh-a", provider: failing, }, { name: "gh-b", provider: passing, },],
        { model: "m", messages: [], params: {}, },
      );

      const list = buildFailoverList("gh-a", cfg, AUTO_GEN,);
      expect(list.map((e,) => e.name),).toEqual(["gh-b", "gh-a",],);

      const pinned = buildFailoverList("gh-a", cfg, AUTO_GEN, { pinned: true, },);
      expect(pinned.map((e,) => e.name),).toEqual(["gh-a",],);
    } finally {
      unregisterProvider("gh-a",);
      unregisterProvider("gh-b",);
      clearGenerationHistory();
    }
  });
});
