/**
 * Shareability unit tests.
 */
import { describe, expect, test, } from "bun:test";
import {
  canRecall,
  evaluateShareability,
  isMemoryVisible,
  parseShareability,
} from "./shareability";

// ─── isMemoryVisible ──────────────────────────────────────────

describe("isMemoryVisible", () => {
  test("public memory is visible to everyone", () => {
    expect(isMemoryVisible("public", "owner-1", "viewer-1",),).toBe(true,);
    expect(isMemoryVisible("public", "owner-1", "stranger",),).toBe(true,);
  });

  test("shared memory is visible to non-owner", () => {
    expect(isMemoryVisible("shared", "owner-1", "viewer-1",),).toBe(true,);
    expect(isMemoryVisible("shared", "owner-1", "stranger",),).toBe(true,);
  });

  test("private memory is visible only to owner", () => {
    expect(isMemoryVisible("private", "owner-1", "owner-1",),).toBe(true,);
    expect(isMemoryVisible("private", "owner-1", "viewer-1",),).toBe(false,);
  });

  test("secret memory is visible to owner and trusted actors", () => {
    expect(isMemoryVisible("secret", "owner-1", "owner-1",),).toBe(true,);
    expect(isMemoryVisible("secret", "owner-1", "trusted-1", ["trusted-1",],),).toBe(true,);
    expect(isMemoryVisible("secret", "owner-1", "stranger", ["trusted-1",],),).toBe(false,);
  });

  test("secret memory with empty trusted list is owner-only", () => {
    expect(isMemoryVisible("secret", "owner-1", "owner-1", [],),).toBe(true,);
    expect(isMemoryVisible("secret", "owner-1", "stranger", [],),).toBe(false,);
  });
});

// ─── parseShareability ────────────────────────────────────────

describe("parseShareability", () => {
  test("returns defaults for null", () => {
    const config = parseShareability(null,);
    expect(config.shareProbability,).toBe(0.5,);
    expect(config.trustedActorIds,).toEqual([],);
    expect(config.blockedActorIds,).toEqual([],);
  });

  test("parses valid JSON", () => {
    const json = JSON.stringify({
      shareProbability: 0.8,
      trustedActorIds: ["a", "b",],
      blockedActorIds: ["c",],
    },);

    const config = parseShareability(json,);
    expect(config.shareProbability,).toBeCloseTo(0.8,);
    expect(config.trustedActorIds,).toEqual(["a", "b",],);
    expect(config.blockedActorIds,).toEqual(["c",],);
  });

  test("handles invalid JSON gracefully", () => {
    const config = parseShareability("not json",);
    expect(config.shareProbability,).toBe(0.5,);
    expect(config.trustedActorIds,).toEqual([],);
  });

  test("clamps probability to 0-1", () => {
    const config = parseShareability(JSON.stringify({ shareProbability: 1.5, },),);
    expect(config.shareProbability,).toBe(1,);

    const config2 = parseShareability(JSON.stringify({ shareProbability: -0.5, },),);
    expect(config2.shareProbability,).toBe(0,);
  });
});

// ─── evaluateShareability ─────────────────────────────────────

describe("evaluateShareability", () => {
  const baseConfig = {
    shareProbability: 0.5,
    trustedActorIds: ["trusted-1",],
    blockedActorIds: ["blocked-1",],
  };

  test("blocked actor is always withheld", () => {
    const result = evaluateShareability({
      privacy: "shared",
      ownerId: "owner-1",
      viewerId: "blocked-1",
      shareability: baseConfig,
    },);

    expect(result,).toBe("withhold",);
  });

  test("trusted actor always shares", () => {
    const result = evaluateShareability({
      privacy: "secret",
      ownerId: "owner-1",
      viewerId: "trusted-1",
      shareability: baseConfig,
    },);

    expect(result,).toBe("share",);
  });

  test("private memory withheld from non-owner", () => {
    const result = evaluateShareability({
      privacy: "private",
      ownerId: "owner-1",
      viewerId: "stranger",
      shareability: baseConfig,
    },);

    expect(result,).toBe("withhold",);
  });

  test("private memory shared with owner", () => {
    const result = evaluateShareability({
      privacy: "private",
      ownerId: "owner-1",
      viewerId: "owner-1",
      shareability: baseConfig,
    },);

    expect(result,).toBe("share",);
  });

  test("probability check respects randomFn", () => {
    // roll = 0.3, threshold = 0.5 → share
    const share = evaluateShareability({
      privacy: "shared",
      ownerId: "owner-1",
      viewerId: "viewer-1",
      shareability: { ...baseConfig, shareProbability: 0.5, },
      randomFn: () => 0.3,
    },);

    expect(share,).toBe("share",);

    // roll = 0.7, threshold = 0.5 → withhold
    const withhold = evaluateShareability({
      privacy: "shared",
      ownerId: "owner-1",
      viewerId: "viewer-1",
      shareability: { ...baseConfig, shareProbability: 0.5, },
      randomFn: () => 0.7,
    },);

    expect(withhold,).toBe("withhold",);
  });

  test("trust modifier shifts probability", () => {
    // base 0.3 + modifier 0.4 = 0.7 → roll 0.5 should share
    const result = evaluateShareability({
      privacy: "shared",
      ownerId: "owner-1",
      viewerId: "viewer-1",
      shareability: { ...baseConfig, shareProbability: 0.3, },
      trustModifier: 0.4,
      randomFn: () => 0.5,
    },);

    expect(result,).toBe("share",);

    // base 0.3 + modifier -0.4 = -0.1 → clamped to 0 → always withhold
    const result2 = evaluateShareability({
      privacy: "shared",
      ownerId: "owner-1",
      viewerId: "viewer-1",
      shareability: { ...baseConfig, shareProbability: 0.3, },
      trustModifier: -0.4,
      randomFn: () => 0.01,
    },);

    expect(result2,).toBe("withhold",);
  });

  test("secret memory with trusted actor shares regardless of probability", () => {
    const result = evaluateShareability({
      privacy: "secret",
      ownerId: "owner-1",
      viewerId: "trusted-1",
      shareability: { ...baseConfig, shareProbability: 0, },
    },);

    expect(result,).toBe("share",);
  });
});

