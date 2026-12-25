/**
 * Memory provision unit tests.
 *
 * Tests privacy-aware filtering, scope checks, and token budget enforcement.
 */
import { describe, expect, test, } from "bun:test";
import { createLogger, } from "../logger";
import { NSFWContentRating, } from "../schemas";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertActorMemories, insertActors, } from "../test-utils/insert-helpers";
import { getStoredVectors, storeEmbedding, } from "./embeddings";
import { assertAssistantScopeMarking, provisionMemories, } from "./provision";
import type { ProvisionContext, } from "./provision";
import type { MemoryEntry, } from "./types";

// ─── Helpers ───────────────────────────────────────────────────

/**
 * @param overrides
 */
function makeMemory(overrides: Partial<MemoryEntry> & { id: string },): MemoryEntry {
  return {
    actorId: "char-1",
    content: "Test memory content",
    memoryType: "episodic",
    confidence: 0.8,
    importance: 0.7,
    keywords: ["test",],
    pinned: false,
    scope: "character",
    privacy: "shared",
    shareability: null,
    createdAt: "2026-01-01T00:00:00Z",
    updatedAt: "2026-01-01T00:00:00Z",
    ...overrides,
  };
}

/**
 * @param overrides
 */
function makeCtx(overrides: Partial<ProvisionContext> = {},): ProvisionContext {
  return {
    viewerId: "char-1",
    ownerId: "char-1",
    chatId: "chat-1",
    worldId: "world-1",
    participantIds: ["char-1", "user-1",],
    ...overrides,
  };
}

describe("snapshot isolation", () => {
  test("withholds memories bound to another replay branch", () => {
    const mem = makeMemory({ id: "m-branch", branchId: "replay-a", },);
    expect(provisionMemories([mem,], makeCtx({ branchId: "replay-b", },),).accepted,).toEqual([],);
    expect(provisionMemories([mem,], makeCtx({ branchId: "replay-a", },),).accepted,).toEqual([mem,],);
    expect(provisionMemories([mem,], makeCtx({},),).accepted,).toEqual([mem,],);
  });

  test("withholds memories formed after the viewer's world version", () => {
    const mem = makeMemory({ id: "m-future", worldVersion: 5, },);
    expect(provisionMemories([mem,], makeCtx({ worldVersion: 4, },),).accepted,).toEqual([],);
    expect(provisionMemories([mem,], makeCtx({ worldVersion: 5, },),).accepted,).toEqual([mem,],);
  });
});

describe("rating isolation", () => {
  test("withholds an NSFW memory from an SFW consuming chat", () => {
    const mem = makeMemory({
      id: "m-nsfw",
      sourceNsfwEnabled: true,
      sourceNsfwRating: NSFWContentRating.NSFW_MODERATE,
    },);

    expect(
      provisionMemories([mem,], makeCtx({ targetNsfwEnabled: false, targetNsfwRating: NSFWContentRating.SFW, },),)
        .accepted,
    ).toEqual([],);

    expect(
      provisionMemories(
        [mem,],
        makeCtx({
          targetNsfwEnabled: true,
          targetNsfwRating: NSFWContentRating.NSFW_MILD,
        },),
      ).accepted,
    ).toEqual([],);

    expect(
      provisionMemories(
        [mem,],
        makeCtx({
          targetNsfwEnabled: true,
          targetNsfwRating: NSFWContentRating.NSFW_MODERATE,
        },),
      ).accepted,
    ).toEqual([mem,],);
  });

  test("legacy unstamped memories stay injectable", () => {
    const mem = makeMemory({ id: "m-legacy", },);
    expect(
      provisionMemories([mem,], makeCtx({ targetNsfwEnabled: false, targetNsfwRating: NSFWContentRating.SFW, },),)
        .accepted,
    ).toEqual([mem,],);
  });
});

// ─── Scope Filtering ──────────────────────────────────────────

