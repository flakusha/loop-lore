// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { createTestDb, } from "../test-utils/create-test-db";
import { recordRanking, } from "./rankings";
import { recommendScenarioModel, SCENARIO_RANKINGS, } from "./scenario-ranking";

const row = (over: Record<string, unknown> = {},) => ({
  scope: "global",
  scopeKey: "",
  subjectKey: "hf:org/model-a",
  metric: "quality_score",
  value: 0.5,
  basis: "imported",
  source: "livebench",
  observedAt: "2026-11-01T00:00:00.000Z",
  ...over,
});

describe("recommendScenarioModel", () => {
  it("picks the highest ranked candidate for the scenario metric", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(db, row(),);
      await recordRanking(db, row({ subjectKey: "hf:org/model-b", value: 0.9, },),);
      const result = await recommendScenarioModel(db, "general", ["model-a", "model-b",],);
      expect(result?.modelId,).toBe("model-b",);
      expect(result?.value,).toBe(0.9,);
      expect(result?.bypassed,).toBe(false,);
    } finally {
      sqlite.close();
    }
  });

  it("honors an explicit override as a ranking bypass", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(db, row({ value: 0.9, },),);
      const result = await recommendScenarioModel(db, "general", ["model-a",], {
        overrideModel: "model-a",
      },);

      expect(result,).toEqual({
        modelId: "model-a",
        provider: null,
        metric: "general/quality_score",
        value: null,
        source: "override",
        bypassed: true,
      },);
    } finally {
      sqlite.close();
    }
  });

  it("ignores expired rows and unknown scenarios", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(db, row({ expiresAt: "2020-01-01T00:00:00.000Z", },),);
      expect(await recommendScenarioModel(db, "general", ["model-a",],),).toBeNull();
      expect(await recommendScenarioModel(db, "not-a-scenario", ["model-a",],),).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  it("publishes the known scenario ranking preferences", () => {
    expect(SCENARIO_RANKINGS.general.metrics,).toEqual(["general/quality_score",],);
    expect(SCENARIO_RANKINGS.chat.metrics,).toEqual(["chat/arena_score", "general/quality_score",],);
    expect(SCENARIO_RANKINGS.local.scope,).toBe("instance",);
    expect(Object.keys(SCENARIO_RANKINGS,),).toHaveLength(5,);
  });

  // Resource contract: each test owns one in-memory DB from createTestDb and
  // closes it in finally; no shared paths or ordering dependence.
  it("does not rank a model from a similarly named model's row", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(db, row({ subjectKey: "hf:org/model-a-mini", value: 0.99, },),);
      expect(await recommendScenarioModel(db, "general", ["model-a",],),).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  it("matches a namespaced candidate to its exact ranking identity", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(
        db,
        row({
          subjectKey: "hf:Qwen/Qwen3-4B|q4_k_m|ctx8192",
          value: 0.8,
        },),
      );

      const result = await recommendScenarioModel(db, "general", ["Qwen/Qwen3-4B",],);
      expect(result?.modelId,).toBe("Qwen/Qwen3-4B",);
      expect(result?.value,).toBe(0.8,);
    } finally {
      sqlite.close();
    }
  });

  it("ignores unpublished reaction grades and keeps the ranked provider", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(
        db,
        row({
          scope: "instance",
          scopeKey: "local",
          subjectKey: "provider-a|model-a",
          metric: "reaction_rate",
          value: 0.9,
          meta: { published: false, std_error: 0.01, },
        },),
      );

      await recordRanking(
        db,
        row({
          scope: "instance",
          scopeKey: "local",
          subjectKey: "provider-b|model-b",
          metric: "reaction_rate",
          value: 0.7,
          meta: { published: true, std_error: 0.01, },
        },),
      );

      const result = await recommendScenarioModel(db, "observed", ["model-a", "model-b",],);
      expect(result?.modelId,).toBe("model-b",);
      expect(result?.provider,).toBe("provider-b",);
    } finally {
      sqlite.close();
    }
  });

  it("returns null when every reaction grade is unpublished", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(
        db,
        row({
          scope: "instance",
          scopeKey: "local",
          subjectKey: "provider-a|model-a",
          metric: "reaction_rate",
          value: 0.95,
          meta: { published: false, std_error: 0.01, },
        },),
      );

      expect(await recommendScenarioModel(db, "observed", ["model-a",],),).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  it("does not replace a rank with a statistically inseparable higher score", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(
        db,
        row({
          scope: "instance",
          scopeKey: "local",
          subjectKey: "provider-a|model-a",
          metric: "reaction_rate",
          value: 0.5,
          meta: { published: true, std_error: 0.2, },
        },),
      );

      await recordRanking(
        db,
        row({
          scope: "instance",
          scopeKey: "local",
          subjectKey: "provider-b|model-b",
          metric: "reaction_rate",
          value: 0.51,
          meta: { published: true, std_error: 0.2, },
        },),
      );

      const result = await recommendScenarioModel(db, "observed", ["model-a", "model-b",],);
      expect(result?.modelId,).toBe("model-a",);
    } finally {
      sqlite.close();
    }
  });

  it("prefers the first metric with a match and falls back in order", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(db, row({ subjectKey: "hf:org/model-a", value: 0.9, },),);
      await recordRanking(db, row({ subjectKey: "hf:org/model-b", metric: "arena_score", value: 0.4, },),);

      const preferred = await recommendScenarioModel(db, "chat", ["model-a", "model-b",],);
      expect(preferred?.modelId,).toBe("model-b",);
      expect(preferred?.metric,).toBe("chat/arena_score",);

      // model-a has no arena row, so the second preference decides.
      const fallback = await recommendScenarioModel(db, "chat", ["model-a",],);
      expect(fallback?.modelId,).toBe("model-a",);
      expect(fallback?.metric,).toBe("general/quality_score",);
    } finally {
      sqlite.close();
    }
  });

  it("skips an expired preferred metric and falls back", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(
        db,
        row({
          subjectKey: "hf:org/model-a",
          metric: "arena_score",
          value: 0.9,
          expiresAt: "2020-01-01T00:00:00.000Z",
        },),
      );

      await recordRanking(db, row({ subjectKey: "hf:org/model-a", value: 0.6, },),);

      const result = await recommendScenarioModel(db, "chat", ["model-a",],);
      expect(result?.metric,).toBe("general/quality_score",);
      expect(result?.value,).toBe(0.6,);
    } finally {
      sqlite.close();
    }
  });

  it("returns null when no preference has a ranking row", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      expect(await recommendScenarioModel(db, "chat", ["model-a",],),).toBeNull();
    } finally {
      sqlite.close();
    }
  });
});
