/**
 * Tests for the admin fit lookup (fuzzy match, null on miss).
 */
import { describe, expect, it, } from "bun:test";
import { createTestDb, } from "../test-utils/create-test-db";
import { fitForModels, } from "./fit-lookup";
import { recordRanking, } from "./rankings";

const observedAt = "2026-06-25T00:00:00.000Z";

describe("fit lookup", () => {
  it("matches llmfit subject keys to provider model ids, null on miss", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(db, {
        scope: "instance",
        scopeKey: "hw_abc",
        subjectKey: "llmfit:Qwen/Qwen3-8B-GGUF|ctx8192",
        metric: "fit_score",
        value: 0.9,
        unit: "score",
        basis: "formula",
        source: "llmfit",
        observedAt,
        meta: { fit_level: "Perfect", best_quant: "Q8_0", estimated_tps: 40, estimate_confidence: "estimated", },
      },);

      const out = await fitForModels(db, ["qwen3-8b", "unknown-model-xyz",], "hw_abc",);
      const hit = out.get("qwen3-8b",);
      expect(hit?.score,).toBe(0.9,);
      expect(hit?.fitLevel,).toBe("Perfect",);
      expect(hit?.bestQuant,).toBe("Q8_0",);
      expect(hit?.estimatedTps,).toBe(40,);
      expect(hit?.fingerprint,).toBe("hw_abc",);
      expect(out.get("unknown-model-xyz",),).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  it("never matches an empty subject or an empty model id", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(db, {
        scope: "instance",
        scopeKey: "hw_abc",
        subjectKey: "",
        metric: "fit_score",
        value: 0.99,
        basis: "formula",
        source: "llmfit",
        observedAt,
      },);

      const out = await fitForModels(db, ["unknown-model-xyz", "",], "hw_abc",);
      expect(out.get("unknown-model-xyz",),).toBeNull();
      expect(out.get("",),).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  it("ignores expired and foreign-fingerprint verdicts", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(db, {
        scope: "instance",
        scopeKey: "hw_abc",
        subjectKey: "llmfit:Qwen/Qwen3-8B-GGUF|ctx8192",
        metric: "fit_score",
        value: 0.9,
        basis: "formula",
        source: "llmfit",
        observedAt,
        expiresAt: "2099-01-01T00:00:00.000Z",
      },);

      await recordRanking(db, {
        scope: "instance",
        scopeKey: "hw_abc",
        subjectKey: "llmfit:Old/Expired-70B-GGUF|ctx8192",
        metric: "fit_score",
        value: 0.1,
        basis: "formula",
        source: "llmfit",
        observedAt,
        expiresAt: "2020-01-01T00:00:00.000Z",
      },);

      await recordRanking(db, {
        scope: "instance",
        scopeKey: "hw_other",
        subjectKey: "llmfit:Other/Foreign-8B-GGUF|ctx8192",
        metric: "fit_score",
        value: 0.2,
        basis: "formula",
        source: "llmfit",
        observedAt,
        expiresAt: "2099-01-01T00:00:00.000Z",
      },);

      const out = await fitForModels(
        db,
        ["qwen3-8b", "expired-70b", "foreign-8b",],
        "hw_abc",
      );

      expect(out.get("qwen3-8b",)?.score,).toBe(0.9,);
      expect(out.get("expired-70b",),).toBeNull();
      expect(out.get("foreign-8b",),).toBeNull();
    } finally {
      sqlite.close();
    }
  });
});