describe("assertAssistantScopeMarking", () => {
  test("accepts the assistant/shared marking", () => {
    expect(() => assertAssistantScopeMarking({ scope: "assistant", privacy: "shared", },)).not.toThrow();
  });

  test("rejects scope drift", () => {
    expect(() => assertAssistantScopeMarking({ scope: "character", privacy: "shared", },)).toThrow(
      /assistant-scope promotion drift/,
    );

    expect(() => assertAssistantScopeMarking({ scope: "harness", privacy: "shared", },)).toThrow(
      /assistant-scope promotion drift/,
    );
  });

  test("rejects privacy drift", () => {
    expect(() => assertAssistantScopeMarking({ scope: "assistant", privacy: "private", },)).toThrow(
      /assistant-scope promotion drift/,
    );
  });

  test("assistant-scope memories are admitted for every viewer (the leak the assertion guards)", () => {
    const mem = makeMemory({ id: "m-a", scope: "assistant", actorId: "other-actor", },);
    const result = provisionMemories([mem,], makeCtx({ viewerId: "char-2", },),);
    expect(result.accepted,).toHaveLength(1,);
  });
});

describe("provisionMemories — scope filtering", () => {
  test("character memory accepted for owner", () => {
    const mem = makeMemory({ id: "m1", scope: "character", actorId: "char-1", },);
    const result = provisionMemories([mem,], makeCtx({ viewerId: "char-1", },),);
    expect(result.accepted,).toHaveLength(1,);
    expect(result.rejected,).toHaveLength(0,);
  });

  test("character memory rejected for non-owner", () => {
    const mem = makeMemory({ id: "m1", scope: "character", actorId: "char-1", },);
    const result = provisionMemories([mem,], makeCtx({ viewerId: "char-2", },),);
    expect(result.accepted,).toHaveLength(0,);
    expect(result.rejected[0]!.reason,).toBe("scope:character_not_owner",);
  });

  test("world memory accepted when in same world", () => {
    const mem = makeMemory({ id: "m1", scope: "world", worldId: "world-1", },);
    const result = provisionMemories([mem,], makeCtx({ worldId: "world-1", },),);
    expect(result.accepted,).toHaveLength(1,);
  });

  test("world memory rejected when different world", () => {
    const mem = makeMemory({ id: "m1", scope: "world", worldId: "world-2", },);
    const result = provisionMemories([mem,], makeCtx({ worldId: "world-1", },),);
    expect(result.accepted,).toHaveLength(0,);
    expect(result.rejected[0]!.reason,).toBe("scope:world_mismatch",);
  });

  test("world memory rejected when no world context", () => {
    const mem = makeMemory({ id: "m1", scope: "world", worldId: "world-1", },);
    const result = provisionMemories([mem,], makeCtx({ worldId: null, },),);
    expect(result.accepted,).toHaveLength(0,);
  });

  test("assistant memory accepted for any viewer", () => {
    const mem = makeMemory({ id: "m1", scope: "assistant", userId: "user-1", },);
    const result = provisionMemories([mem,], makeCtx({ viewerId: "char-2", },),);
    expect(result.accepted,).toHaveLength(1,);
  });

  test("party memory accepted when source chat is in the party lineage", () => {
    const mem = makeMemory({ id: "m1", scope: "party", sourceChatId: "chat-root", },);
    const result = provisionMemories(
      [mem,],
      makeCtx({ partyChatIds: ["chat-root", "chat-branch",], },),
    );

    expect(result.accepted,).toHaveLength(1,);
  });

  test("party memory rejected when source chat is outside the lineage", () => {
    const mem = makeMemory({ id: "m1", scope: "party", sourceChatId: "chat-other", },);
    const result = provisionMemories([mem,], makeCtx({ partyChatIds: ["chat-root",], },),);
    expect(result.accepted,).toHaveLength(0,);
    expect(result.rejected[0]!.reason,).toBe("scope:party_mismatch",);
  });

  test("party memory rejected when lineage context is absent", () => {
    const mem = makeMemory({ id: "m1", scope: "party", sourceChatId: "chat-root", },);
    const result = provisionMemories([mem,], makeCtx(),);
    expect(result.accepted,).toHaveLength(0,);
    expect(result.rejected[0]!.reason,).toBe("scope:party_mismatch",);
  });

  test("timeline memory accepted when bound to the chat's timeline", () => {
    const mem = makeMemory({ id: "m1", scope: "timeline", timelineId: "prime", },);
    const result = provisionMemories([mem,], makeCtx({ timelineId: "prime", },),);
    expect(result.accepted,).toHaveLength(1,);
  });

  test("timeline memory rejected across timelines", () => {
    const mem = makeMemory({ id: "m1", scope: "timeline", timelineId: "alt", },);
    const result = provisionMemories([mem,], makeCtx({ timelineId: "prime", },),);
    expect(result.accepted,).toHaveLength(0,);
    expect(result.rejected[0]!.reason,).toBe("scope:timeline_mismatch",);
  });

  test("timeline memory rejected when timeline context is absent", () => {
    const mem = makeMemory({ id: "m1", scope: "timeline", timelineId: "prime", },);
    const result = provisionMemories([mem,], makeCtx(),);
    expect(result.accepted,).toHaveLength(0,);
    expect(result.rejected[0]!.reason,).toBe("scope:timeline_mismatch",);
  });

  test("harness memory accepted when bound to the consuming chat", () => {
    const mem = makeMemory({ id: "m1", scope: "harness", sourceChatId: "chat-1", },);
    const result = provisionMemories([mem,], makeCtx({ chatId: "chat-1", },),);
    expect(result.accepted,).toHaveLength(1,);
    expect(result.rejected,).toHaveLength(0,);
  });

  test("harness memory rejected in an unrelated chat (no cross-chat leakage)", () => {
    const mem = makeMemory({
      id: "m1",
      scope: "harness",
      worldId: "world-1",
      sourceChatId: "chat-root",
      timelineId: "prime",
    },);

    const result = provisionMemories(
      [mem,],
      makeCtx({ chatId: "chat-other", partyChatIds: ["chat-root",], timelineId: "prime", },),
    );

    expect(result.accepted,).toHaveLength(0,);
    expect(result.rejected[0]!.reason,).toBe("scope:harness_mismatch",);
  });

  test("harness memory rejected without a source chat binding", () => {
    const mem = makeMemory({ id: "m1", scope: "harness", },);
    const result = provisionMemories([mem,], makeCtx(),);
    expect(result.accepted,).toHaveLength(0,);
    expect(result.rejected[0]!.reason,).toBe("scope:harness_mismatch",);
  });

  test("secret memory stays inside its timeline even for a trusted viewer", () => {
    const mem = makeMemory({
      id: "m1",
      scope: "timeline",
      timelineId: "alt",
      privacy: "secret",
      actorId: "char-1",
      shareability: JSON.stringify({
        shareProbability: 0,
        trustedActorIds: ["char-2",],
        blockedActorIds: [],
      },),
    },);

    const result = provisionMemories([mem,], makeCtx({ viewerId: "char-2", timelineId: "prime", },),);
    expect(result.accepted,).toHaveLength(0,);
    expect(result.rejected[0]!.reason,).toBe("scope:timeline_mismatch",);
  });

  test("secret harness memory from another chat is rejected for a trusted viewer", () => {
    const mem = makeMemory({
      id: "m1",
      scope: "harness",
      privacy: "secret",
      actorId: "char-1",
      sourceChatId: "other",
      shareability: JSON.stringify({
        shareProbability: 0,
        trustedActorIds: ["char-2",],
        blockedActorIds: [],
      },),
    },);

    const result = provisionMemories([mem,], makeCtx({ viewerId: "char-2", chatId: "current", },),);
    expect(result.accepted,).toHaveLength(0,);
    expect(result.rejected[0]!.reason,).toBe("scope:harness_mismatch",);
  });

  test("trusted secret harness and party shares pass inside their own scope", () => {
    const shareability = JSON.stringify({
      shareProbability: 0,
      trustedActorIds: ["char-2",],
      blockedActorIds: [],
    },);

    const harness = makeMemory({
      id: "m1",
      scope: "harness",
      privacy: "secret",
      actorId: "char-1",
      sourceChatId: "chat-1",
      shareability,
    },);

    const party = makeMemory({
      id: "m2",
      scope: "party",
      privacy: "secret",
      actorId: "char-1",
      sourceChatId: "chat-root",
      shareability,
    },);

    const harnessResult = provisionMemories([harness,], makeCtx({ viewerId: "char-2", chatId: "chat-1", },),);
    const partyResult = provisionMemories([party,], makeCtx({ viewerId: "char-2", partyChatIds: ["chat-root",], },),);
    expect(harnessResult.accepted,).toHaveLength(1,);
    expect(partyResult.accepted,).toHaveLength(1,);
  });
});

