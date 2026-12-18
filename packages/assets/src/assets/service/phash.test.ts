// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Tests for the opt-in perceptual hash (dHash) on asset uploads.
 *
 * Contract: the hash is deterministic for a fixed fixture, stored only when
 * the caller opts in for an unencrypted image, and every failure path leaves
 * the upload intact with a NULL value. It is never a dedup key.
 */
import sharp from "sharp";
import { AssetType, } from "../../../../../src/db/enums";
import { afterAll, expect, test, } from "bun:test";
import { computePerceptualHash, DHASH_PREFIX, DHASH_SIZE, DHASH_TIMEOUT_SECONDS, encodeDHash, } from "./phash";
import { computePerceptualHash, DHASH_PREFIX, encodeDHash, } from "./phash";
import { createAsset, } from "./create";
import { createTestDb, } from "../../../../../src/test-utils/create-test-db";
import { describePristine, } from "../../../../../src/test-utils/pristine";
import { insertUsers, } from "../../../../../src/test-utils/insert-helpers";
import { join, } from "node:path";
import { makeMinimalPng, } from "../test-helpers";
import { mkdtempSync, rmSync, } from "node:fs";
import { tmpdir, } from "node:os";

// 32x32 grayscale ramp (x*7 + y*13 mod 256) as PNG. Embedded, not generated,
// so the expected dHash below is a fixed fixture rather than a second sharp run.
const FIXTURE_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAACAAAAAgCAIAAAD8GO2jAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAEAElEQVRIia3WBzeVcQCA8b/M7GReW3Erm0sk45IVrpVRJFH2HiGzKCMzI3tTyqaBishKZe8te+89+gT3nPe8536H53fOAwAAxMTElJSUdHR0LCwsly5dunbtmrCwsISEhKysrJKSkoaGxp07d4yMjMzMzKytrZ2cnDw8PPz8/F68eBEeHh4bG5ucnJyVlfXu3buSkpJPnz59+/bt58+fbW1tXV1dg4ODgIKCgpaWlpmZmYuL6+rVq0JCQtevX5eRkVFUVFRXV9fV1b13797Dhw+trKwcHR2fPHni6+sbFBT06tWr169fJyUlZWZmvn37tri4+OPHj1+/fm1oaPj161dnZ+fAwMD4+Pjs7CxAIBCcnJxXrlwRFBQUFxeXlpa+deuWmpqajo7O3bt3TU1NLS0tHRwc3N3dfXx8AgMDw8LCYmJiEhMTMzIy8vPzi4qKKisra2pq6uvrW1tbOzo6+vv7x8bGZmZmlpeXt7a2ABKJFBAQEBMTu3nzpoKCwu3bt7W1tQ0NDR88eGBhYWFvb+/m5ubt7f38+fPQ0NDo6Og3b96kp6fn5eUVFhZWVFRUV1f/+PGjpaWlvb29r69vdHR0enp6aWlpc3Pz4OAAAABQKJSUlJS8vLyqqqqWlpaBgYGJicnjx4/t7OxcXV2fPn367NmzkJCQqKiohISEtLS03NzcDx8+lJeXV1VV1dXVNTc3//37t7e3d2Rk5N+/f4uLixsbG/v7+2dnZ0RERBQUFACNRquoqGhqaurr69+/f//Ro0e2trYuLi5eXl4BAQHBwcGRkZHx8fGpqak5OTnv378vKyv78uVLbW1tU1PTnz9/enp6hoeHp6amFhYW1tfX9/b2Tk9PCQkJycnJL168iEAgAAaD0dPTMzY2Njc3t7GxcXZ29vT09Pf3f/nyZURERFxcXEpKSnZ2dkFBQWlp6efPn79//97Y2Pj79+/u7u6hoaHJycn5+fm1tbXd3d2TkxMCAgIyMjIaGhomJiYODg4kEglg9zcxMTE3N7e6urqzs3N8fIyPj09KSnrhwgVGRkZ2dnYeHh5+fn4UCgVg97eysrK9vX10dHTu3Lnz589TU1MzMDCwsbFxc3Pz8fGJioreuHEDjUYD2P0dHh7i4eGRkJBQUVHR09OzsrJevnyZl5dXREREUlJSTk5OWVkZg8EA2P0RQ/MPYPdHC80/gN0fJzT/AHZ/AtD8A9j9SUHzD2D3pwLNP4Ddnx40/wB2f2bQ/APY/TlC8w9g9+cDzT+A3V8oNP8Adn8J0PwD2P3lQPMPYPdXCs0/wNX/TGDxD3D1PytY/ANc/c8hFv8AV/9DjMU/wNX/0GLxD3D1P5xY/ANc/Q82/wBX/4PN/3/nng9bymymTgAAAABJRU5ErkJggg==";
const FIXTURE_DHASH = "dhash8x8:v1:0002082080000208";

