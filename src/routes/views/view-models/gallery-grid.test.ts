// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the shared gallery view-model projection. The card renderer and
 * the JSON branch both consume this shape, so the preview cell must exist for
 * every asset type and must be derived only from the persisted type.
 */
import { describe, expect, test, } from "bun:test";
import type { AssetType, } from "../../../db/enums";
import {
  buildGalleryAssetItems,
  buildGalleryGridViewModel,
  buildGallerySearchViewModel,
  type GalleryAssetRow,
  type GalleryBuilderArgs,
  type GalleryFacets,
  previewForAssetType,
} from "./gallery-grid";

const ALL_TYPES: AssetType[] = ["image", "audio", "video", "model", "memory", "other",];

/**
 * @param assetType - type to put on the projected row
 * @returns one gallery asset row
 */
function row(assetType: AssetType,): GalleryAssetRow {
  return {
    id: "asset-1",
    filename: "song.mp3",
    asset_type: assetType,
    size_bytes: 1024,
    created_at: "2026-01-01 00:00:00",
  };
}

/**
 * @param rows - rows to project
 * @returns the gallery items
 */
function project(rows: readonly GalleryAssetRow[],) {
  return buildGalleryAssetItems({ rows, tagMap: new Map(), nsfwIds: new Set(), },);
}

describe("gallery-grid preview cells", () => {
  test("every asset type gets a fixed icon and type label", () => {
    const items = project(ALL_TYPES.map((t,) => row(t,)),);

    expect(items.map((i,) => i.previewIcon),).toEqual(
      ALL_TYPES.map((t,) => previewForAssetType(t,).icon),
    );

    expect(items.find((i,) => i.assetType === "audio")?.previewLabel,).toBe("Audio",);
    expect(items.find((i,) => i.assetType === "video")?.previewLabel,).toBe("Video",);
    expect(items.find((i,) => i.assetType === "other")?.previewLabel,).toBe("Other",);
    expect(items.every((i,) => i.previewIcon.length > 0 && i.previewLabel.length > 0),).toBe(true,);
  });

  test("only image assets carry a thumbnail URL", () => {
    const items = project(ALL_TYPES.map((t,) => row(t,)),);

    for (const item of items) {
      expect(item.thumbUrl,).toBe(item.assetType === "image" ? "/api/v1/assets/asset-1/thumb" : null,);
    }
  });

  test("a hostile filename and id cannot influence the preview cell", () => {
    const hostileFilename = `evil.png"><script>alert(1)</script>`;
    const hostileId = `x" onerror="alert(1)`;
    const [item,] = project([{ ...row("audio",), filename: hostileFilename, id: hostileId, },],);

    expect(item?.previewIcon,).toBe("🎵",);
    expect(item?.previewLabel,).toBe("Audio",);
    expect(item?.filename,).toBe(hostileFilename,);
    expect(item?.thumbUrl,).toBeNull();
  });
});

/** Builder args with two rows (one tagged and NSFW) for pass-through assertions. */
function builderArgs(overrides: Partial<GalleryBuilderArgs> = {},): GalleryBuilderArgs {
  return {
    rows: [
      { ...row("image",), id: "asset-1", },
      { ...row("audio",), id: "asset-2", filename: "track.mp3", },
    ],
    tagMap: new Map([["asset-1", ["global", "mine",],],],),
    nsfwIds: new Set(["asset-1",],),
    page: 1,
    pageSize: 24,
    hasMore: false,
    facets: { types: { image: 1, audio: 1, }, tags: { mine: 1, }, },
    ...overrides,
  };
}

describe("gallery-grid view-model builders", () => {
  test("grid builder projects page rows and echoes pagination and facets", () => {
    const facets: GalleryFacets = { types: { image: 3, audio: 2, }, tags: { archive: 4, }, };
    const vm = buildGalleryGridViewModel(builderArgs({ page: 2, pageSize: 24, hasMore: true, facets, },),);

    expect(vm.page,).toBe(2,);
    expect(vm.pageSize,).toBe(24,);
    expect(vm.hasMore,).toBe(true,);
    expect(vm.facets,).toEqual(facets,);
    expect(vm.assets.map((item,) => item.id),).toEqual(["asset-1", "asset-2",],);
    expect(vm.assets[0]?.tags,).toEqual(["global", "mine",],);
    expect(vm.assets[0]?.nsfw,).toBe(true,);
    expect(vm.assets[1]?.tags,).toEqual([],);
    expect(vm.assets[1]?.nsfw,).toBe(false,);
  });

  test("grid builder returns an empty page with echoed page metadata", () => {
    const vm = buildGalleryGridViewModel(builderArgs({
      rows: [],
      tagMap: new Map(),
      nsfwIds: new Set(),
      page: 3,
      pageSize: 24,
      hasMore: false,
      facets: { types: {}, tags: {}, },
    },),);

    expect(vm,).toEqual({
      assets: [],
      page: 3,
      pageSize: 24,
      hasMore: false,
      facets: { types: {}, tags: {}, },
    },);
  });

  test("search builder projects rows and carries search pagination and facets", () => {
    const facets: GalleryFacets = { types: { image: 1, }, tags: { search: 1, }, };
    const vm = buildGallerySearchViewModel(builderArgs({ page: 4, pageSize: 12, hasMore: true, facets, },),);

    expect(vm.page,).toBe(4,);
    expect(vm.pageSize,).toBe(12,);
    expect(vm.hasMore,).toBe(true,);
    expect(vm.facets,).toEqual(facets,);
    expect(vm.assets.map((item,) => item.id),).toEqual(["asset-1", "asset-2",],);
    expect(vm.assets[0]?.tags,).toEqual(["global", "mine",],);
    expect(vm.assets[0]?.nsfw,).toBe(true,);
  });

  test("search builder returns an empty result set with empty facets", () => {
    const vm = buildGallerySearchViewModel(builderArgs({
      rows: [],
      tagMap: new Map(),
      nsfwIds: new Set(),
      page: 1,
      pageSize: 24,
      hasMore: false,
      facets: { types: {}, tags: {}, },
    },),);

    expect(vm,).toEqual({
      assets: [],
      page: 1,
      pageSize: 24,
      hasMore: false,
      facets: { types: {}, tags: {}, },
    },);
  });
});
