// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for assets/service/phash-backfill.ts.
 *
 * Contract: only NULL-phash, unencrypted image rows are filled; every other
 * row is counted and left NULL; one bad file never aborts the run; a second
 * run is a no-op. Each test owns its in-memory DB and temp upload dir.
 */
import { expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { dirname, join, } from "node:path";
import sharp from "sharp";
import { AssetType, } from "../../../../../src/db/enums";
import { createTestDb, } from "../../../../../src/test-utils/create-test-db";
import { insertAssets, insertUsers, } from "../../../../../src/test-utils/insert-helpers";
import { encodeDHash, } from "./phash";
import { backfillPerceptualHashes, DEFAULT_PHASH_BACKFILL_BATCH_SIZE, } from "./phash-backfill";

/** Decodable PNG; the expected dHash is computed, not hand-pinned. */
const IMAGE_PNG = await sharp({
  create: { width: 32, height: 32, channels: 3, background: { r: 30, g: 120, b: 200, }, },
},).png().toBuffer();

/** One isolated in-memory DB + temp upload root per test. */
async function makeFixture() {
  const { db, sqlite, } = await createTestDb();
  const uploadDir = mkdtempSync(join(tmpdir(), "loop-lore-phash-backfill-",),);
  return {
    db,
    uploadDir,
    dispose: () => {
      sqlite.close();
      rmSync(uploadDir, { recursive: true, force: true, },);
    },
  };
}

/** Write bytes at a storage path relative to the upload root. */
function store(uploadDir: string, storagePath: string, bytes: Buffer,): void {
  const full = join(uploadDir, storagePath,);
  mkdirSync(dirname(full,), { recursive: true, },);
  writeFileSync(full, bytes,);
}

test("fills only eligible rows and never aborts on a bad file", async () => {
  const { db, uploadDir, dispose, } = await makeFixture();
  try {
    const ownerId = await insertUsers(db, "phash-backfill-mix", "Phash Backfill Mix",);

    store(uploadDir, "eligible.png", IMAGE_PNG,);
    const eligibleId = await insertAssets(
      db,
      ownerId,
      "eligible.png",
      "image/png",
      AssetType.Image,
      IMAGE_PNG.length,
      "eligible.png",
      { id: "eligible", },
    );

    // No file on disk: a non-image must be skipped by mime, never read.
    const nonImageId = await insertAssets(
      db,
      ownerId,
      "note.txt",
      "text/plain",
      AssetType.Other,
      0,
      "note.txt",
      { id: "non-image", },
    );

    // No file on disk either: encryption is checked before the read.
    const encryptedId = await insertAssets(
      db,
      ownerId,
      "encrypted.png",
      "image/png",
      AssetType.Image,
      IMAGE_PNG.length,
      "encrypted.png",
      { id: "encrypted", encryption_tier: "standard", encrypted_key_id: "chat-key-1", },
    );

    const missingId = await insertAssets(
      db,
      ownerId,
      "missing.png",
      "image/png",
      AssetType.Image,
      IMAGE_PNG.length,
      "missing.png",
      { id: "missing", },
    );

    store(uploadDir, "corrupt.png", Buffer.from("not an image",),);
    const corruptId = await insertAssets(
      db,
      ownerId,
      "corrupt.png",
      "image/png",
      AssetType.Image,
      IMAGE_PNG.length,
      "corrupt.png",
      { id: "corrupt", },
    );

    const alreadyHashed = "dhash8x8:v1:0000000000000000";
    const alreadyId = await insertAssets(
      db,
      ownerId,
      "already.png",
      "image/png",
      AssetType.Image,
      IMAGE_PNG.length,
      "already.png",
      { id: "already", phash: alreadyHashed, },
    );

    // Batch 2 forces several keyset pages over the mixed NULL set.
    const summary = await backfillPerceptualHashes({ database: db, uploadDir, batchSize: 2, },);

    expect(summary,).toEqual({
      scanned: 5,
      filled: 1,
      skipped: { nonImage: 1, encrypted: 1, missingFile: 1, undecodable: 1, },
    },);

    const rows = await db.selectFrom("assets",).select(["id", "phash",],).execute();
    const byId = new Map(rows.map((row,) => [row.id, row.phash,]),);
    expect(byId.get(eligibleId,),).toBe(await encodeDHash(IMAGE_PNG,),);
    for (const id of [nonImageId, encryptedId, missingId, corruptId,]) {
      expect(byId.get(id,),).toBeNull();
    }

    expect(byId.get(alreadyId,),).toBe(alreadyHashed,);
  } finally {
    dispose();
  }
});

test("a second run fills nothing", async () => {
  const { db, uploadDir, dispose, } = await makeFixture();
  try {
    const ownerId = await insertUsers(db, "phash-backfill-idem", "Phash Backfill Idem",);
    store(uploadDir, "once.png", IMAGE_PNG,);
    const assetId = await insertAssets(
      db,
      ownerId,
      "once.png",
      "image/png",
      AssetType.Image,
      IMAGE_PNG.length,
      "once.png",
      { id: "once", },
    );

    const first = await backfillPerceptualHashes({
      database: db,
      uploadDir,
      batchSize: DEFAULT_PHASH_BACKFILL_BATCH_SIZE,
    },);

    expect(first.filled,).toBe(1,);

    const second = await backfillPerceptualHashes({ database: db, uploadDir, },);
    expect(second,).toEqual({
      scanned: 0,
      filled: 0,
      skipped: { nonImage: 0, encrypted: 0, missingFile: 0, undecodable: 0, },
    },);

    const row = await db.selectFrom("assets",).select("phash",).where("id", "=", assetId,)
      .executeTakeFirstOrThrow();

    expect(row.phash,).toBe(await encodeDHash(IMAGE_PNG,),);
  } finally {
    dispose();
  }
});
