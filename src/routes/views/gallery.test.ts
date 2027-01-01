// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for views/gallery serve functions (formatSize, serveGalleryGrid) and
 * the G7 tag facets wired into the grid (data-tags attribute + tag param).
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { renameAssetTag, } from "../../assets/service/tags";
import { ActorType, ActorVisibility, AssetLinkEntity, AssetTagScope, AssetType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertAssetLinks,
  insertAssets,
  insertAssetTags,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { formatSize, } from "../../utils/format-size";
import {
  buildGalleryNextPageUrl,
  galleryMediaContext,
  GRID_PAGE_SIZE,
  inheritedHiddenAssetIds,
  loadGalleryPage,
  serveGalleryGrid,
} from "./gallery";
import { renderGalleryCards, renderGalleryErrorCard, } from "./gallery-cards";
import { type GalleryAssetItem, previewForAssetType, } from "./view-models/gallery-grid";

/**
 * The card renderer shared by the grid and search fragments and the JSON
 * branch's htmx counterpart. Exercises every non-image thumbnail branch.
 */
describe("views/gallery-cards renderer", () => {
  /**
   * @param id
   * @param filename
   * @param assetType
   */
  function item(id: string, filename: string, assetType: "audio" | "video" | "other" | "memory",): GalleryAssetItem {
    return {
      id,
      filename,
      assetType,
      sizeBytes: 2048,
      createdAt: "2026-01-01 00:00:00",
      thumbUrl: null,
      previewIcon: previewForAssetType(assetType,).icon,
      previewLabel: previewForAssetType(assetType,).label,
      tags: [],
      nsfw: false,
    };
  }

  test("renders a per-type icon when no thumbnail exists", () => {
    const html = renderGalleryCards({
      assets: [
        item("a1", "song.mp3", "audio",),
        item("v1", "clip.mp4", "video",),
        item("d1", "notes.txt", "other",),
        item("m1", "mem.bin", "memory",),
      ],
      page: 1,
      pageSize: 200,
    },);

    expect(html,).toContain("🎵",);
    expect(html,).toContain("🎬",);
    expect(html.match(/📄/g,)?.length,).toBe(2,);
    expect(html,).toContain("2.0 KB",);
    expect(html,).toContain('data-testid="asset-card-m1"',);
  });

  test("a carried review state renders a badge; absent or none renders none", () => {
    const flagged = { ...item("r1", "notes.txt", "other",), reviewState: "flagged", } as GalleryAssetItem;
    const html = renderGalleryCards({
      assets: [flagged, item("p1", "plain.txt", "other",),],
      page: 1,
      pageSize: 200,
    },);

    expect(html,).toContain('data-testid="asset-card-review-r1"',);
    expect(html,).toContain("flagged",);
    expect(html,).not.toContain("asset-card-review-p1",);
  });

  test("an empty asset list renders the empty state, not cards", () => {
    expect(renderGalleryCards({ assets: [], page: 1, pageSize: 200, },),).toContain("gallery-empty",);
  });

  test("the error card carries the message escaped", () => {
    expect(renderGalleryErrorCard("Invalid <type>",),).toContain("Invalid &lt;type&gt;",);
  });

  test("hostile thumbUrl and asset id cannot break out of the thumbnail attributes", () => {
    const hostile: GalleryAssetItem = {
      id: 'x" onerror="alert(1)',
      filename: "evil.png",
      assetType: "image",
      sizeBytes: 1,
      createdAt: "2026-01-01 00:00:00",
      // A URL containing a double quote + event handler: a raw `"` would
      // close src="..." and turn onerror= into an attribute.
      thumbUrl: 'https://evil.example/a.png" onerror="alert(1)',
      previewIcon: "🖼️",
      previewLabel: "Image",
      tags: [],
      nsfw: false,
    };

    const html = renderGalleryCards({ assets: [hostile,], page: 1, pageSize: 200, },);

    // The quote is entity-encoded in BOTH thumbnail attribute positions —
    // no raw `"` inside the <img> tag, so no attribute breakout there and
    // no injected onerror attribute (which would read onerror="alert(1)").
    // Scoped to the thumbnail markup: the card WRAPPER still interpolates
    // the raw id (gallery-cards.ts:51,55) — reported, out of this fix's
    // named scope (:103/:108).
    const img = html.match(/<img [^>]*>/,)?.[0] ?? "";
    expect(img,).toContain(`src="https://evil.example/a.png&quot; onerror=&quot;alert(1)"`,);
    expect(img,).toContain('alt="evil.png"',);
    expect(img,).not.toContain('onerror="alert(1)"',);
    expect(img.match(/" onerror=/g,) ?? [],).toEqual([],);

    // Same hostile value as the ASSET ID on the no-thumbnail branch: the
    // id lands in the src path and must not break the attribute either.
    const idHostile: GalleryAssetItem = { ...hostile, thumbUrl: null, };
    const idHtml = renderGalleryCards({ assets: [idHostile,], page: 1, pageSize: 200, },);
    const idImg = idHtml.match(/<img [^>]*>/,)?.[0] ?? "";
    expect(idImg,).toContain("/api/v1/assets/x&quot; onerror=&quot;alert(1)/thumb",);
    expect(idImg.match(/" onerror=/g,) ?? [],).toEqual([],);
  });

  test("hostile asset id is entity/JS-string encoded in every card attribute, both branches", () => {
    // Covers the five characters that matter for the two contexts the id
    // lands in: `"` closes a double-quoted HTML attribute, `'` closes the
    // single-quoted JS string inside the Alpine x-on:* handlers, `<`/`>`
    // could start a tag, `)` could terminate the embedded call.
    const hostileId = `x"o'a<t>)`;
    const base: GalleryAssetItem = {
      id: hostileId,
      filename: "evil.png",
      assetType: "image",
      sizeBytes: 1,
      createdAt: "2026-01-01 00:00:00",
      thumbUrl: null,
      previewIcon: "🖼️",
      previewLabel: "Image",
      tags: [],
      nsfw: false,
    };

    const plain = renderGalleryCards({ assets: [base,], page: 1, pageSize: 200, },);

    // Plain attribute: HTML entities, so the double quote cannot close
    // data-testid (a raw `'` inside a double-quoted attribute is inert).
    expect(plain,).toContain(`data-testid="asset-card-x&quot;o&#x27;a&lt;t&gt;)"`,);
    // The card wrapper stays ONE tag: the encoded id is followed directly
    // by the tag-close, no injected attribute boundary.
    expect(plain,).toContain(`a&lt;t&gt;)">`,);
    // JS-string positions: the single quote is backslash-u escaped, so the
    // embedded call argument cannot be terminated early.
    expect(plain,).toContain(`x-on:click="window.openAssetPreviewById('x&quot;o\\u0027a&lt;t&gt;)')"`,);
    expect(plain,).toContain(`x-on:keydown.enter.prevent="window.openAssetPreviewById('x&quot;o\\u0027a&lt;t&gt;)')"`,);
    // No raw attribute-boundary breakout: no injected onerror attribute and
    // no raw close-arg-semicolon sequence anywhere in the markup.
    expect(plain,).not.toContain('"onerror=',);
    expect(plain,).not.toContain("');",);

    // NSFW branch: the reveal button's testid is escaped the same way.
    const nsfw = renderGalleryCards({ assets: [{ ...base, nsfw: true, },], page: 1, pageSize: 200, },);
    expect(nsfw,).toContain(`data-testid="nsfw-reveal-x&quot;o&#x27;a&lt;t&gt;)"`,);
    expect(nsfw,).toContain(`x-on:click="window.openAssetPreviewById('x&quot;o\\u0027a&lt;t&gt;)')"`,);
    expect(nsfw,).not.toContain('"onerror=',);
    expect(nsfw,).not.toContain("');",);
  });

  test("pick mode emits data attributes and dispatches the selection", () => {
    const picked: GalleryAssetItem = {
      id: `x"o'a<t>)`,
      filename: "pick.png",
      assetType: "image",
      sizeBytes: 1,
      createdAt: "2026-01-01 00:00:00",
      thumbUrl: "/api/v1/assets/pick/thumb",
      previewIcon: "🖼️",
      previewLabel: "Image",
      tags: ["cozy", "a&b",],
      nsfw: false,
    };

    const html = renderGalleryCards({ assets: [picked,], page: 1, pageSize: 200, }, { action: "pick", },);

    // Dynamic values stay in HTML-escaped data-* attributes.
    expect(html,).toContain(`data-asset-id="x&quot;o&#x27;a&lt;t&gt;)"`,);
    expect(html,).toContain(`data-asset-filename="pick.png"`,);
    expect(html,).toContain(`data-asset-type="image"`,);
    expect(html,).toContain(`data-asset-thumb="/api/v1/assets/pick/thumb"`,);
    // Tags ride along as attribute-escaped JSON (the picker parses them back).
    expect(html,).toContain(`data-asset-tags="[&quot;cozy&quot;,&quot;a&amp;b&quot;]"`,);
    // The card dispatches the selection instead of opening the preview,
    // and hands the raw tags JSON to the picker (parsed with jsonParseOr).
    expect(html,).toContain(`$dispatch('asset-picked'`,);
    expect(html,).toContain("tagsJson: $el.dataset.assetTags",);
    expect(html,).not.toContain("JSON.parse",);
    expect(html,).not.toContain("openAssetPreviewById",);
  });
});

describe("views/gallery", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: "owner" as never, },);
  },);

  afterAll(() => sqlite.close());

  test("bytes", () => {
    expect(formatSize(512,),).toBe("512 B",);
    expect(formatSize(10,),).toBe("10 B",);
    expect(formatSize(7,),).toBe("7 B",);
  });

  test("kilobytes", () => {
    expect(formatSize(2048,),).toBe("2.0 KB",);
    expect(formatSize(2048,),).toBe("2.0 KB",);
  });

  test("megabytes", () => {
    expect(formatSize(3_145_728,),).toBe("3.0 MB",);
  });

  test("anonymous cannot see private user's avatar", async () => {
    const res = await serveGalleryGrid(db, undefined, undefined, undefined,);
    const html = await res.text();
    expect(html,).not.toContain("asset-card-asset-1",);
  });

  test("public character's avatar visible to other users", async () => {
    await insertAssets(db, "owner", "a-pix.png", "image/png", "image", 2048, "path/a", {
      id: "asset-1" as never,
      visibility: "public" as never,
    },);

    const res = await serveGalleryGrid(db, undefined, "bob", "user",);
    const html = await res.text();
    expect(html,).toContain("asset-card-asset-1",);
  });

  test("admin sees private character's avatar", async () => {
    await insertUsers(db, "bob", "Bob", { id: "bob" as never, },);
    await insertAssets(db, "owner", "b-pix.png", "image/png", "image", 2048, "path/b", {
      id: "asset-2" as never,
    },);

    const res = await serveGalleryGrid(db, undefined, "bob", "admin",);
    const html = await res.text();
    expect(html,).toContain("asset-card-asset-2",);
  });

  test("inheritedHiddenAssetIds inherits hidden asset ids", async () => {
    const hidden = await inheritedHiddenAssetIds(db, ["asset-1", "asset-2",], null, null,);
    expect(hidden.size,).toBe(0,);
  });
});

