// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/characters/charx.ts
//
// CHARX (Character eXchange) format support.
// ZIP archive containing card.json + assets/ directory.
// lean-ctx: Bun 1.4 has CompressionStream/DecompressionStream (gzip/deflate only) — not
//          a full ZIP container. jszip handles ZIP archive creation + multi-file extraction.
//          Upgrade when Bun exposes a proper zip/unzip archive API.
import JSZip from "jszip";
import { jsonParseOr, safeJsonStringify, } from "../utils";
import type { CharacterAsset, } from "./spec";

interface CharxResult {
  card: Record<string, unknown>;
  assets: CharacterAsset[];
}

/** Per-entry uncompressed-size cap. A crafted CHARX must not expand one asset beyond this. */
export const CHARX_MAX_ENTRY_BYTES = 32 * 1024 * 1024;
/** Cumulative uncompressed-size cap across every entry of one import. */
export const CHARX_MAX_TOTAL_BYTES = 128 * 1024 * 1024;

/** The JSZip entry surface the pre-decompression size check needs. */
interface ZipEntrySizes {
  name: string;
  _data?: { uncompressedSize?: number };
}

/**
 * Refuse entries whose declared uncompressed size busts the per-entry or
 * cumulative cap BEFORE any decompression happens — a max-ratio deflate
 * archive can otherwise expand a few MiB of upload into gigabytes of heap
 * (zip bomb).
 * @param file - JSZip entry (reads its declared uncompressedSize)
 * @param usedSoFar - uncompressed bytes already accepted from this archive
 * @returns the running total including this entry
 * @throws {Error} when the entry or the archive exceeds the caps, or the
 *   declared size is unavailable
 */
function assertEntryWithinCaps(file: ZipEntrySizes, usedSoFar: number,): number {
  const declared = file._data?.uncompressedSize;
  if (typeof declared !== "number") {
    throw new Error(`CHARX archive entry ${file.name} has no declared uncompressed size`,);
  }

  if (declared > CHARX_MAX_ENTRY_BYTES) {
    throw new Error(
      `CHARX archive entry ${file.name} exceeds the ${CHARX_MAX_ENTRY_BYTES}-byte per-entry limit`,
    );
  }

  if (usedSoFar + declared > CHARX_MAX_TOTAL_BYTES) {
    throw new Error(
      `CHARX archive exceeds the ${CHARX_MAX_TOTAL_BYTES}-byte total uncompressed-size limit`,
    );
  }

  return usedSoFar + declared;
}

/**
 * Extract character card and assets from CHARX buffer.
 * @param buffer
 * @returns Promise<unknown>
 * @throws {Error} on a missing/invalid card.json or an archive whose entries
 *   exceed the decompressed-size caps
 */
export async function extractCharx(buffer: Buffer,): Promise<CharxResult> {
  const zip = await JSZip.loadAsync(buffer,);

  // Find card.json
  const cardFile = zip.file("card.json",);
  if (!cardFile) {
    throw new Error("CHARX archive missing card.json",);
  }

  let totalBytes = assertEntryWithinCaps(cardFile, 0,);
  const cardText = await cardFile.async("text",);
  const card = jsonParseOr(cardText, null,);
  if (!card || typeof card !== "object" || Array.isArray(card,)) {
    throw new Error("Invalid card.json in CHARX archive",);
  }

  // Extract assets
  const assets: CharacterAsset[] = [];
  const assetFolder = zip.folder("assets",);

  if (assetFolder) {
    const assetFiles: { name: string; async(type: "nodebuffer",): Promise<Buffer> }[] = [];
    assetFolder.forEach((_path, file,) => {
      if (!file.dir) {
        assetFiles.push(file,);
      }
    },);

    for (const file of assetFiles) {
      const path = file.name;
      const parts = path.split("/",);
      if (parts.length < 3) { continue; }
      // Untrusted entry name: never build a uri from traversal/absolute/empty
      // segments.
      if (parts.some((part,) => part === "" || part === "." || part === "..")) { continue; }

      totalBytes = assertEntryWithinCaps(file, totalBytes,);

      const type = parts[1] ?? "unknown";
      const filename = parts[parts.length - 1] ?? "";
      const ext = filename.split(".",).pop() ?? "";
      const name = filename.replace(`.${ext}`, "",);

      const data = await file.async("nodebuffer",);

      assets.push({
        type,
        name,
        uri: `embeded://${path}`,
        ext,
        data,
      },);
    }
  }

  return { card, assets, };
}

/**
 * Create CHARX buffer from character card and assets.
 * @param card
 * @param assets
 * @returns void
 * @throws {Error}
 */
export async function createCharx(
  card: Record<string, unknown>,
  assets: { path: string; data: Buffer }[],
): Promise<Buffer> {
  const zip = new JSZip();

  // Add card.json
  const cardJson = safeJsonStringify(card, 2,);
  if (!cardJson.ok) { throw cardJson.error; }
  zip.file("card.json", cardJson.value,);

  // Add assets
  for (const asset of assets) {
    zip.file(`assets/${asset.path}`, asset.data,);
  }

  return zip.generateAsync({ type: "nodebuffer", },);
}
