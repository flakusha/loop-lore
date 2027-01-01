// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Persist one provider-generated image as an asset and return its edit result. */
import type { Kysely, } from "kysely";
import type { DB, } from "../../../../src/db/schema";
import {
  type AssetLinkInput,
  persistGeneratedImages,
} from "../assets/service";
import type { ImageEditResult, } from "./types";

/**
 * Persist one generated image buffer with dedupe disabled (each run stays a
 * distinct item) and map the stored asset to the provider result shape.
 * @param opts
 * @throws Propagates persistGeneratedImages failures.
 */
export async function registerGeneratedImageAsset(opts: {
  database: Kysely<DB>;
  uploadDir: string;
  buffer: Buffer;
  ownerId: string;
  mimeType: string;
  filename: string;
  altText: string;
  links: AssetLinkInput[];
  perceptualHash?: boolean;
},): Promise<ImageEditResult> {
  const [persisted,] = await persistGeneratedImages({
    database: opts.database,
    uploadDir: opts.uploadDir,
    images: [opts.buffer,],
    mimeType: opts.mimeType,
    ownerId: opts.ownerId,
    makeFilename: () => opts.filename,
    altText: opts.altText,
    links: opts.links,
    perceptualHash: opts.perceptualHash,
  },);

  const { asset, } = persisted!;
  return {
    id: asset.id,
    filename: asset.filename,
    url: `/api/v1/assets/${asset.id}/raw`,
    mimeType: asset.mime_type,
  };
}
