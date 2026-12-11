// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for assets/service/links.ts — entity linking with the
 * duplicate-relink no-op and FK-propagation behavior.
 */

import { describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { AssetLinkEntity, } from "../../../../../src/db/enums";
import type { DB, } from "../../../../../src/db/schema";
import { createTestDb, } from "../../../../../src/test-utils/create-test-db";
import { insertAssetLinks, insertAssets, insertUsers, } from "../../../../../src/test-utils/insert-helpers";
import { describePristine, } from "../../../../../src/test-utils/pristine";
import { deleteAssetLink, getAssetLinks, linkAsset, LinkTargetNotFoundError, unlinkAsset, } from "./links";

// image-gen-route.test.ts replaces ../assets/service/links process-wide
// with mockLinkAsset (no-op); skip rather than assert the stub.
const describeReal = describePristine(linkAsset, "linkAsset",);

const ASSET_ID = "a1b2c3d4-e5f6-4a7b-8c9d-0e1f2a3b4c5d";
const OWNER = "link-owner";

async function seedAsset(db: Kysely<DB>,): Promise<void> {
  await insertUsers(db, OWNER, "Link Owner",);
  const owner = await db.selectFrom("users",).select("id",).where("username", "=", OWNER,).executeTakeFirstOrThrow();
  await insertAssets(
    db,
    owner.id,
    "linked.png",
    "image/png",
    "image" as never,
    10,
    "raw/aa/bb/file.png",
    { id: ASSET_ID as never, },
  );
}

describeReal("linkAsset", () => {
  test("inserts a link row with a label", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await seedAsset(db,);
      await linkAsset({
        database: db,
        assetId: ASSET_ID,
        link: { entityType: AssetLinkEntity.Character, entityId: "char-1", label: "hero portrait", },
      },);

      const links = await getAssetLinks(db, ASSET_ID,);
      expect(links,).toHaveLength(1,);
      expect(links[0]!.entity_type,).toBe("character",);
      expect(links[0]!.entity_id,).toBe("char-1",);
      expect(links[0]!.label,).toBe("hero portrait",);
    } finally {
      sqlite.close();
    }
  });

  test("defaults label to null when omitted", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await seedAsset(db,);
      await linkAsset({
        database: db,
        assetId: ASSET_ID,
        link: { entityType: AssetLinkEntity.World, entityId: "world-9", },
      },);

      const links = await getAssetLinks(db, ASSET_ID,);
      expect(links[0]!.label,).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  test("re-linking the same asset/entity pair is a silent no-op", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await seedAsset(db,);
      const link = { entityType: AssetLinkEntity.Character, entityId: "char-1", } as const;
      await linkAsset({ database: db, assetId: ASSET_ID, link, },);
      // Second insert violates pk_asset_links — swallowed, no label overwrite
      await linkAsset({
        database: db,
        assetId: ASSET_ID,
        link: { ...link, label: "changed", },
      },);

      const links = await getAssetLinks(db, ASSET_ID,);
      expect(links,).toHaveLength(1,);
      expect(links[0]!.label,).toBeNull();
    } finally {
      sqlite.close();
    }
  });

  test("maps FK failures to LinkTargetNotFoundError (missing asset or target)", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await expect(linkAsset({
        database: db,
        assetId: "nonexistent-asset",
        link: { entityType: AssetLinkEntity.Chat, entityId: "chat-1", },
      },),).rejects.toBeInstanceOf(LinkTargetNotFoundError,);
    } finally {
      sqlite.close();
    }
  });
},);

describe("unlinkAsset", () => {
  test("removes only the matching entity link", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await seedAsset(db,);
      await insertAssetLinks(db, ASSET_ID, AssetLinkEntity.Character, "char-1",);
      await insertAssetLinks(db, ASSET_ID, AssetLinkEntity.World, "world-1",);

      await unlinkAsset({
        database: db,
        assetId: ASSET_ID,
        entityType: AssetLinkEntity.Character,
        entityId: "char-1",
      },);

      const links = await getAssetLinks(db, ASSET_ID,);
      expect(links,).toHaveLength(1,);
      expect(links[0]!.entity_type,).toBe("world",);
    } finally {
      sqlite.close();
    }
  });

  test("unlinking a non-existent link is a no-op", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await seedAsset(db,);
      await expect(unlinkAsset({
        database: db,
        assetId: ASSET_ID,
        entityType: AssetLinkEntity.Item,
        entityId: "ghost",
      },),).resolves.toBeUndefined();
    } finally {
      sqlite.close();
    }
  });
});

