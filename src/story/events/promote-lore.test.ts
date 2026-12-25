/**
 * Event → Lore Promotion tests.
 *
 * Promotes a validated world event into a structured `world_lore_entries` row with an
 * optional audience scope (docs/spec/lore.md §4). Covers:
 *   - content derivation (newLoreEntry / description fallback)
 *   - audience_scope JSON normalization + storage
 *   - audience-visibility after promotion (elf sees it, human does not)
 *   - empty content → no row
 *   - end-to-end: applyEvents on a WorldLoreUpdate event creates the structured row
 *     (and can be opted out via data.promoteToLore === false)
 */
import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { isLoreVisibleTo, parseLoreScope, } from "../../assistant/lore/audience";
import { WorldEventType, } from "../../db/enums-story";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, insertWorlds, } from "../../test-utils/insert-helpers";
import { applyEvents, } from "./application";
import { KNOWN_SUBJECT_KINDS, normalizeAudienceScope, promoteEventToLore, } from "./promote-lore";

/** */
async function setupWorld() {
  const env = await createTestDb();
  await insertUsers(env.db, "gm", "GM",);
  const user = await env.db.selectFrom("users",).select("id",).limit(1,).executeTakeFirstOrThrow();
  await insertWorlds(env.db, user.id, "Castle World",);
  const world = await env.db.selectFrom("worlds",).select("id",).limit(1,).executeTakeFirstOrThrow();
  return { ...env, worldId: world.id, };
}