const fixturePng = (): Buffer => Buffer.from(FIXTURE_PNG_BASE64, "base64",);

/** Real chat-key material: a non-public tier is only legal with it. */
async function chatKeyMaterial() {
  const rawKey = crypto.getRandomValues(new Uint8Array(32,),);
  const key = await crypto.subtle.importKey("raw", rawKey, { name: "AES-GCM", }, false, ["encrypt", "decrypt",],);
  return {
    chatKey: { key, keyId: "test-chat-key", rawKey, },
    keyId: "test-chat-key",
    pipelineConfig: { threshold: 128, algorithm: "gzip" as const, },
  };
}

test("dHash is deterministic for a known fixture", async () => {
  expect(await encodeDHash(fixturePng(),),).toBe(FIXTURE_DHASH,);
  expect(await encodeDHash(fixturePng(),),).toBe(FIXTURE_DHASH,);
});

test("computePerceptualHash keeps the versioned format and swallows decode errors", async () => {
  const hashed = await computePerceptualHash(fixturePng(),);
  expect(hashed,).toBe(FIXTURE_DHASH,);
  expect(hashed?.startsWith(DHASH_PREFIX,),).toBe(true,);
  expect(hashed?.slice(DHASH_PREFIX.length,),).toMatch(/^[0-9a-f]{16}$/,);
  expect(await computePerceptualHash(Buffer.from("not an image",),),).toBeNull();
});

test("the stored format is self-describing", async () => {
  const hash = await encodeDHash(fixturePng(),);
  expect(hash.startsWith(DHASH_PREFIX,),).toBe(true,);
  // One hex char per nibble: DHASH_SIZE comparisons per row over DHASH_SIZE rows.
  expect(hash.slice(DHASH_PREFIX.length,),).toMatch(/^[0-9a-f]+$/,);
  expect(hash.length - DHASH_PREFIX.length,).toBe((DHASH_SIZE * DHASH_SIZE) / 4,);
  // Bounded decode: a slow or hostile image must not stall the upload.
  expect(DHASH_TIMEOUT_SECONDS,).toBe(5,);
});

test("computePerceptualHash is best-effort", async () => {
  await expect(computePerceptualHash(fixturePng(),),).resolves.toBe(FIXTURE_DHASH,);
  // Undecodable bytes are logged and yield null; the caller keeps its upload.
  await expect(computePerceptualHash(Buffer.from("not an image",),),).resolves.toBeNull();
});

// image-gen-route.test.ts can replace ../assets/service/create process-wide
// with a stub; skip rather than assert the stub.
const describeReal = describePristine(createAsset, "createAsset",);

