/**
 * Tests for routes/views/worlds-list.ts — dashboard card data + rendering
 * (TASK-world-dashboard previews).
 */
import { beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertLocations,
  insertLocationStates,
  insertWorldLicenses,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import {
  defaultTranslator,
  formatRelativeAge,
  loadWorldListCards,
  renderWorldCard,
} from "./worlds-list";

describe("defaultTranslator", () => {
  test("renders the English catalogue for a known key and echoes an unknown one", () => {
    expect(defaultTranslator("common.save",),).toBe("Save",);
    expect(defaultTranslator("no.such.key",),).toBe("no.such.key",);
  });
});

describe("loadWorldListCards", () => {
  let db: Kysely<DB>;
  let ownerId: string;
  let worldId: string;
  let emptyWorldId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());

    ownerId = uid();
    await db
      .insertInto("users",)
      .values({
        id: ownerId,
        username: `user-${ownerId}`,
        display_name: "Owner",
        role: "solo",
        status: "active",
        settings: "{}",
      },)
      .execute();

    worldId = uid();
    await insertWorlds(db, ownerId, "Preview World", {
      id: worldId,
      description: "A world with previews",
      updated_at: "2026-01-05T00:00:00.000Z",
    } as never,);

    const tavernId = await insertLocations(db, worldId, "Tavern",);
    const caveId = await insertLocations(db, worldId, "Cave",);
    await insertLocations(db, worldId, "Unused",);

    await insertLocationStates(db, tavernId, worldId, {
      time_of_day: "morning",
      weather: "clear",
      npcs_present: JSON.stringify(["actor-a", "actor-b", 42,],),
      updated_at: "2026-01-01T00:00:00.000Z",
    },);

    await insertLocationStates(db, caveId, worldId, {
      time_of_day: "night",
      weather: "storm",
      npcs_present: JSON.stringify(["actor-b", "actor-c",],),
      updated_at: "2026-01-02T00:00:00.000Z",
    },);

    await insertWorldLicenses(db, worldId, {
      spdx_or_custom: "spdx",
      spdx_id: "CC-BY-4.0",
      attribution: JSON.stringify({
        author: "Ada Lovelace",
        url: "https://example.test/world",
        notice: "Credit required",
      },),
      allowed_use: JSON.stringify(["view", "share",],),
      prohibited_use: JSON.stringify(["commercial",],),
    },);

    emptyWorldId = uid();
    await insertWorlds(db, ownerId, "Empty World", { id: emptyWorldId, } as never,);
  },);

  test("aggregates location counts, distinct NPCs and freshest conditions", async () => {
    const worlds = await db.selectFrom("worlds",).selectAll().execute();
    const cards = await loadWorldListCards(db, worlds,);
    const preview = cards.find((c,) => c.id === worldId);

    expect(preview,).toBeDefined();
    expect(preview?.locationCount,).toBe(3,);
    // Distinct actor ids across both states (non-string entries ignored).
    expect(preview?.npcCount,).toBe(3,);
    // Freshest state (cave, 2026-01-02) wins.
    expect(preview?.timeOfDay,).toBe("night",);
    expect(preview?.weather,).toBe("storm",);
    expect(preview?.description,).toBe("A world with previews",);
    expect(preview?.license,).toEqual({
      kind: "spdx",
      spdxId: "CC-BY-4.0",
      licenseText: null,
      attributionAuthor: "Ada Lovelace",
      attributionUrl: "https://example.test/world",
      attributionNotice: "Credit required",
      allowedUse: ["view", "share",],
      prohibitedUse: ["commercial",],
    },);
  });

  test("a world without locations or states gets zeroed previews", async () => {
    const cards = await loadWorldListCards(db, [{
      id: emptyWorldId,
      name: "Empty World",
      description: null,
      updated_at: null,
    },],);

    expect(cards,).toHaveLength(1,);
    expect(cards[0]?.locationCount,).toBe(0,);
    expect(cards[0]?.npcCount,).toBe(0,);
    expect(cards[0]?.timeOfDay,).toBeNull();
    expect(cards[0]?.weather,).toBeNull();
    expect(cards[0]?.license,).toBeNull();
  });

  test("empty input short-circuits to an empty list", async () => {
    expect(await loadWorldListCards(db, [],),).toEqual([],);
  });
});

describe("formatRelativeAge", () => {
  const NOW = Date.parse("2026-01-05T12:00:00.000Z",);

  test("formats just now / minutes / hours / days", () => {
    expect(formatRelativeAge("2026-01-05T11:59:40.000Z", NOW,),).toBe("just now",);
    expect(formatRelativeAge("2026-01-05T11:55:00.000Z", NOW,),).toBe("5m ago",);
    expect(formatRelativeAge("2026-01-05T09:00:00.000Z", NOW,),).toBe("3h ago",);
    expect(formatRelativeAge("2026-01-03T12:00:00.000Z", NOW,),).toBe("2d ago",);
  });

  test("falls back to the date beyond a month and to `never` for null/garbage", () => {
    expect(formatRelativeAge("2025-11-01T00:00:00.000Z", NOW,),).toBe("2025-11-01",);
    expect(formatRelativeAge(null, NOW,),).toBe("never",);
    expect(formatRelativeAge("not-a-date", NOW,),).toBe("never",);
  });

  test("localizes relative age labels through the translator", () => {
    const translate = (key: string, params?: Record<string, string | number>,) =>
      ({
        "worlds.ageNever": "jamais",
        "worlds.ageJustNow": "à l\x27instant",
        "worlds.ageMinutes": "{count} min",
        "worlds.ageHours": "{count} h",
        "worlds.ageDays": "{count} j",
      }[key] ?? key).replaceAll(/\{(\w+)\}/g, (m, name,) => String(params?.[name] ?? m,),);

    expect(formatRelativeAge(null, NOW, translate,),).toBe("jamais",);
    expect(formatRelativeAge("2026-01-05T11:59:40.000Z", NOW, translate,),).toBe("à l\x27instant",);
    expect(formatRelativeAge("2026-01-05T11:55:00.000Z", NOW, translate,),).toBe("5 min",);
    expect(formatRelativeAge("2026-01-05T09:00:00.000Z", NOW, translate,),).toBe("3 h",);
    expect(formatRelativeAge("2026-01-03T12:00:00.000Z", NOW, translate,),).toBe("2 j",);
  });
});