describe("deleteAssetLink", () => {
  test("deletes only the targeted link, leaving sibling links", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await seedAsset(db,);
      await insertAssetLinks(db, ASSET_ID, AssetLinkEntity.Character, "char-1",);
      await insertAssetLinks(db, ASSET_ID, AssetLinkEntity.World, "world-1",);

      const deleted = await deleteAssetLink({ database: db, assetId: ASSET_ID, linkId: "char-1", },);

      expect(deleted,).toBe(true,);
      const links = await getAssetLinks(db, ASSET_ID,);
      expect(links,).toHaveLength(1,);
      expect(links[0]!.entity_id,).toBe("world-1",);
    } finally {
      sqlite.close();
    }
  });

  test("returns false for an unknown link id and keeps existing links", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await seedAsset(db,);
      await insertAssetLinks(db, ASSET_ID, AssetLinkEntity.Character, "char-1",);

      const deleted = await deleteAssetLink({ database: db, assetId: ASSET_ID, linkId: "ghost", },);

      expect(deleted,).toBe(false,);
      expect(await getAssetLinks(db, ASSET_ID,),).toHaveLength(1,);
    } finally {
      sqlite.close();
    }
  });

  test("never touches the same entity id linked on a different asset", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await seedAsset(db,);
      const owner = await db.selectFrom("users",).select("id",).where("username", "=", OWNER,)
        .executeTakeFirstOrThrow();

      await insertAssets(
        db,
        owner.id,
        "other.png",
        "image/png",
        "image" as never,
        5,
        "raw/aa/bb/other.png",
        { id: "other-asset" as never, },
      );

      await insertAssetLinks(db, ASSET_ID, AssetLinkEntity.Character, "char-1",);
      await insertAssetLinks(db, "other-asset", AssetLinkEntity.Character, "char-1",);

      const deleted = await deleteAssetLink({ database: db, assetId: ASSET_ID, linkId: "char-1", },);

      expect(deleted,).toBe(true,);
      expect(await getAssetLinks(db, "other-asset",),).toHaveLength(1,);
    } finally {
      sqlite.close();
    }
  });

  test("throws (does not over-delete) when the same entity_id appears under multiple entity_types", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await seedAsset(db,);
      // PK is (asset_id, entity_type, entity_id); same entity_id='shared'
      // linked as both a character and a world on the same asset. The old
      // implementation dropped both rows when DELETE only filtered by
      // (asset_id, entity_id); the fix resolves to a single row first and
      // refuses the operation when ambiguous.
      await insertAssetLinks(db, ASSET_ID, AssetLinkEntity.Character, "shared",);
      await insertAssetLinks(db, ASSET_ID, AssetLinkEntity.World, "shared",);

      await expect(
        deleteAssetLink({ database: db, assetId: ASSET_ID, linkId: "shared", },),
      ).rejects.toThrow(/Ambiguous link delete/,);

      const links = await getAssetLinks(db, ASSET_ID,);
      expect(links,).toHaveLength(2,);
    } finally {
      sqlite.close();
    }
  });
});

describe("getAssetLinks", () => {
  test("returns an empty array for an asset without links", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await seedAsset(db,);
      expect(await getAssetLinks(db, ASSET_ID,),).toEqual([],);
    } finally {
      sqlite.close();
    }
  });

  test("returns only the links of the requested asset", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await seedAsset(db,);
      const owner = await db.selectFrom("users",).select("id",).where("username", "=", OWNER,)
        .executeTakeFirstOrThrow();

      await insertAssets(
        db,
        owner.id,
        "other.png",
        "image/png",
        "image" as never,
        5,
        "raw/aa/bb/other.png",
        { id: "other-asset" as never, },
      );

      await insertAssetLinks(db, ASSET_ID, AssetLinkEntity.Memory, "mem-1", { label: "flashback", },);
      await insertAssetLinks(db, "other-asset", AssetLinkEntity.Memory, "mem-2",);

      const links = await getAssetLinks(db, ASSET_ID,);
      expect(links,).toHaveLength(1,);
      expect(links[0]!.entity_id,).toBe("mem-1",);
      expect(links[0]!.label,).toBe("flashback",);
    } finally {
      sqlite.close();
    }
  });
});