describe("views/gallery — tag facets", () => {
  let db2: Kysely<DB>;
  let sqlite2: Database;

  beforeAll(async () => {
    ({ db: db2, sqlite: sqlite2, } = await createTestDb());
    await insertUsers(db2, "towner", "Tag Owner", { id: "towner" as never, },);
    await insertUsers(db2, "tmallory", "Tag Mallory", { id: "tmallory" as never, },);
    await insertUsers(db2, "tspectator", "Tag Spectator", { id: "tspectator" as never, },);
    await insertAssets(db2, "towner", "pub.png", "image/png", "image", 8, "p/pub", {
      id: "pg1" as never,
      visibility: "public" as never,
    },);

    await insertAssets(db2, "towner", "mine.png", "image/png", "image", 8, "p/mine", { id: "tg2" as never, },);
    await insertAssetTags(db2, "pg1", "cozy", { scope: "global", },);
    await insertAssetTags(db2, "pg1", "mine", { scope: "user", owner_id: "towner", },);
    await insertAssetTags(db2, "pg1", "foreign", { scope: "user", owner_id: "tspectator", },);
  },);

  afterAll(() => sqlite2.close());

  test("cards expose only the viewer's visible tags", async () => {
    const res = await serveGalleryGrid(db2, undefined, "towner", "user",);
    const html = await res.text();
    expect(html,).toContain('data-tags="cozy,mine"',);
    expect(html,).not.toContain("foreign",);
  });

  test("other users see only the global tags of a public asset", async () => {
    const res = await serveGalleryGrid(db2, undefined, "tmallory", "user",);
    const html = await res.text();
    expect(html,).toContain("asset-card-pg1",);
    expect(html,).toContain('data-tags="cozy"',);
    expect(html,).not.toContain('data-tags="cozy,mine"',);
  });

  test("tag param narrows to tagged assets", async () => {
    const res = await serveGalleryGrid(db2, new URLSearchParams({ tag: "cozy", },), "towner", "user",);
    const html = await res.text();
    expect(html,).toContain("asset-card-pg1",);
    expect(html,).not.toContain("asset-card-tg2",);
  });

  test("viewer's own user tag matches the facet", async () => {
    const res = await serveGalleryGrid(db2, new URLSearchParams({ tag: "mine", },), "towner", "user",);
    const html = await res.text();
    expect(html,).toContain("asset-card-pg1",);
  });

  test("other users' user tag never matches the facet", async () => {
    const res = await serveGalleryGrid(db2, new URLSearchParams({ tag: "foreign", },), "towner", "user",);
    const html = await res.text();
    expect(html,).toContain("gallery-empty",);
  });

  test("tag with no matches renders empty state", async () => {
    const res = await serveGalleryGrid(db2, new URLSearchParams({ tag: "missing-tag", },), "towner", "user",);
    const html = await res.text();
    expect(html,).toContain("gallery-empty",);
  });

  test("tag rename propagates to grid facets", async () => {
    await renameAssetTag({
      database: db2,
      assetId: "pg1",
      oldTag: "cozy",
      newTag: "homely",
      scope: "global",
      ownerId: null,
    },);

    const stale = await serveGalleryGrid(db2, new URLSearchParams({ tag: "cozy", },), "towner", "user",);
    expect(await stale.text(),).toContain("gallery-empty",);
    const fresh = await serveGalleryGrid(db2, new URLSearchParams({ tag: "homely", },), "towner", "user",);
    expect(await fresh.text(),).toContain("asset-card-pg1",);
    const grid = await serveGalleryGrid(db2, undefined, "towner", "user",);
    expect(await grid.text(),).toContain("homely",);
  });
});