describe("renderWorldCard", () => {
  test("renders counts, conditions badges and escapes user content", () => {
    const html = renderWorldCard({
      id: "w1",
      name: "Evil <script>",
      description: "desc & <b>",
      updatedAt: "2026-01-05T11:55:00.000Z",
      locationCount: 7,
      npcCount: 2,
      timeOfDay: "night",
      weather: "storm",
      license: null,
    }, Date.parse("2026-01-05T12:00:00.000Z",),);

    expect(html,).toContain('data-testid="world-card-w1"',);
    expect(html,).toContain("📍 7 locations",);
    expect(html,).toContain("👤 2 NPCs",);
    expect(html,).toContain("5m ago",);
    expect(html,).toContain("night",);
    expect(html,).toContain("storm",);
    expect(html,).not.toContain("<script>",);
    expect(html,).toContain("&lt;script&gt;",);
    expect(html,).toContain("desc &amp; &lt;b&gt;",);
  });

  test("omits the conditions strip when no state data exists", () => {
    const html = renderWorldCard({
      id: "w2",
      name: "Bare",
      description: null,
      updatedAt: null,
      locationCount: 0,
      npcCount: 0,
      timeOfDay: null,
      weather: null,
      license: null,
    }, 0,);

    expect(html,).not.toContain("world-conditions",);
    expect(html,).toContain("never",);
    expect(html,).not.toContain("world-license-summary",);
  });

  test("renders SPDX or custom license summary with attribution and use flags", () => {
    const html = renderWorldCard({
      id: "w3",
      name: "Licensed",
      description: null,
      updatedAt: null,
      locationCount: 0,
      npcCount: 0,
      timeOfDay: null,
      weather: null,
      license: {
        kind: "custom",
        spdxId: null,
        licenseText: "<b>Custom</b> terms",
        attributionAuthor: "Eve <script>",
        attributionUrl: null,
        attributionNotice: "Keep notice",
        allowedUse: ["view",],
        prohibitedUse: ["commercial",],
      },
    }, 0,);

    expect(html,).toContain('data-testid="world-license-summary"',);
    expect(html,).toContain("⚖ Custom license &lt;b&gt;Custom&lt;/b&gt; terms",);
    expect(html,).toContain("© Eve &lt;script&gt; · Keep notice",);
    expect(html,).toContain("✓ View/read",);
    expect(html,).toContain("✗ Commercial",);
    expect(html,).not.toContain("<b>Custom</b>",);
    expect(html,).not.toContain("<script>",);
  });

  test("localizes license labels and humanizes unknown flags", () => {
    const translate = (key: string,) =>
      key === "worlds.license.kindCustom"
        ? "Licence personnalisée"
        : key === "worlds.license.useFlags.share"
        ? "Partager"
        : key;

    const html = renderWorldCard(
      {
        id: "w4",
        name: "Translated",
        description: null,
        updatedAt: null,
        locationCount: 0,
        npcCount: 0,
        timeOfDay: null,
        weather: null,
        license: {
          kind: "custom",
          spdxId: null,
          licenseText: "Terms",
          attributionAuthor: null,
          attributionUrl: null,
          attributionNotice: null,
          allowedUse: ["share", "unknown_flag",],
          prohibitedUse: ["unmapped_flag",],
        },
      },
      0,
      translate,
    );

    expect(html,).toContain("⚖ Licence personnalisée Terms",);
    expect(html,).toContain("✓ Partager",);
    expect(html,).toContain("✓ unknown flag",);
    expect(html,).toContain("✗ unmapped flag",);
  });

  test("localizes card id, count and age labels through the translator", () => {
    const translate = (key: string, params?: Record<string, string | number>,) =>
      ({
        "worlds.cardId": "ID : {id}",
        "worlds.cardLocations": "{count} lieux",
        "worlds.cardNpcs": "{count} PNJ",
        "worlds.ageMinutes": "il y a {count} min",
      }[key] ?? key).replaceAll(/\{(\w+)\}/g, (m, name,) => String(params?.[name] ?? m,),);

    const html = renderWorldCard(
      {
        id: "w5",
        name: "Localized",
        description: null,
        updatedAt: "2026-01-05T11:55:00.000Z",
        locationCount: 4,
        npcCount: 3,
        timeOfDay: null,
        weather: null,
        license: null,
      },
      Date.parse("2026-01-05T12:00:00.000Z",),
      translate,
    );

    expect(html,).toContain("ID : w5",);
    expect(html,).toContain("📍 4 lieux",);
    expect(html,).toContain("👤 3 PNJ",);
    expect(html,).toContain("il y a 5 min",);
  });
});
