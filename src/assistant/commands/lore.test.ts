// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the read-only lorebook commands: /lore-list, /lore-search,
 * /lore-show.
 *
 * Access model under test: world entries gate on `requireWorldAccess` for
 * the entry's world (another user's PRIVATE world is denied), actor entries
 * gate on `actors.owner_id` (another user's character lore is refused with
 * the same wording as "missing").
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { ActorType, WorldVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActorLoreEntries,
  insertActors,
  insertUsers,
  insertWorldLoreEntries,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import type { CommandContext, CommandHandler, } from "./registry";
import { getCommand, } from "./registry";

// Side-effect import: the handlers register themselves on module load.
import "./lore";

function mustGet(name: string,): CommandHandler {
  const handler = getCommand(name,);
  if (!handler) { throw new Error(`command not registered: ${name}`,); }
  return handler;
}

const loreList = mustGet("lore-list",);
const loreSearch = mustGet("lore-search",);
const loreShow = mustGet("lore-show",);

describe("lorebook commands", () => {
  let db: Kysely<DB>;
  let ownerId: string;
  let otherId: string;
  let worldId: string;
  let privateWorldId: string;
  let entryId: string;
  let charId: string;
  let otherCharId: string;

  const ctx = (overrides?: Partial<CommandContext>,): CommandContext => ({
    chatId: "chat-1",
    db,
    userId: ownerId,
    ...overrides,
  });

  beforeAll(async () => {
    ({ db, } = await createTestDb());
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  beforeEach(async () => {
    for (
      const table of [
        "actor_lore_entries",
        "world_lore_entries",
        "world_members",
        "actors",
        "worlds",
        "users",
      ] as const
    ) {
      await db.deleteFrom(table,).execute();
    }

    ownerId = `user-${crypto.randomUUID()}`;
    otherId = `user-${crypto.randomUUID()}`;
    await insertUsers(db, `owner-${ownerId}`, "Owner", { id: ownerId, },);
    await insertUsers(db, `other-${otherId}`, "Other", { id: otherId, },);

    worldId = await insertWorlds(db, ownerId, "Ashfall", { visibility: WorldVisibility.Private, },);
    privateWorldId = await insertWorlds(db, otherId, "Secrets", { visibility: WorldVisibility.Private, },);
    entryId = await insertWorldLoreEntries(db, worldId, "The ash gate seals at dusk.", {
      name: "Ash Gate",
      comment: "landmark",
      keys: '["gate","ash"]',
    },);

    await insertWorldLoreEntries(db, privateWorldId, "Another world's secret ritual.", {
      name: "Secret Ritual",
    },);

    charId = await insertActors(db, "Iria", {
      actor_type: ActorType.Character,
      owner_id: ownerId,
      agent_type: "ai",
    },);

    otherCharId = await insertActors(db, "Rival", {
      actor_type: ActorType.Character,
      owner_id: otherId,
      agent_type: "ai",
    },);

    await insertActorLoreEntries(db, charId, "Iria keeps a hidden flask.", { name: "Hidden Flask", },);
    await insertActorLoreEntries(db, otherCharId, "Rival's private notes.", { name: "Rival Notes", },);
  },);

  // ── /lore-list ────────────────────────────────────────────

  test("lists world entries for an explicit world id", async () => {
    const result = await loreList(["world", worldId,], ctx(),);
    expect(result.handled,).toBe(true,);
    expect(result.systemMessage,).toContain("Ash Gate",);
    expect(result.systemMessage,).toContain("landmark",);
    expect(result.systemMessage,).toContain(entryId,);
  });

  test("falls back to the active chat's world", async () => {
    const result = await loreList([], ctx({ activeChat: { id: "chat-1", worldId, }, },),);
    expect(result.systemMessage,).toContain("Ash Gate",);
  });

  test("lists character lore for an explicit actor id", async () => {
    const result = await loreList(["char", charId,], ctx(),);
    expect(result.systemMessage,).toContain("Hidden Flask",);
  });

  test("empty scope reports no entries", async () => {
    const emptyWorld = await insertWorlds(db, ownerId, "Bare", {},);
    const result = await loreList(["world", emptyWorld,], ctx(),);
    expect(result.systemMessage,).toContain("No lore entries",);
  });

  test("missing scope argument is a usage error", async () => {
    const result = await loreList([], ctx(),);
    expect(result.systemMessage,).toContain("Usage:",);
  });

  // ── /lore-search ──────────────────────────────────────────

  test("searches the active world and the caller's own characters", async () => {
    const result = await loreSearch(["gate",], ctx({ activeChat: { id: "chat-1", worldId, }, },),);
    expect(result.systemMessage,).toContain("Ash Gate",);
  });

  test("empty query is a usage error", async () => {
    const result = await loreSearch([], ctx(),);
    expect(result.systemMessage,).toContain("Usage:",);
  });

  test("oversized query is rejected", async () => {
    const result = await loreSearch(["x".repeat(201,),], ctx(),);
    expect(result.systemMessage,).toContain("Usage:",);
  });

  test("no matches reports an empty result", async () => {
    const result = await loreSearch(["zzz-nothing",], ctx({ activeChat: { id: "chat-1", worldId, }, },),);
    expect(result.systemMessage,).toContain("No lore matches",);
  });

  test("character section header shows the actor display name, not the uuid", async () => {
    const result = await loreSearch(["flask",], ctx(),);
    expect(result.systemMessage,).toContain(`**Character Iria:**`,);
    expect(result.systemMessage,).not.toContain(charId,);
  });

  test("multi-actor sections appear in actor order after the world section", async () => {
    await insertWorldLoreEntries(db, worldId, "The archivist keeps the gate ledger.", { name: "Gate Ledger", },);
    const secondId = await insertActors(db, "Vex", {
      actor_type: ActorType.Character,
      owner_id: ownerId,
      agent_type: "ai",
    },);

    await insertActorLoreEntries(db, secondId, "Vex keeps a brass lantern.", { name: "Brass Lantern", },);

    const result = await loreSearch(["keeps",], ctx({ activeChat: { id: "chat-1", worldId, }, },),);
    const msg = result.systemMessage ?? "";

    const worldAt = msg.indexOf("**World lore:**",);
    const iriaAt = msg.indexOf("**Character Iria:**",);
    const vexAt = msg.indexOf("**Character Vex:**",);
    expect(worldAt,).toBeGreaterThanOrEqual(0,);
    expect(iriaAt,).toBeGreaterThan(worldAt,);
    expect(vexAt,).toBeGreaterThan(iriaAt,);
  });

  test("search never surfaces another user's world or character lore", async () => {
    const result = await loreSearch(
      ["secret",],
      ctx({ activeChat: { id: "chat-1", worldId, }, },),
    );

    expect(result.systemMessage,).not.toContain("Secret Ritual",);
    expect(result.systemMessage,).not.toContain("Rival Notes",);
  });

  // ── /lore-show ────────────────────────────────────────────

  test("shows a world entry the caller can access", async () => {
    const result = await loreShow([entryId,], ctx(),);
    expect(result.systemMessage,).toContain("Ash Gate",);
    expect(result.systemMessage,).toContain("The ash gate seals at dusk.",);
  });

  test("denies a world entry in another user's private world", async () => {
    const other = await db
      .selectFrom("world_lore_entries",)
      .select("id",)
      .where("world_id", "=", privateWorldId,)
      .executeTakeFirst();

    if (!other) { throw new Error("fixture missing private entry",); }
    const result = await loreShow([other.id,], ctx(),);
    expect(result.systemMessage,).toContain("not found or access denied",);
    expect(result.systemMessage,).not.toContain("ritual",);
  });

  test("denies another user's character lore with the missing wording", async () => {
    const other = await db
      .selectFrom("actor_lore_entries",)
      .select("id",)
      .where("actor_id", "=", otherCharId,)
      .executeTakeFirst();

    if (!other) { throw new Error("fixture missing rival entry",); }
    const result = await loreShow([other.id,], ctx(),);
    expect(result.systemMessage,).toContain("not found or access denied",);
    expect(result.systemMessage,).not.toContain("Rival",);
  });

  test("shows the caller's own character lore", async () => {
    const own = await db
      .selectFrom("actor_lore_entries",)
      .select("id",)
      .where("actor_id", "=", charId,)
      .executeTakeFirst();

    if (!own) { throw new Error("fixture missing own entry",); }
    const result = await loreShow([own.id,], ctx(),);
    expect(result.systemMessage,).toContain("Hidden Flask",);
    expect(result.systemMessage,).toContain("hidden flask",);
  });

  test("an unknown id answers the denied wording", async () => {
    const result = await loreShow(["no-such-id",], ctx(),);
    expect(result.systemMessage,).toContain("not found or access denied",);
  });

  test("a missing id argument is a usage error", async () => {
    const result = await loreShow([], ctx(),);
    expect(result.systemMessage,).toContain("Usage:",);
  });
});
