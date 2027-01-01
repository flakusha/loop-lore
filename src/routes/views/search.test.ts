// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for views/search serve functions (gallery / characters / worlds).
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertAssets,
  insertAssetTags,
  insertLocations,
  insertLocationStates,
  insertUsers,
  insertWorldLicenses,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { type ViewsViewer, } from "./access";
import { loadGallerySearchViewModel, serveCharactersSearch, serveGallerySearch, serveWorldsSearch, } from "./search";

describe("views/search — gallery", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: "owner" as never, },);
    await insertAssets(db, "owner", "sword.png", "image/png", "image", 2048, "path/a", { id: "asset-1" as never, },);
    await insertAssets(db, "owner", "theme.mp3", "audio/mpeg", "audio", 3_000_000, "path/b", {
      id: "asset-2" as never,
    },);

    await insertAssets(db, "owner", "intro.mp4", "video/mp4", "video", 10_000_000, "path/c", {
      id: "asset-3" as never,
    },);

    await insertAssetTags(db, "asset-1", "cozy", { scope: "global", },);
  },);

  afterAll(() => sqlite.close());

  test("empty query returns all assets sorted by filename", async () => {
    const res = await serveGallerySearch(db, new URLSearchParams(), "owner", "user",);
    const html = await res.text();
    expect(html,).toContain('data-testid="asset-card-asset-1"',);
    expect(html,).toContain('data-testid="asset-card-asset-2"',);
    expect(html,).toContain('data-testid="asset-card-asset-3"',);
  });

  test("query filters by filename", async () => {
    const res = await serveGallerySearch(db, new URLSearchParams({ q: "sword", },), "owner", "user",);
    const html = await res.text();
    expect(html,).toContain("asset-card-asset-1",);
    expect(html,).not.toContain("asset-card-asset-2",);
  });

  test("type filter narrows asset type", async () => {
    const res = await serveGallerySearch(db, new URLSearchParams({ type: "audio", },), "owner", "user",);
    const html = await res.text();
    expect(html,).toContain("asset-card-asset-2",);
    expect(html,).not.toContain("asset-card-asset-1",);
  });

  test("tag param narrows to tagged assets", async () => {
    const res = await serveGallerySearch(db, new URLSearchParams({ tag: "cozy", },), "owner", "user",);
    const html = await res.text();
    expect(html,).toContain("asset-card-asset-1",);
    expect(html,).not.toContain("asset-card-asset-2",);
    expect(html,).not.toContain("asset-card-asset-3",);
  });

  test("tag param with no matches renders empty state", async () => {
    const res = await serveGallerySearch(db, new URLSearchParams({ tag: "missing-tag", },), "owner", "user",);
    const html = await res.text();
    expect(html,).toContain("gallery-empty",);
  });

  test("cards expose visible tags as data-tags", async () => {
    const res = await serveGallerySearch(db, new URLSearchParams(), "owner", "user",);
    const html = await res.text();
    expect(html,).toContain('data-tags="cozy"',);
  });

  test("no matches renders empty state", async () => {
    const res = await serveGallerySearch(db, new URLSearchParams({ q: "zzz-nothing", },), "owner", "user",);
    const html = await res.text();
    expect(html,).toContain("gallery-empty",);
  });

  test("renders per-type thumbnails", async () => {
    const res = await serveGallerySearch(db, new URLSearchParams(), "owner", "user",);
    const html = await res.text();
    expect(html,).toContain("/api/v1/assets/asset-1/thumb",); // image
    expect(html,).toContain("🎵",); // audio
    expect(html,).toContain("🎬",); // video
  });

  test("anonymous search sees no private assets", async () => {
    const res = await serveGallerySearch(db, new URLSearchParams(), null, null,);
    const html = await res.text();
    expect(html,).toContain("gallery-empty",);
  });

  test("cross-user private assets are excluded", async () => {
    await insertUsers(db, "mallory", "Mallory", { id: "mallory" as never, },);
    await insertAssets(db, "mallory", "secret2.png", "image/png", "image", 10, "p/s2", {
      id: "b-secret" as never,
      visibility: "private" as never,
    },);

    const asOwner = await serveGallerySearch(db, new URLSearchParams({ q: "secret2", },), "owner", "user",);
    expect(await asOwner.text(),).not.toContain("asset-card-b-secret",);

    const asMallory = await serveGallerySearch(db, new URLSearchParams({ q: "secret2", },), "mallory", "user",);
    expect(await asMallory.text(),).toContain("asset-card-b-secret",);
  });

  test("escapes filenames", async () => {
    await db
      .insertInto("assets",)
      .values({
        id: "asset-x",
        owner_id: "owner",
        filename: "<script>alert(1)</script>.png",
        mime_type: "image/png",
        asset_type: "image",
        size_bytes: 10,
        storage_path: "p",
        created_at: new Date().toISOString(),
      },)
      .execute();

    const res = await serveGallerySearch(db, new URLSearchParams({ q: "script", },), "owner", "user",);
    const html = await res.text();
    expect(html,).not.toContain("<script>alert(1)</script>",);
    expect(html,).toContain("&lt;script&gt;",);
    await db.deleteFrom("assets",).where("id", "=", "asset-x",).execute();
  });

  test("page 2 returns a different slice than page 1", async () => {
    // Seed 205 assets so page 1 (200) and page 2 (5) have no overlap.
    const PAGE_SIZE = 200;
    for (let i = 1; i <= 205; i++) {
      await insertAssets(
        db,
        "owner",
        `asset-p${String(i,).padStart(3, "0",)}.png`,
        "image/png",
        "image",
        1024,
        `path/p${i}`,
        { id: `asset-p${i}` as never, },
      );
    }

    const vm1 = await loadGallerySearchViewModel({
      database: db,
      params: new URLSearchParams({ page: "1", },),
      actorId: "owner",
      actorRole: "user",
    },);

    const vm2 = await loadGallerySearchViewModel({
      database: db,
      params: new URLSearchParams({ page: "2", },),
      actorId: "owner",
      actorRole: "user",
    },);

    // Both view-models must carry pagination fields.
    expect(vm1.page,).toBe(1,);
    expect(vm1.pageSize,).toBe(PAGE_SIZE,);
    expect(vm2.page,).toBe(2,);
    expect(vm2.pageSize,).toBe(PAGE_SIZE,);

    // Page 1 must have exactly PAGE_SIZE rows; page 2 the remainder.
    expect(vm1.assets.length,).toBe(PAGE_SIZE,);
    expect(vm2.assets.length,).toBe(8,);

    // The two pages must be completely disjoint — no asset id appears on both.
    const ids1 = new Set(vm1.assets.map((a,) => a.id),);
    const ids2 = new Set(vm2.assets.map((a,) => a.id),);
    const overlap = [...ids1,].filter((id,) => ids2.has(id,));
    expect(overlap,).toEqual([],);
  });
});