// ─── canRecall ────────────────────────────────────────────────

describe("canRecall", () => {
  test("owner recalls their own memory regardless of privacy or blocks", () => {
    expect(canRecall({ actorId: "owner-1", privacy: "private", }, "owner-1",),).toBe(true,);
    expect(
      canRecall(
        {
          actorId: "owner-1",
          privacy: "private",
          shareability: JSON.stringify({ blockedActorIds: ["owner-1",], },),
        },
        "owner-1",
      ),
    ).toBe(true,);

    expect(canRecall({ userId: "user-1", actorId: null, privacy: "secret", }, "user-1",),).toBe(true,);
  });

  test("public memory recalls for a non-owner without participation", () => {
    expect(canRecall({ actorId: "owner-1", privacy: "public", scope: "character", }, "viewer-1",),).toBe(true,);
    expect(canRecall({ actorId: "owner-1", privacy: "public", scope: "character", }, "viewer-1", ["other",],),)
      .toBe(true,);
  });

  test("shared memory requires participation outside character scope", () => {
    const memory = { actorId: "owner-1", privacy: "shared", scope: "world", } as const;
    expect(canRecall(memory, "viewer-1", ["viewer-1",],),).toBe(true,);
    expect(canRecall(memory, "viewer-1", ["other",],),).toBe(false,);
    expect(canRecall(memory, "viewer-1",),).toBe(false,);
  });

  test("assistant-scope shared memory needs no participation", () => {
    expect(canRecall({ actorId: "owner-1", privacy: "shared", scope: "assistant", }, "viewer-1",),).toBe(true,);
  });

  test("character-scope non-public shared memories stay owner-only", () => {
    const characterShared = { actorId: "owner-1", privacy: "shared", scope: "character", } as const;
    // Even a participant is denied: character-scope shared memory is owner-only.
    expect(canRecall(characterShared, "viewer-1", ["viewer-1",],),).toBe(false,);
    // Null scope defaults to character scope.
    expect(canRecall({ actorId: "owner-1", privacy: "shared", }, "viewer-1", ["viewer-1",],),).toBe(false,);
  });

  test("private memory is refused to non-owners in every scope", () => {
    expect(canRecall({ actorId: "owner-1", privacy: "private", scope: "world", }, "viewer-1", ["viewer-1",],),)
      .toBe(false,);

    expect(canRecall({ actorId: "owner-1", privacy: "private", scope: "assistant", }, "viewer-1", ["viewer-1",],),)
      .toBe(false,);
  });

  test("character-scope public and trusted-secret memories recall for outsiders", () => {
    expect(canRecall({ actorId: "owner-1", privacy: "public", scope: "character", }, "stranger",),).toBe(true,);
    expect(
      canRecall(
        {
          actorId: "owner-1",
          privacy: "secret",
          scope: "character",
          shareability: JSON.stringify({ trustedActorIds: ["trusted-1",], },),
        },
        "trusted-1",
      ),
    ).toBe(true,);
  });

  test("secret memory is refused to non-trusted viewers even as participants", () => {
    const memory = {
      actorId: "owner-1",
      privacy: "secret" as const,
      scope: "world",
      shareability: JSON.stringify({ trustedActorIds: ["trusted-1",], },),
    };

    expect(canRecall(memory, "stranger-1", ["stranger-1",],),).toBe(false,);
    expect(canRecall(memory, "trusted-1", [],),).toBe(true,);
  });

  test("shareability block wins over participation and trust", () => {
    const memory = {
      actorId: "owner-1",
      privacy: "shared" as const,
      scope: "world",
      shareability: JSON.stringify({ blockedActorIds: ["viewer-1",], trustedActorIds: ["viewer-1",], },),
    };

    expect(canRecall(memory, "viewer-1", ["viewer-1",],),).toBe(false,);
  });

  test("legacy null or invalid shareability falls back to defaults", () => {
    const base = { actorId: "owner-1", privacy: "shared" as const, scope: "world", };
    expect(canRecall({ ...base, shareability: null, }, "viewer-1", ["viewer-1",],),).toBe(true,);
    expect(canRecall({ ...base, shareability: "not json", }, "viewer-1", ["viewer-1",],),).toBe(true,);
  });
});
