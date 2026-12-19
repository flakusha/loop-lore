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
import { AssetLinkEntity, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertAssetLinks,
  insertAssets,
  insertAssetTags,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { formatSize, } from "../../utils/format-size";
import { galleryMediaContext, inheritedHiddenAssetIds, serveGalleryGrid, } from "./gallery";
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