// ─── Privacy Filtering ────────────────────────────────────────

describe("provisionMemories — privacy filtering", () => {
  test("public memory visible to everyone", () => {
    const mem = makeMemory({ id: "m1", privacy: "public", },);
    const result = provisionMemories([mem,], makeCtx({ viewerId: "stranger", },),);
    expect(result.accepted,).toHaveLength(1,);
  });

  test("shared memory visible to owner", () => {
    const mem = makeMemory({ id: "m1", privacy: "shared", },);
    const result = provisionMemories([mem,], makeCtx({ viewerId: "char-1", },),);
    expect(result.accepted,).toHaveLength(1,);
  });

  test("shared memory not auto-visible to non-owner", () => {
    const mem = makeMemory({ id: "m1", privacy: "shared", actorId: "char-1", },);
    const result = provisionMemories([mem,], makeCtx({ viewerId: "stranger", },),);
    expect(result.accepted,).toHaveLength(0,);
  });

  test("private memory visible only to owner", () => {
    const mem = makeMemory({ id: "m1", privacy: "private", actorId: "char-1", },);
    const result = provisionMemories([mem,], makeCtx({ viewerId: "char-1", },),);
    expect(result.accepted,).toHaveLength(1,);

    const result2 = provisionMemories([mem,], makeCtx({ viewerId: "char-2", },),);
    expect(result2.accepted,).toHaveLength(0,);
    expect(result2.rejected[0]!.reason,).toBe("scope:character_not_owner",);
  });

  test("secret memory withheld from non-trusted non-owner", () => {
    const mem = makeMemory({
      id: "m1",
      privacy: "secret",
      actorId: "char-1",
      shareability: JSON.stringify({ shareProbability: 0, trustedActorIds: [], blockedActorIds: [], },),
    },);

    const result = provisionMemories([mem,], makeCtx({ viewerId: "char-2", randomFn: () => 0.5, },),);
    expect(result.accepted,).toHaveLength(0,);
  });

  test("secret memory shared with trusted actor", () => {
    const mem = makeMemory({
      id: "m1",
      privacy: "secret",
      actorId: "char-1",
      shareability: JSON.stringify({ shareProbability: 0, trustedActorIds: ["char-2",], blockedActorIds: [], },),
    },);

    const result = provisionMemories([mem,], makeCtx({ viewerId: "char-2", },),);
    expect(result.accepted,).toHaveLength(1,);
  });
});