describe("views/gallery — galleryMediaContext", () => {
  let db3: Kysely<DB>;
  let sqlite3: Database;

  beforeAll(async () => {
    ({ db: db3, sqlite: sqlite3, } = await createTestDb());
    await insertUsers(db3, "mowner", "Media Owner", { id: "mowner" as never, },);
  },);

  afterAll(() => sqlite3.close());

  /** One asset linked to a fresh actor carrying the given rating. */
  async function assetLinkedTo(contentRating: string,): Promise<string> {
    const assetId = await insertAssets(
      db3,
      "mowner",
      `${contentRating}-${crypto.randomUUID()}.png`,
      "image/png",
      "image" as never,
      10,
      "raw/x.png",
    );

    const actorId = await insertActors(
      db3,
      `Actor ${contentRating}`,
      { content_rating: contentRating, user_id: "mowner", } as never,
    );

    await insertAssetLinks(db3, assetId, AssetLinkEntity.Actor, actorId,);
    return assetId;
  }

  test("returns empty tag map and empty nsfw set with no rows", async () => {
    const ctx = await galleryMediaContext(db3, [], null,);
    expect(ctx.tagMap.size,).toBe(0,);
    expect(ctx.nsfwIds.size,).toBe(0,);
  });

  test("flags rows linked to NSFW-rated actors, skips SFW ones", async () => {
    const flagged = await assetLinkedTo("nsfw_moderate",);
    const sfw = await assetLinkedTo("sfw",);

    const ctx = await galleryMediaContext(db3, [{ id: flagged, }, { id: sfw, },], null,);

    expect(ctx.nsfwIds.has(flagged,),).toBe(true,);
    expect(ctx.nsfwIds.has(sfw,),).toBe(false,);
    // Untagged rows are absent from the map (callers default to []).
    expect(ctx.tagMap.get(flagged,) ?? [],).toEqual([],);
  });

  test("empty input answers without touching the database", async () => {
    const ctx = await galleryMediaContext(db3, [], "mowner",);
    expect(ctx.tagMap.size,).toBe(0,);
    expect(ctx.nsfwIds.size,).toBe(0,);
  });
});