describe("promoteEventToLore — event → world lore", () => {
  test("creates a structured world_lore_entries row from an event", async () => {
    try {
      createLogger({ level: "error", },);
    } catch {
      // Already initialized.
    }

    const { db, sqlite, worldId, } = await setupWorld();
    try {
      const id = await promoteEventToLore(db, worldId, {
        description: "A battle is won.",
        data: { newLoreEntry: "The western gate fell to the Dark Elf warband.", },
      },);

      expect(id,).toBeString();
      const rows = await db
        .selectFrom("world_lore_entries",)
        .select(["id", "world_id", "content", "audience_scope", "enabled",],)
        .where("id", "=", id!,)
        .execute();

      expect(rows,).toHaveLength(1,);
      expect(rows[0]!.world_id,).toBe(worldId,);
      expect(rows[0]!.content,).toBe("The western gate fell to the Dark Elf warband.",);
      expect(rows[0]!.enabled,).toBe("enabled",);
      // No audience scope supplied → null (visible to everyone).
      expect(rows[0]!.audience_scope,).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  test("stores a normalized audience_scope and gates visibility by race", async () => {
    const { db, sqlite, worldId, } = await setupWorld();
    try {
      await promoteEventToLore(db, worldId, {
        description: "New fact.",
        data: {
          newLoreEntry: "The Sacred Relic is hidden beneath the castle.",
          audienceScope: { subject: { kind: "race", race: "dark elf", }, },
        },
      },);

      const rows = await db.selectFrom("world_lore_entries",).select(["audience_scope",],).execute();
      expect(rows,).toHaveLength(1,);

      const scope = parseLoreScope(rows[0]!.audience_scope,);
      expect(scope,).not.toBeNull();

      const visibleToElf = isLoreVisibleTo({ audienceScope: scope, }, {
        race: "dark elf",
        professions: [],
        locationId: null,
      },);

      const visibleToHuman = isLoreVisibleTo({ audienceScope: scope, }, {
        race: "human",
        professions: [],
        locationId: null,
      },);

      expect(visibleToElf,).toBeTrue();
      expect(visibleToHuman,).toBeFalse();
    } finally {
      sqlite.close();
    }
  });

  test("rejects malformed audience_scope, storing null", async () => {
    const { db, sqlite, worldId, } = await setupWorld();
    try {
      await promoteEventToLore(db, worldId, {
        description: "New fact.",
        data: {
          newLoreEntry: "A strange omen appears in the sky.",
          audienceScope: { subject: { kind: "hyperspace", }, },
        },
      },);

      const rows = await db.selectFrom("world_lore_entries",).select("audience_scope",).execute();
      expect(rows,).toHaveLength(1,);
      expect(rows[0]!.audience_scope,).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  test("returns null and writes nothing when there is no content", async () => {
    const { db, sqlite, worldId, } = await setupWorld();
    try {
      const id = await promoteEventToLore(db, worldId, {
        description: "",
        data: {},
      },);

      expect(id,).toBeNull();
      const rows = await db.selectFrom("world_lore_entries",).select("id",).execute();
      expect(rows,).toHaveLength(0,);
    } finally {
      sqlite.close();
    }
  });
});

describe("applyEvents — WorldLoreUpdate promotes to structured lore", () => {
  test("creates a world_lore_entries row and honors promoteToLore opt-out", async () => {
    const { db, sqlite, worldId, } = await setupWorld();
    try {
      const countRows = () => db.selectFrom("world_lore_entries",).select("id",).execute();

      // Default: promoted.
      await applyEvents({
        db,
        worldId,
        events: [{
          type: WorldEventType.WorldLoreUpdate,
          timestamp: new Date().toISOString(),
          description: "Lore update",
          data: { newLoreEntry: "The old king died and his heir was crowned.", },
        },],
      },);

      expect(await countRows(),).toHaveLength(1,);

      // Opt-out: data.promoteToLore === false suppresses promotion.
      await applyEvents({
        db,
        worldId,
        events: [{
          type: WorldEventType.WorldLoreUpdate,
          timestamp: new Date().toISOString(),
          description: "Lore update",
          data: { newLoreEntry: "A private court secret.", promoteToLore: false, },
        },],
      },);

      expect(await countRows(),).toHaveLength(1,);
    } finally {
      sqlite.close();
    }
  });
});

describe("promoteEventToLore — rarity → priority mapping", () => {
  /** Read back the promoted row's priority by content. */
  async function priorityOf(db: Kysely<DB>, content: string,): Promise<number> {
    const row = await db
      .selectFrom("world_lore_entries",)
      .select("priority",)
      .where("content", "=", content,)
      .executeTakeFirstOrThrow();

    return row.priority;
  }

  test("a valid rarity sets the priority from the documented mapping", async () => {
    const { db, sqlite, worldId, } = await setupWorld();
    try {
      await promoteEventToLore(db, worldId, {
        description: "A legend is born.",
        data: { newLoreEntry: "The artifact sleeps beneath the tarn.", rarity: "legendary", },
      },);

      expect(await priorityOf(db, "The artifact sleeps beneath the tarn.",),).toBe(40,);
    } finally {
      sqlite.close();
    }
  });

  test("an absent rarity keeps the behavior-preserving priority 0", async () => {
    const { db, sqlite, worldId, } = await setupWorld();
    try {
      await promoteEventToLore(db, worldId, {
        description: "A battle is won.",
        data: { newLoreEntry: "The western gate fell at dusk.", },
      },);

      expect(await priorityOf(db, "The western gate fell at dusk.",),).toBe(0,);
    } finally {
      sqlite.close();
    }
  });

  test("an invalid rarity is ignored — priority 0, no throw", async () => {
    const { db, sqlite, worldId, } = await setupWorld();
    try {
      await promoteEventToLore(db, worldId, {
        description: "A rumor spreads.",
        data: { newLoreEntry: "The tavern keeper lies about dragons.", rarity: "MYTHIC", },
      },);

      expect(await priorityOf(db, "The tavern keeper lies about dragons.",),).toBe(0,);
    } finally {
      sqlite.close();
    }
  });
});

describe("normalizeAudienceScope — event audience scope validation", () => {
  test("undefined, null, and non-object values are rejected", () => {
    expect(normalizeAudienceScope(undefined,),).toBeNull();
    expect(normalizeAudienceScope(null,),).toBeNull();
    expect(normalizeAudienceScope("world",),).toBeNull();
    expect(normalizeAudienceScope(42,),).toBeNull();
  });

  test("a scope without a subject normalizes to a subject-less scope", () => {
    const bare = normalizeAudienceScope({ extra: true, },);
    expect(bare,).not.toBeNull();
    expect(bare,).toStrictEqual({},);

    // A top-level boolean `requires_presence` is honoured on the no-subject
    // path exactly like on subject-bearing scopes.
    expect(normalizeAudienceScope({ requires_presence: true, },),)
      .toStrictEqual({ requires_presence: true, },);

    expect(normalizeAudienceScope({ requires_presence: false, },),)
      .toStrictEqual({ requires_presence: false, },);

    expect(normalizeAudienceScope({ requires_presence: "yes", extra: 1, },),)
      .toStrictEqual({},);
  });

  test("a non-object subject is rejected", () => {
    expect(normalizeAudienceScope({ subject: "world", },),).toBeNull();
    expect(normalizeAudienceScope({ subject: null, },),).toBeNull();
    expect(normalizeAudienceScope({ subject: 7, },),).toBeNull();
  });

  test("an unknown subject kind is rejected", () => {
    expect(normalizeAudienceScope({ subject: { kind: "npc", }, },),).toBeNull();
  });

  test("KNOWN_SUBJECT_KINDS lists exactly the documented kinds", () => {
    expect(Object.keys(KNOWN_SUBJECT_KINDS,).sort(),).toEqual(
      ["location", "profession", "race", "world",],
    );
  });

  test("a world subject normalizes with only the kind preserved", () => {
    expect(normalizeAudienceScope({ subject: { kind: "world", extra: 1, }, },),)
      .toEqual({ subject: { kind: "world", }, },);
  });

  test("a location subject requires a valid UUID locationId", () => {
    const ok = normalizeAudienceScope({
      subject: { kind: "location", locationId: "123e4567-e89b-12d3-a456-426614174000", },
    },);

    expect(ok,).toStrictEqual({
      subject: { kind: "location", locationId: "123e4567-e89b-12d3-a456-426614174000", },
    },);

    expect(normalizeAudienceScope({ subject: { kind: "location", locationId: "not-a-uuid", }, },),).toBeNull();
    expect(normalizeAudienceScope({ subject: { kind: "location", }, },),).toBeNull();
    expect(normalizeAudienceScope({ subject: { kind: "location", locationId: 42, }, },),).toBeNull();
  });

  test("profession and race subjects require a non-empty string value", () => {
    expect(normalizeAudienceScope({ subject: { kind: "profession", profession: "blacksmith", }, },),)
      .toEqual({ subject: { kind: "profession", profession: "blacksmith", }, },);

    expect(normalizeAudienceScope({ subject: { kind: "profession", profession: "   ", }, },),).toBeNull();
    expect(normalizeAudienceScope({ subject: { kind: "profession", profession: 3, }, },),).toBeNull();

    expect(normalizeAudienceScope({ subject: { kind: "race", race: "elf", }, },),)
      .toEqual({ subject: { kind: "race", race: "elf", }, },);

    expect(normalizeAudienceScope({ subject: { kind: "race", race: "", }, },),).toBeNull();
  });

  test("a boolean requires_presence is carried through, other types are dropped", () => {
    expect(normalizeAudienceScope({ subject: { kind: "world", }, requires_presence: false, },),)
      .toStrictEqual({ subject: { kind: "world", }, requires_presence: false, },);

    expect(normalizeAudienceScope({ subject: { kind: "world", }, requires_presence: "yes", },),)
      .toEqual({ subject: { kind: "world", }, },);
  });
});