describe("views/search — characters", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  const owner: ViewsViewer = { userId: "owner", userRole: null, };

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: "owner" as never, },);
    await insertActors(db, "Zed", {
      id: "actor-zed" as never,
      owner_id: "owner",
      actor_type: "character" as never,
      description: "grumpy",
    },);

    await insertActors(db, "Aria", {
      id: "actor-aria" as never,
      owner_id: "owner",
      actor_type: "character" as never,
    },);

    await insertActors(db, "User One", {
      id: "owner" as never,
      owner_id: "owner",
      actor_type: "user" as never,
    },);
  },);

  afterAll(() => sqlite.close());

  test("lists non-user actors sorted by name", async () => {
    const res = await serveCharactersSearch(db, new URLSearchParams(), owner,);
    const html = await res.text();
    expect(html,).toContain('data-testid="character-card-actor-aria"',);
    expect(html,).toContain('data-testid="character-card-actor-zed"',);
    expect(html.indexOf("actor-aria",),).toBeLessThan(html.indexOf("actor-zed",),);
    expect(html,).not.toContain("character-card-owner",); // user actor excluded
  });

  test("query filters by display_name", async () => {
    const res = await serveCharactersSearch(db, new URLSearchParams({ q: "aria", },), owner,);
    const html = await res.text();
    expect(html,).toContain("actor-aria",);
    expect(html,).not.toContain("actor-zed",);
  });

  test("no matches renders empty state", async () => {
    const res = await serveCharactersSearch(db, new URLSearchParams({ q: "nobody-here", },), owner,);
    const html = await res.text();
    expect(html,).toContain("characters-empty",);
  });

  test("renders placeholder avatar when no asset", async () => {
    const res = await serveCharactersSearch(db, new URLSearchParams(), owner,);
    const html = await res.text();
    expect(html,).toContain("<span>👤</span>",);
  });

  test("escapes character names and descriptions", async () => {
    await db
      .insertInto("actors",)
      .values({
        id: "actor-bad",
        display_name: "<b>X</b>",
        actor_type: "character",
        agent_type: "ai" as never,
        description: "evil <i>guy</i>",
        owner_id: "owner",
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },)
      .execute();

    const res = await serveCharactersSearch(db, new URLSearchParams({ q: "X", },), owner,);
    const html = await res.text();
    expect(html,).not.toContain("<b>X</b>",);
    expect(html,).not.toContain("<i>guy</i>",);
  });

  test("a non-owner sees none of another user's characters", async () => {
    await insertUsers(db, "mallory", "Mallory", { id: "mallory" as never, },);

    const asMallory = await serveCharactersSearch(db, new URLSearchParams(), {
      userId: "mallory",
      userRole: null,
    },);

    const html = await asMallory.text();
    // Neither the ids nor the names of owner's characters may appear.
    expect(html,).not.toContain("actor-aria",);
    expect(html,).not.toContain("actor-zed",);
    expect(html,).not.toContain("Aria",);
    expect(html,).not.toContain("Zed",);
    expect(html,).toContain("characters-empty",);
  });

  test("admin.character sees every user's characters", async () => {
    await insertUsers(db, "admin-user", "Admin", { id: "admin-user" as never, },);

    const asAdmin = await serveCharactersSearch(db, new URLSearchParams(), {
      userId: "admin-user",
      userRole: "admin",
    },);

    const html = await asAdmin.text();
    expect(html,).toContain("actor-aria",);
    expect(html,).toContain("actor-zed",);
  });
});

