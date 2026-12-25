// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Asset Service - opt-in perceptual hash (8x8 difference hash).
 *
 * A similarity signal only: the value NEVER participates in the SHA-256
 * dedup key or the `uq_assets_owner_content_*` partial indexes, so it can
 * never collapse two asset rows. Stored self-describing
 * (`dhash8x8:v1:<16 lowercase hex>`) so a later algorithm change stays
 * distinguishable without extra columns.
 *
 * Best-effort like thumbnails: decode failure, unsupported input or timeout
 * yields null and never fails the upload.
 *
 * Current scope: multipart/voice uploads through `handleUpload` and
 * generated-image persistence (the image-edit providers and
 * `persistGeneratedImages`) compute it when `assets.perceptualHash` is on.
 */
import sharp from "sharp";
import { getChildLogger, } from "../../../../../src/logger";

/** Versioned prefix of a stored value; bump the version if the algorithm changes. */
export const DHASH_PREFIX = "dhash8x8:v1:";

/** Edge of the compared pixel grid (8 comparisons per row, 8 rows = 64 bits). */
export const DHASH_SIZE = 8;

/** Bounded decode time; a slow or hostile image must not stall the upload. */
export const DHASH_TIMEOUT_SECONDS = 5;

/**
 * Compute the 8x8 difference hash of an image.
 * @param buffer - Source image bytes (anything sharp decodes).
 * @returns Versioned hash string (`dhash8x8:v1:<16 hex>`).
 * @throws Error when sharp cannot decode the input or the decode times out.
 */
export async function encodeDHash(buffer: Buffer,): Promise<string> {
  const width = DHASH_SIZE + 1;
  const { data, } = await sharp(buffer,)
    .timeout({ seconds: DHASH_TIMEOUT_SECONDS, },)
    .greyscale()
    // Nearest keeps the 9x8 sample independent of libvips resize kernels, so
    // a stored value stays reproducible across platforms and versions.
    .resize(width, DHASH_SIZE, { fit: "fill", kernel: "nearest", },)
    .raw()
    .toBuffer({ resolveWithObject: true, },);

  let hex = "";
  let nibble = 0;
  for (let y = 0; y < DHASH_SIZE; y++) {
    for (let x = 0; x < DHASH_SIZE; x++) {
      const left = data[y * width + x]!;
      const right = data[y * width + x + 1]!;
      nibble = (nibble << 1) | (left > right ? 1 : 0);
      if ((y * DHASH_SIZE + x) % 4 === 3) {
        hex += nibble.toString(16,);
        nibble = 0;
      }
    }
  }

  return `${DHASH_PREFIX}${hex}`;
}

/**
 * Best-effort perceptual hash: encode or log and return null.
 * @param buffer - Source image bytes.
 * @returns Versioned hash string, or null when the decode failed.
 */
export async function computePerceptualHash(buffer: Buffer,): Promise<string | null> {
  try {
    return await encodeDHash(buffer,);
  } catch (error) {
    getChildLogger("assets:phash",)?.warn(
      "perceptual hash failed",
      { error: error instanceof Error ? error.stack ?? error.message : String(error,), },
    );

    return null;
  }
}
