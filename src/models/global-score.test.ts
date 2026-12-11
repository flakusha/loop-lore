/**
 * Tests for the global board score lookup (fuzzy match, null on miss).
 */
import { describe, expect, it, } from "bun:test";
import { createTestDb, } from "../test-utils/create-test-db";
import { globalScoresForModels, } from "./global-score";
import { recordRanking, } from "./rankings";

describe("global score lookup", () => {
  it("matches board subject keys to provider model ids, null on miss", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(db, {
        scope: "global",
        scopeKey: "",
        subjectKey: "hf:mistralai/Mistral-Small-3.1-24B-Instruct-2503",
        metric: "quality_score",
        value: 40.94,
        unit: "score",
        basis: "imported",
        source: "ugi",
        observedAt: "2025-09-06T00:00:00.000Z",
      },);

      const out = await globalScoresForModels(db, ["mistral-small-3.1-24b", "unknown-model-xyz",],);
      const hit = out.get("mistral-small-3.1-24b",);
      expect(hit?.value,).toBe(40.94,);
      expect(hit?.source,).toBe("ugi",);
      expect(out.get("unknown-model-xyz",),).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  it("never matches an empty subject or an empty model id", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(db, {
        scope: "global",
        scopeKey: "",
        subjectKey: "",
        metric: "quality_score",
        value: 99,
        basis: "imported",
        source: "ugi",
        observedAt: "2025-09-06T00:00:00.000Z",
      },);

      const out = await globalScoresForModels(db, ["unknown-model-xyz", "",],);
      expect(out.get("unknown-model-xyz",),).toBeNull();
      expect(out.get("",),).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  it("ignores expired board rows", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await recordRanking(db, {
        scope: "global",
        scopeKey: "",
        subjectKey: "hf:org/Fresh-7B",
        metric: "quality_score",
        value: 55,
        basis: "imported",
        source: "ugi",
        observedAt: "2026-06-01T00:00:00.000Z",
        expiresAt: "2099-01-01T00:00:00.000Z",
      },);

      await recordRanking(db, {
        scope: "global",
        scopeKey: "",
        subjectKey: "hf:org/Stale-8B",
        metric: "quality_score",
        value: 5,
        basis: "imported",
        source: "ugi",
        observedAt: "2026-06-01T00:00:00.000Z",
        expiresAt: "2020-01-01T00:00:00.000Z",
      },);

      const out = await globalScoresForModels(db, ["fresh-7b", "stale-8b",],);
      expect(out.get("fresh-7b",)?.value,).toBe(55,);
      expect(out.get("stale-8b",),).toBeNull();
    } finally {
      sqlite.close();
    }
  });
});
