// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the shared gallery view-model projection. The card renderer and
 * the JSON branch both consume this shape, so the preview cell must exist for
 * every asset type and must be derived only from the persisted type.
 */
import { describe, expect, test, } from "bun:test";
import type { AssetType, } from "../../../db/enums";
import { buildGalleryAssetItems, type GalleryAssetRow, previewForAssetType, } from "./gallery-grid";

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