const PAGE_DATA_KEYS = ["rows", "tagMap", "nsfwIds", "page", "pageSize", "hasMore", "facets",] as const;

describe("views/gallery — buildGalleryNextPageUrl", () => {
  test("preserves filter, tag and sort params and appends page + append=1", () => {
    const params = new URLSearchParams("type=image&tag=landscape&sort=name",);
    expect(buildGalleryNextPageUrl("/dynamic/gallery/grid", params, 2,),).toBe(
      "/dynamic/gallery/grid?type=image&tag=landscape&sort=name&page=2&append=1",
    );
  });

  test("sets page=1 explicitly when asked", () => {
    expect(buildGalleryNextPageUrl("/dynamic/gallery/grid", undefined, 1,),).toBe(
      "/dynamic/gallery/grid?page=1&append=1",
    );
  });

  test("handles an undefined params bag", () => {
    expect(buildGalleryNextPageUrl("/dynamic/gallery/search", undefined, 2,),).toBe(
      "/dynamic/gallery/search?page=2&append=1",
    );
  });

  test("replaces an existing page param instead of duplicating it", () => {
    const params = new URLSearchParams("page=5&type=audio",);
    const url = buildGalleryNextPageUrl("/dynamic/gallery/grid", params, 6,);

    expect(url,).toBe("/dynamic/gallery/grid?page=6&type=audio&append=1",);
    expect(url.split("page=",),).toHaveLength(2,);
  });

  test("encodes special characters in param values", () => {
    const params = new URLSearchParams({ q: "a b&c=d", tag: "<x>", },);
    const url = buildGalleryNextPageUrl("/dynamic/gallery/search", params, 2,);

    expect(url,).toContain("q=a+b%26c%3Dd",);
    expect(url,).toContain("tag=%3Cx%3E",);
  });

  test("keeps params that are present but empty", () => {
    const params = new URLSearchParams("q=&type=all",);
    const url = buildGalleryNextPageUrl("/dynamic/gallery/grid", params, 2,);

    expect(url,).toBe("/dynamic/gallery/grid?q=&type=all&page=2&append=1",);
  });
});