describe("views/search — worlds", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "alice", "Alice", { id: "alice" as never, },);
    await insertUsers(db, "bob", "Bob", { id: "bob" as never, },);
    await insertWorlds(db, "alice", "Elm", { id: "world-elm" as never, description: "forest", },);
    await insertWorlds(db, "alice", "Ash", { id: "world-ash" as never, },);
    await insertWorlds(db, "bob", "Bog", { id: "world-bog" as never, },);
  },);

  afterAll(() => sqlite.close());

  test("admin sees all worlds", async () => {
    const res = await serveWorldsSearch(db, new URLSearchParams(), "alice", "admin",);
    const html = await res.text();
    expect(html,).toContain("world-card-world-elm",);
    expect(html,).toContain("world-card-world-bog",);
  });

  test("non-admin sees only own worlds", async () => {
    const res = await serveWorldsSearch(db, new URLSearchParams(), "alice", "user",);
    const html = await res.text();
    expect(html,).toContain("world-card-world-elm",);
    expect(html,).not.toContain("world-card-world-bog",);
  });

  test("query filters by name", async () => {
    const res = await serveWorldsSearch(db, new URLSearchParams({ q: "ash", },), "alice", "user",);
    const html = await res.text();
    expect(html,).toContain("world-card-world-ash",);
    expect(html,).not.toContain("world-card-world-elm",);
  });

  test("query filters by description as well as name", async () => {
    const res = await serveWorldsSearch(db, new URLSearchParams({ q: "forest", },), "alice", "user",);
    const html = await res.text();
    expect(html,).toContain("world-card-world-elm",);
    expect(html,).not.toContain("world-card-world-ash",);
  });

  test("LIKE wildcards in the query are matched literally", async () => {
    const res = await serveWorldsSearch(db, new URLSearchParams({ q: "%", },), "alice", "user",);
    const html = await res.text();
    expect(html,).toContain("No worlds match your search",);
  });

  test("no matches renders empty state", async () => {
    const res = await serveWorldsSearch(db, new URLSearchParams({ q: "void", },), "alice", "user",);
    const html = await res.text();
    expect(html,).toContain("No worlds match your search",);
  });

  test("escapes world names", async () => {
    await db
      .insertInto("worlds",)
      .values({
        id: "world-bad",
        owner_id: "alice",
        name: "<script>w</script>",
        description: null,
        lore: null,
        created_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      },)
      .execute();

    const res = await serveWorldsSearch(db, new URLSearchParams({ q: "script", },), "alice", "user",);
    const html = await res.text();
    expect(html,).not.toContain("<script>w</script>",);
  });

  test("search results render the same previews as the world list", async () => {
    const locationId = await insertLocations(db, "world-elm", "Hollow", { id: "loc-elm" as never, },);
    await insertLocationStates(db, locationId, "world-elm", {
      id: "state-elm" as never,
      npcs_present: JSON.stringify(["actor-a", "actor-b",],),
      time_of_day: "night",
      weather: "storm",
    },);

    const res = await serveWorldsSearch(db, new URLSearchParams({ q: "elm", },), "alice", "user",);
    const html = await res.text();
    expect(html,).toContain("📍 1 locations",);
    expect(html,).toContain("👤 2 NPCs",);
    expect(html,).toContain("night",);
    expect(html,).toContain("storm",);
    expect(html,).not.toContain("0 chats",);
  });

  test("localizes license summaries through the passed translator", async () => {
    await insertWorldLicenses(db, "world-ash", {
      spdx_or_custom: "spdx",
      spdx_id: "MIT",
      allowed_use: JSON.stringify(["view",],),
    },);

    const translate = (
      key: string,
    ) => ({ "worlds.license.kindSpdx": "SPDX-Kennung", "worlds.license.useFlags.view": "Lesen", }[
      key
    ] ?? key);

    const res = await serveWorldsSearch(db, new URLSearchParams({ q: "ash", },), "alice", "user", translate,);
    const html = await res.text();
    expect(html,).toContain("⚖ SPDX-Kennung MIT",);
    expect(html,).toContain("✓ Lesen",);
  });
});
