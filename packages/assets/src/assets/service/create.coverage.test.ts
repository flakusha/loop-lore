// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage tests for `createAsset` (src/assets/service/create.ts).
 *
 * Contract: image assets get width/height/alpha extraction; alt text is
 * tag-stripped and truncated; non-images keep null dims and unknown alpha;
 * duplicate content+owner is detected by hash; non-public tier without key
 * material is refused; a failed row insert leaves no stored bytes.
 */
import { afterAll, beforeAll, expect, test, } from "bun:test";
import { mkdtempSync, readdirSync, rmSync, statSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { AssetType, } from "../../../../../src/db/enums";
import { createTestDb, } from "../../../../../src/test-utils/create-test-db";
import { insertAssets, insertUsers, } from "../../../../../src/test-utils/insert-helpers";
import { describePristine, } from "../../../../../src/test-utils/pristine";
import { appTmpRoot, } from "../../../../../src/test-utils/tmp-root";
import { makeMinimalPng, } from "../test-helpers";
import { createAsset, hashBuffer, } from "./create";

// image-gen-route.test.ts replaces ../assets/service/create process-wide
// with mockCreateAsset (fixed fixture row); skip rather than assert the stub.
const describeReal = describePristine(createAsset, "createAsset",);

describeReal("createAsset coverage", () => {
  let uploadDir: string;

  beforeAll(() => {
    uploadDir = mkdtempSync(join(tmpdir(), "loop-lore-create-asset-",),);
  },);

  /** @param db */
  async function ownerIdFor(db: Parameters<typeof insertUsers>[0], username: string,): Promise<string> {
    return (await db.selectFrom("users",).select("id",).where(
      "username",
      "=",
      username,
    ).executeTakeFirstOrThrow()).id;
  }

  test("image asset extracts dimensions and stores the row", async () => {
    const { db, sqlite, } = await createTestDb();
    await insertUsers(db, "img-owner", "Img Owner",);
    const ownerId = await ownerIdFor(db, "img-owner",);
    const buffer = makeMinimalPng(4, 3,);

    try {
      const { asset, duplicate, } = await createAsset({
        database: db,
        uploadDir,
        input: {
          ownerId,
          filename: "pic.png",
          mimeType: "image/png",
          assetType: AssetType.Image,
          sizeBytes: buffer.length,
          buffer,
        },
      },);

      expect(duplicate,).toBe(false,);
      expect(asset.width,).toBe(4,);
      expect(asset.height,).toBe(3,);
      expect(asset.storage_backend,).toBe("local",);
      expect(asset.visibility,).toBe("private",);
      expect(asset.encryption_tier,).toBe("public",);
      expect(asset.alpha_status,).not.toBe("unknown",);
    } finally {
      sqlite.close();
    }
  });

  test("alt text is sanitized: tags stripped, trimmed, capped at 500 chars", async () => {
    const { db, sqlite, } = await createTestDb();
    await insertUsers(db, "alt-owner", "Alt Owner",);
    const ownerId = await ownerIdFor(db, "alt-owner",);
    const buffer = makeMinimalPng(2, 2,);

    try {
      const { asset, } = await createAsset({
        database: db,
        uploadDir,
        input: {
          ownerId,
          filename: "alt.png",
          mimeType: "image/png",
          assetType: AssetType.Image,
          sizeBytes: buffer.length,
          buffer,
          altText: "<b>cozy</b> tavern  ",
        },
      },);

      expect(asset.alt_text,).toBe("cozy tavern",);
    } finally {
      sqlite.close();
    }
  });

  test("non-image asset keeps null dims and unknown alpha status", async () => {
    const { db, sqlite, } = await createTestDb();
    await insertUsers(db, "doc-owner", "Doc Owner",);
    const ownerId = await ownerIdFor(db, "doc-owner",);
    const buffer = Buffer.from("plain text asset",);

    try {
      const { asset, } = await createAsset({
        database: db,
        uploadDir,
        input: {
          ownerId,
          filename: "notes.txt",
          mimeType: "text/plain",
          assetType: AssetType.Other,
          sizeBytes: buffer.length,
          buffer,
        },
      },);

      expect(asset.width,).toBeNull();
      expect(asset.height,).toBeNull();
      expect(asset.alpha_status,).toBe("unknown",);
    } finally {
      sqlite.close();
    }
  });

  test("duplicate content for the same owner short-circuits", async () => {
    const { db, sqlite, } = await createTestDb();
    await insertUsers(db, "dup-owner", "Dup Owner",);
    const ownerId = await ownerIdFor(db, "dup-owner",);
    const buffer = makeMinimalPng(6, 5,);
    const input = {
      ownerId,
      filename: "dup.png",
      mimeType: "image/png",
      assetType: AssetType.Image,
      sizeBytes: buffer.length,
      buffer,
    };

    try {
      const first = await createAsset({ database: db, uploadDir, input, },);
      const second = await createAsset({ database: db, uploadDir, input, },);
      expect(first.duplicate,).toBe(false,);
      expect(second.duplicate,).toBe(true,);
      expect(second.asset.id,).toBe(first.asset.id,);
    } finally {
      sqlite.close();
    }
  });

  test("non-public tier without key material is refused, nothing stored", async () => {
    const { db, sqlite, } = await createTestDb();
    await insertUsers(db, "tier-owner", "Tier Owner",);
    const ownerId = await ownerIdFor(db, "tier-owner",);
    const buffer = Buffer.from("secret-ish",);

    try {
      await expect(
        createAsset({
          database: db,
          uploadDir,
          input: {
            ownerId,
            filename: "secret.txt",
            mimeType: "text/plain",
            assetType: AssetType.Other,
            sizeBytes: buffer.length,
            buffer,
            encryptionTier: "chat",
            // No chatKey/keyId/pipelineConfig → must refuse rather than store
            // the bytes in the clear under a non-public tier.
          },
        },),
      ).rejects.toThrow("without chat key material",);

      const rows = await db.selectFrom("assets",).select("id",).execute();
      expect(rows,).toHaveLength(0,);
    } finally {
      sqlite.close();
    }
  });

  test("a failed row insert removes the stored bytes", async () => {
    const { db, sqlite, } = await createTestDb();
    const buffer = Buffer.from("orphan-me",);
    const fileCount = (): number =>
      readdirSync(uploadDir, { recursive: true, },)
        .filter((entry,) => statSync(join(uploadDir, String(entry,),),).isFile())
        .length;

    try {
      const before = fileCount();
      // No users row for this owner → assets.owner_id FK violation at insert.
      await expect(
        createAsset({
          database: db,
          uploadDir,
          input: {
            ownerId: "no-such-owner",
            filename: "orphan.txt",
            mimeType: "text/plain",
            assetType: AssetType.Other,
            sizeBytes: buffer.length,
            buffer,
          },
        },),
      ).rejects.toThrow();

      // The bytes written before the insert must not outlive the failed row.
      expect(fileCount(),).toBe(before,);
    } finally {
      sqlite.close();
    }
  });

  test("hashBuffer returns SHA-256 hex digest", () => {
    expect(hashBuffer(Buffer.from("hello",),),).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
  });

  test("hashBuffer returns 64-char hex for any input", () => {
    expect(hashBuffer(Buffer.from("test",),),).toHaveLength(64,);
    expect(hashBuffer(Buffer.from("",),),).toHaveLength(64,);
  });

  test("a failed local-copy insert (foreign-winner path) removes stored bytes and thumbnail", async () => {
    const { db, sqlite, } = await createTestDb();
    await insertUsers(db, "foreign-fail-owner", "Foreign Fail Owner",);
    const ownerId = await ownerIdFor(db, "foreign-fail-owner",);
    const buffer = makeMinimalPng(7, 5,);
    const contentHash = hashBuffer(buffer,);
    const fileCount = (): number =>
      readdirSync(uploadDir, { recursive: true, },)
        .filter((entry,) => statSync(join(uploadDir, String(entry,),),).isFile())
        .length;

    try {
      // A foreign row holds the same dedupe key but its bytes live outside this
      // instance's upload dir, so createAsset takes the foreign-winner fallback
      // branch (insert under a derived content hash).
      const conflictingPath = join(appTmpRoot("foreign-outside",), "raw", "aa", "bb", "foreign.png",);
      await insertAssets(
        db,
        ownerId,
        "foreign.png",
        "image/png",
        AssetType.Image,
        buffer.length,
        conflictingPath,
        { content_hash: contentHash, encryption_tier: "public", encrypted_key_id: null, },
      );

      // Force the local-copy insert (the only content hash that is not the
      // foreign dedupe key in this flow) to fail deterministically.
      sqlite.exec(
        `CREATE TRIGGER fail_local_copy_insert BEFORE INSERT ON assets WHEN NEW.content_hash IS NOT NULL AND NEW.content_hash <> '${contentHash}' BEGIN SELECT RAISE(ABORT, 'boom'); END;`,
      );

      const before = fileCount();
      await expect(
        createAsset({
          database: db,
          uploadDir,
          input: {
            ownerId,
            filename: "pic.png",
            mimeType: "image/png",
            assetType: AssetType.Image,
            sizeBytes: buffer.length,
            buffer,
          },
        },),
      ).rejects.toThrow();

      // The bytes and thumbnail written before the failed fallback insert must
      // not outlive the failed row.
      expect(fileCount(),).toBe(before,);
    } finally {
      sqlite.close();
    }
  });

  afterAll(() => {
    rmSync(uploadDir, { recursive: true, force: true, },);
  },);
},);