describeReal("createAsset perceptual hash", () => {
  const uploadDir = mkdtempSync(join(tmpdir(), "loop-lore-phash-",),);

  afterAll(() => {
    rmSync(uploadDir, { recursive: true, force: true, },);
  },);

  const ownerIdFor = async (db: Parameters<typeof insertUsers>[0], username: string,): Promise<string> =>
    (await db.selectFrom("users",).select("id",).where("username", "=", username,).executeTakeFirstOrThrow()).id;

  test("flag off stores NULL", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "phash-off", "Phash Off",);
      const buffer = fixturePng();
      const { asset, } = await createAsset({
        database: db,
        uploadDir,
        input: {
          ownerId: await ownerIdFor(db, "phash-off",),
          filename: "fixture.png",
          mimeType: "image/png",
          assetType: AssetType.Image,
          sizeBytes: buffer.length,
          buffer,
        },
      },);

      expect(asset.phash,).toBeNull();
      const row = await db.selectFrom("assets",).select("phash",).executeTakeFirstOrThrow();
      expect(row.phash,).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  test("flag on stores the versioned hash for an image", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "phash-on", "Phash On",);
      const buffer = fixturePng();
      const { asset, } = await createAsset({
        database: db,
        uploadDir,
        perceptualHash: true,
        input: {
          ownerId: await ownerIdFor(db, "phash-on",),
          filename: "fixture.png",
          mimeType: "image/png",
          assetType: AssetType.Image,
          sizeBytes: buffer.length,
          buffer,
        },
      },);

      expect(asset.phash,).toBe(FIXTURE_DHASH,);
      const row = await db.selectFrom("assets",).select("phash",).executeTakeFirstOrThrow();
      expect(row.phash,).toBe(FIXTURE_DHASH,);
    } finally {
      sqlite.close();
    }
  });

  test("non-image stores NULL even with the flag on", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "phash-text", "Phash Text",);
      const buffer = Buffer.from("not an image",);
      const { asset, } = await createAsset({
        database: db,
        uploadDir,
        perceptualHash: true,
        input: {
          ownerId: await ownerIdFor(db, "phash-text",),
          filename: "note.txt",
          mimeType: "text/plain",
          assetType: AssetType.Other,
          sizeBytes: buffer.length,
          buffer,
        },
      },);

      expect(asset.phash,).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  test("an undecodable image does not fail the upload", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "phash-bad", "Phash Bad",);
      // Header-only PNG: metadata parses, but sharp cannot decode pixels.
      const buffer = makeMinimalPng(5, 4,);
      const { asset, } = await createAsset({
        database: db,
        uploadDir,
        perceptualHash: true,
        input: {
          ownerId: await ownerIdFor(db, "phash-bad",),
          filename: "broken.png",
          mimeType: "image/png",
          assetType: AssetType.Image,
          sizeBytes: buffer.length,
          buffer,
        },
      },);

      expect(asset.phash,).toBeNull();
      const row = await db.selectFrom("assets",).select("phash",).executeTakeFirstOrThrow();
      expect(row.phash,).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  test("encrypted asset is skipped even with the flag on", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "phash-enc", "Phash Enc",);
      const buffer = fixturePng();
      const { asset, } = await createAsset({
        database: db,
        uploadDir,
        perceptualHash: true,
        input: {
          ownerId: await ownerIdFor(db, "phash-enc",),
          filename: "secret.png",
          mimeType: "image/png",
          assetType: AssetType.Image,
          sizeBytes: buffer.length,
          buffer,
          encryptionTier: "standard",
          ...(await chatKeyMaterial()),
        },
      },);

      expect(asset.encryption_tier,).toBe("standard",);
      // No plaintext derivative of a secret image: neither thumbnail nor hash.
      expect(asset.phash,).toBeNull();
      expect(asset.thumbnail_path,).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  test("equal perceptual hashes never collapse rows", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await insertUsers(db, "phash-similar", "Phash Similar",);
      const ownerId = await ownerIdFor(db, "phash-similar",);
      // Same pixels (same dHash), different bytes (different SHA-256 key).
      const original = fixturePng();
      const reencoded = await sharp(original,).png({ compressionLevel: 0, },).toBuffer();
      expect(reencoded.equals(original,),).toBe(false,);

      const first = await createAsset({
        database: db,
        uploadDir,
        perceptualHash: true,
        input: {
          ownerId,
          filename: "a.png",
          mimeType: "image/png",
          assetType: AssetType.Image,
          sizeBytes: original.length,
          buffer: original,
        },
      },);
      const second = await createAsset({
        database: db,
        uploadDir,
        perceptualHash: true,
        input: {
          ownerId,
          filename: "b.png",
          mimeType: "image/png",
          assetType: AssetType.Image,
          sizeBytes: reencoded.length,
          buffer: reencoded,
        },
      },);

      expect(first.asset.id,).not.toBe(second.asset.id,);
      expect(first.asset.phash,).toBe(FIXTURE_DHASH,);
      expect(second.asset.phash,).toBe(FIXTURE_DHASH,);
      // The identical perceptual hash is a signal, never a conflict target.
      const rows = await db.selectFrom("assets",).select(["id", "phash",],).execute();
      expect(rows.length,).toBe(2,);
    } finally {
      sqlite.close();
    }
  });
},);
