// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import {
  applyRankingOverrides,
  bannedSubject,
  isMetricDisabled,
  isRankingRowAllowed,
  isSubjectExcluded,
} from "./ranking-gate";
import type { RankingOverrides, } from "./ranking-overrides";
import { EMPTY_RANKING_OVERRIDES, } from "./ranking-overrides";

function overrides(patch: Partial<RankingOverrides>,): RankingOverrides {
  return { ...EMPTY_RANKING_OVERRIDES, ...patch, };
}

describe("ranking gate", () => {
  test("kill switches match legacy and canonical metric names", () => {
    const doc = overrides({ disabledMetrics: ["general/quality_score",], },);
    expect(isMetricDisabled("quality_score", doc,),).toBe(true,);
    expect(isMetricDisabled("general/quality_score", doc,),).toBe(true,);
    expect(isMetricDisabled("chat/arena_score", doc,),).toBe(false,);
    expect(isRankingRowAllowed({ source: "lmarena", metric: "quality_score", }, doc,),).toBe(false,);
  });

  test("source kill switch blocks every metric of that source", () => {
    const doc = overrides({ disabledSources: ["lmarena",], },);
    expect(isRankingRowAllowed({ source: "lmarena", metric: "chat/arena_score", }, doc,),).toBe(false,);
    expect(isRankingRowAllowed({ source: "llmfit", metric: "hardware-fit/fit_score", }, doc,),).toBe(true,);
  });

  test("capability-scoped exclude only applies to that capability", () => {
    const doc = overrides({ excludes: [{ subject: "openai/gpt-5", capability: "coding", },], },);
    expect(isSubjectExcluded("openai/gpt-5", "coding", doc,),).toBe(true,);
    expect(isSubjectExcluded("openai/gpt-5", "chat", doc,),).toBe(false,);
    expect(isSubjectExcluded("openai/gpt-4o", "coding", doc,),).toBe(false,);
  });

  test("excludes drop candidates and capability-scoped pins move to the front", () => {
    const doc = overrides({
      excludes: [{ subject: "b", },],
      pins: [{ subject: "c", capability: "chat", },],
    },);

    expect(applyRankingOverrides({ candidates: ["a", "b", "c", "d",], capability: "chat", overrides: doc, },),).toEqual(
      {
        candidates: ["c", "a", "d",],
        banned: null,
        reason: null,
      },
    );

    // The coding pin does not reorder chat.
    expect(
      applyRankingOverrides({ candidates: ["a", "c",], capability: "coding", overrides: doc, },).candidates,
    ).toEqual(["a", "c",],);
  });

  test("a ban fails the turn with a named reason", () => {
    const doc = overrides({ bans: [{ subject: "acme/banned", },], },);
    expect(bannedSubject(["a", "acme/banned",], doc,),).toBe("acme/banned",);
    expect(applyRankingOverrides({ candidates: ["a", "acme/banned",], capability: "chat", overrides: doc, },),).toEqual(
      {
        candidates: ["a",],
        banned: null,
        reason: null,
      },
    );
  });

  test("an explicit pin keeps the pin guarantee but a ban still fails it", () => {
    const doc = overrides({ excludes: [{ subject: "openai/gpt-5", },], bans: [{ subject: "acme/banned", },], },);
    expect(
      applyRankingOverrides({
        candidates: ["a", "openai/gpt-5",],
        capability: "chat",
        overrides: doc,
        pinned: "openai/gpt-5",
      },),
    ).toEqual({
      candidates: ["openai/gpt-5",],
      banned: null,
      reason: null,
    },);

    expect(applyRankingOverrides({ candidates: ["a",], capability: "chat", overrides: doc, pinned: "acme/banned", },),)
      .toEqual({
        candidates: [],
        banned: "acme/banned",
        reason: "ranking_model_banned:acme/banned",
      },);
  });
});