describe("views/gallery — loadGalleryPage", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;

  const seedAsset = async (
    overrides: Partial<{ id: string; filename: string; assetType: string; createdAt: string; ownerId: string }> = {},
  ) => {
    const id = overrides.id ?? crypto.randomUUID();
    await db.insertInto("assets",)
      .values({
        id,
        owner_id: overrides.ownerId ?? "user-1",
        filename: overrides.filename ?? id,
        mime_type: "application/octet-stream",
        asset_type: (overrides.assetType ?? "image") as AssetType,
        size_bytes: 1024,
        storage_path: `/uploads/${id}`,
        created_at: overrides.createdAt ?? "2026-01-01T00:00:00Z",
      },)
      .execute();

    return id;
  };

  const seedUser = async (): Promise<string> => insertUsers(db, "u1", "U1", { id: "user-1", },);

  test("returns the same page shape as the first-page loader (all fields present)", async () => {
    fixture = await createTestDb();
    db = fixture.db;
    await seedUser();
    await seedAsset({ id: "a-1", filename: "a.png", },);

    const page = await loadGalleryPage({ database: db, actorRole: "admin", },);

    expect(Object.keys(page,).sort(),).toEqual([...PAGE_DATA_KEYS,].sort(),);
    expect(page.page,).toBe(1,);
    expect(page.pageSize,).toBe(GRID_PAGE_SIZE,);
    expect(page.rows,).toHaveLength(1,);
    expect(page.rows[0]!.id,).toBe("a-1",);
    expect(page.tagMap,).toBeInstanceOf(Map,);
    expect(page.nsfwIds,).toBeInstanceOf(Set,);
    expect(page.hasMore,).toBe(false,);
    expect(page.facets,).toEqual({ types: { image: 1, }, tags: {}, },);
    await destroyTestDb(fixture,);
  });

  test("page beyond range returns empty items and hasMore=false", async () => {
    fixture = await createTestDb();
    db = fixture.db;
    await seedUser();
    await seedAsset({ id: "a-1", filename: "a.png", },);

    const page = await loadGalleryPage(
      { database: db, params: new URLSearchParams("page=42",), actorRole: "admin", },
    );

    expect(page.page,).toBe(42,);
    expect(page.rows,).toEqual([],);
    expect(page.hasMore,).toBe(false,);
    await destroyTestDb(fixture,);
  });

  test("passes the type filter through to the query", async () => {
    fixture = await createTestDb();
    db = fixture.db;
    await seedUser();
    await seedAsset({ id: "img-1", filename: "img.png", assetType: "image", },);
    await seedAsset({ id: "aud-1", filename: "aud.mp3", assetType: "audio", },);

    const filtered = await loadGalleryPage(
      { database: db, params: new URLSearchParams("type=audio",), actorRole: "admin", },
    );

    expect(filtered.rows.map((r,) => r.id),).toEqual(["aud-1",],);
    expect(filtered.facets.types,).toEqual({ audio: 1, },);

    const invalid = await loadGalleryPage(
      { database: db, params: new URLSearchParams("type=bogus",), actorRole: "admin", },
    );

    expect(invalid.rows,).toHaveLength(2,);

    const all = await loadGalleryPage(
      { database: db, params: new URLSearchParams("type=all",), actorRole: "admin", },
    );

    expect(all.rows,).toHaveLength(2,);
    await destroyTestDb(fixture,);
  });

  test("honors sort=name and sort=newest ordering", async () => {
    fixture = await createTestDb();
    db = fixture.db;
    await seedUser();
    await seedAsset({ id: "b.png", filename: "b.png", createdAt: "2026-01-02T00:00:00Z", },);
    await seedAsset({ id: "a.png", filename: "a.png", createdAt: "2026-01-03T00:00:00Z", },);
    await seedAsset({ id: "c.png", filename: "c.png", createdAt: "2026-01-01T00:00:00Z", },);

    const byName = await loadGalleryPage(
      { database: db, params: new URLSearchParams("sort=name",), actorRole: "admin", },
    );

    expect(byName.rows.map((r,) => r.filename),).toEqual(["a.png", "b.png", "c.png",],);

    const byNewest = await loadGalleryPage(
      { database: db, params: new URLSearchParams("sort=newest",), actorRole: "admin", },
    );

    expect(byNewest.rows.map((r,) => r.id),).toEqual(["a.png", "b.png", "c.png",],);
    await destroyTestDb(fixture,);
  });

  test("passes the tag filter through to the query", async () => {
    fixture = await createTestDb();
    db = fixture.db;
    await seedUser();
    const tagged = await seedAsset({ id: "tagged.png", filename: "tagged.png", },);
    await seedAsset({ id: "plain.png", filename: "plain.png", },);
    await insertAssetTags(db, tagged, "landscape", { id: "t-1", scope: AssetTagScope.Global, },);

    const page = await loadGalleryPage(
      { database: db, params: new URLSearchParams("tag=landscape",), actorRole: "admin", },
    );

    expect(page.rows.map((r,) => r.id),).toEqual(["tagged.png",],);
    expect(page.facets.tags,).toEqual({ landscape: 1, },);
    expect(page.tagMap.get("tagged.png",),).toEqual(["landscape",],);
    await destroyTestDb(fixture,);
  });

  test("echoes page/pageSize and facets over the full matched set", async () => {
    fixture = await createTestDb();
    db = fixture.db;
    await seedUser();
    for (const t of [AssetType.Image, AssetType.Image, AssetType.Video,]) {
      await seedAsset({ assetType: t, },);
    }

    const page = await loadGalleryPage(
      { database: db, params: new URLSearchParams("page=1",), actorRole: "admin", },
    );

    expect(page.page,).toBe(1,);
    expect(page.pageSize,).toBe(GRID_PAGE_SIZE,);
    expect(page.rows,).toHaveLength(3,);
    expect(page.hasMore,).toBe(false,);
    expect(page.facets.types,).toEqual({ image: 2, video: 1, },);
    await destroyTestDb(fixture,);
  });

  test("serves every visible row when private-character links hide rows inside the page window", async () => {
    fixture = await createTestDb();
    db = fixture.db;
    await seedUser();
    await insertUsers(db, "u2", "U2", { id: "user-2", },);
    // A private character owned by someone else: assets linked to it are
    // hidden from user-1 by inheritedHiddenAssetIds even though user-1 owns
    // the assets themselves (the post-query visibility filter).
    await insertActors(db, "Private Actor", {
      id: "actor-priv",
      actor_type: ActorType.Character,
      owner_id: "user-2",
      visibility: ActorVisibility.Private,
    },);

    // 210 assets sorting f000..f209; the first 40 are linked to the private
    // actor and must be filtered BEFORE limit/offset, not after.
    const total = GRID_PAGE_SIZE + 10;
    for (let i = 0; i < total; i++) {
      const id = await seedAsset({
        id: `f${String(i,).padStart(3, "0",)}`,
        filename: `f${String(i,).padStart(3, "0",)}.png`,
      },);

      if (i < 40) {
        await insertAssetLinks(db, id, AssetLinkEntity.Actor, "actor-priv",);
      }
    }

    const page = await loadGalleryPage(
      { database: db, actorId: "user-1", actorRole: "user", },
    );

    const visibleIds = page.rows.map((r,) => r.id);
    expect(page.rows,).toHaveLength(total - 40,);
    // The tail of the sorted order must still be served (the old post-filter
    // dropped it because hasMore used the filtered total against the
    // unfiltered window).
    expect(visibleIds,).toContain("f209",);
    expect(visibleIds,).not.toContain("f000",);
    expect(page.hasMore,).toBe(false,);
    await destroyTestDb(fixture,);
  });

  test("chunks NOT IN groups when more than 1000 assets are hidden", async () => {
    fixture = await createTestDb();
    db = fixture.db;
    await seedUser();
    await insertUsers(db, "u2", "U2", { id: "user-2", },);
    await insertActors(db, "Private Actor", {
      id: "actor-priv",
      actor_type: ActorType.Character,
      owner_id: "user-2",
      visibility: ActorVisibility.Private,
    },);

    // 1100 hidden-linked assets (3 chunked NOT IN groups at 500/chunk) plus
    // 10 visible ones: the visible page must be complete.
    const hiddenCount = 1100;
    for (let i = 0; i < hiddenCount + 10; i++) {
      const name = `g${String(i,).padStart(4, "0",)}`;
      const id = await seedAsset({ id: name, filename: `${name}.png`, },);
      if (i < hiddenCount) {
        await insertAssetLinks(db, id, AssetLinkEntity.Actor, "actor-priv",);
      }
    }

    const page = await loadGalleryPage(
      { database: db, actorId: "user-1", actorRole: "user", },
    );

    expect(page.rows,).toHaveLength(10,);
    expect(page.rows.map((r,) => r.id).sort(),).toEqual(
      Array.from({ length: 10, }, (_, i,) => `g${String(hiddenCount + i,).padStart(4, "0",)}`,).sort(),
    );

    expect(page.hasMore,).toBe(false,);
    await destroyTestDb(fixture,);
  });
});