// ─── Token Budget ─────────────────────────────────────────────

describe("provisionMemories — recall ACL parity", () => {
  test("provision and vector recall return the same allow set for a viewer", async () => {
    createLogger({ level: "error", },);
    const { db, sqlite, } = await createTestDb();
    try {
      const actorA = `parity-a-${crypto.randomUUID()}`;
      const actorB = `parity-b-${crypto.randomUUID()}`;
      await insertActors(db, "Parity A", { id: actorA, },);
      await insertActors(db, "Parity B", { id: actorB, },);
      const publicId = `parity-public-${crypto.randomUUID()}`;
      const privateId = `parity-private-${crypto.randomUUID()}`;
      const blockedId = `parity-blocked-${crypto.randomUUID()}`;
      const sharedCharacterId = `parity-shared-char-${crypto.randomUUID()}`;

      await insertActorMemories(db, actorA, "public fact", {
        id: publicId,
        scope: "character",
        privacy: "public",
      },);

      await insertActorMemories(db, actorA, "private fact", {
        id: privateId,
        scope: "character",
        privacy: "private",
      },);

      await insertActorMemories(db, actorA, "blocked fact", {
        id: blockedId,
        scope: "character",
        privacy: "secret",
        shareability: JSON.stringify({ blockedActorIds: [actorB,], },),
      },);

      await insertActorMemories(db, actorA, "shared character fact", {
        id: sharedCharacterId,
        scope: "character",
        privacy: "shared",
      },);

      const memories: MemoryEntry[] = [
        makeMemory({ id: publicId, actorId: actorA, scope: "character", privacy: "public", },),
        makeMemory({ id: privateId, actorId: actorA, scope: "character", privacy: "private", },),
        makeMemory({
          id: blockedId,
          actorId: actorA,
          scope: "character",
          privacy: "secret",
          shareability: JSON.stringify({ blockedActorIds: [actorB,], },),
        },),
        makeMemory({ id: sharedCharacterId, actorId: actorA, scope: "character", privacy: "shared", },),
      ];

      for (const memory of memories) {
        await storeEmbedding(db, memory.id, new Float32Array([1, 0,],), "m",);
      }

      const ctx = makeCtx({
        viewerId: actorB,
        ownerId: actorA,
        participantIds: [actorA, actorB,],
      },);

      const provisionAllowed = provisionMemories(memories, ctx,).accepted.map((m,) => m.id).sort();
      const recallAllowed = Array.from(
        await getStoredVectors(db, memories.map((m,) => m.id), {
          viewerId: actorB,
          participantIds: [actorA, actorB,],
        },),
        ([id,],) => id,
      ).sort();

      expect(provisionAllowed,).toEqual([publicId,],);
      expect(recallAllowed,).toEqual(provisionAllowed,);
    } finally {
      sqlite.close();
    }
  });
});

describe("provisionMemories — token budget", () => {
  test("fits memories within budget", () => {
    const mem1 = makeMemory({ id: "m1", content: "Short", importance: 0.9, confidence: 0.9, },);
    const mem2 = makeMemory({ id: "m2", content: "A".repeat(4000,), importance: 0.5, confidence: 0.5, },); // ~1000 tokens
    const result = provisionMemories([mem1, mem2,], makeCtx(), 500,);
    // mem1 (pinned=false, ~2 tokens) fits; mem2 (~1000 tokens) exceeds remaining budget
    expect(result.accepted.length,).toBeLessThanOrEqual(2,);
    expect(result.tokensUsed,).toBeLessThanOrEqual(500,);
  });

  test("pinned memories always included", () => {
    const mem1 = makeMemory({ id: "m1", content: "Pinned".repeat(100,), pinned: true, importance: 0.1, },);
    const mem2 = makeMemory({ id: "m2", content: "Important", importance: 0.9, confidence: 0.9, },);
    const result = provisionMemories([mem1, mem2,], makeCtx(), 200,);
    expect(result.accepted.some((m,) => m.id === "m1"),).toBe(true,);
  });
});

// ─── Mixed Scenarios ──────────────────────────────────────────

describe("provisionMemories — mixed scenarios", () => {
  test("filters multiple memories with different privacy levels", () => {
    const memories = [
      makeMemory({ id: "m1", privacy: "public", scope: "character", actorId: "char-1", },),
      makeMemory({ id: "m2", privacy: "private", scope: "character", actorId: "char-1", },),
      makeMemory({
        id: "m3",
        privacy: "secret",
        scope: "character",
        actorId: "char-1",
        shareability: JSON.stringify({ shareProbability: 0, trustedActorIds: [], blockedActorIds: [], },),
      },),
      makeMemory({ id: "m4", scope: "character", actorId: "char-2", },), // wrong owner
    ];

    const result = provisionMemories(memories, makeCtx({ viewerId: "char-1", randomFn: () => 0.5, },),);
    // m1: public ✓, m2: private+owner ✓, m3: secret+owner ✓, m4: wrong owner ✗
    expect(result.accepted,).toHaveLength(3,);
    expect(result.rejected,).toHaveLength(1,);
  });

  test("world memories included alongside character memories", () => {
    const memories = [
      makeMemory({ id: "m1", scope: "character", actorId: "char-1", },),
      makeMemory({ id: "m2", scope: "world", worldId: "world-1", },),
    ];

    const result = provisionMemories(memories, makeCtx({ viewerId: "char-1", worldId: "world-1", },),);
    expect(result.accepted,).toHaveLength(2,);
  });
});
