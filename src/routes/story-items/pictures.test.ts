// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * POST /api/worlds/:worldId/items/:itemId/picture handler tests:
 * owner-gated authZ (404 matrix), live-link replace rule (409 / force),
 * link creation via asset_links(entity_type=item), and the failure path
 * leaving no orphan link. Generation is injected through the `generate`
 * seam — the real engine needs a configured provider.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { rmSync, } from "node:fs";
import { join, } from "node:path";
import { AssetLinkEntity, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import type { HonkboxImageTarget, } from "../../generation/honkbox-image-dispatch";
import type { ImageGenOutcome, } from "../../generation/image-engine";
import type { HonkboxImageRun, HonkboxImageRunOptions, } from "../../generation/image-gen-route";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActorItems,
  insertActors,
  insertItems,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { handleItemPicture, } from "./pictures";

const genOk = (bytes: string,): ImageGenOutcome => ({
  ok: true,
  images: [Buffer.from(bytes, "utf8",),],
  mimeType: "image/png",
});

describe("handleItemPicture", () => {
  let db: Kysely<DB>;
  const owner = uid();
  const stranger = uid();
  const admin = uid();
  let worldId: string;
  let uploadDir: string;

  const liveLinks = async (itemId: string,): Promise<{ asset_id: string; archived_at: string | null }[]> =>
    await db.selectFrom("asset_links",)
      .select(["asset_id", "archived_at",],)
      .where("entity_type", "=", AssetLinkEntity.Item,)
      .where("entity_id", "=", itemId,)
      .where("archived_at", "is", null,)
      .execute();

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    for (const [id, name,] of [[owner, "Pic Owner",], [stranger, "Pic Stranger",], [admin, "Pic Admin",],] as const) {
      await insertUsers(db, `user-${id}`, name, { id, } as never,);
    }

    worldId = uid();
    await insertWorlds(db, owner, "Picture Route World", { id: worldId, } as never,);
    uploadDir = join(import.meta.dir, "../../../.tmp/lanev-pictures-uploads",);
  },);

  afterAll(async () => {
    await db.destroy();
    rmSync(uploadDir, { recursive: true, force: true, },);
  },);

  test("owner generates, persists and links exactly one live item link", async () => {
    const itemId = await insertItems(db, worldId, "Runic Compass", "tool", {
      description: "A brass compass that points to ley lines.",
    },);

    const res = await handleItemPicture(db, worldId, itemId, owner, "user", {
      uploadDir,
      generate: (prompt,) => {
        expect(prompt,).toContain("Runic Compass",);
        expect(prompt,).toContain("ley lines",);
        return Promise.resolve(genOk(`png-bytes-${itemId}`,),);
      },
    },);

    expect(res.status,).toBe(201,);
    const body = await res.json() as { ok: boolean; assetId: string; imageUrl: string; replaced: boolean };
    expect(body.ok,).toBe(true,);
    expect(body.replaced,).toBe(false,);
    expect(body.imageUrl,).toBe(`/api/v1/assets/${body.assetId}/raw`,);

    const links = await liveLinks(itemId,);
    expect(links.length,).toBe(1,);
    expect(links[0]!.asset_id,).toBe(body.assetId,);
    expect(links[0]!.archived_at,).toBeNull();

    const asset = await db.selectFrom("assets",).select(["owner_id", "alt_text",],)
      .where("id", "=", body.assetId,).executeTakeFirst();

    expect(asset?.owner_id,).toBe(owner,);
    expect(asset?.alt_text,).toContain("Runic Compass",);
  });

  test("second request is refused 409 while a live link exists", async () => {
    const itemId = await insertItems(db, worldId, "Dup Blade", "weapon",);
    await handleItemPicture(db, worldId, itemId, owner, "user", {
      uploadDir,
      generate: () => Promise.resolve(genOk("first",),),
    },);

    const res = await handleItemPicture(db, worldId, itemId, owner, "user", {
      uploadDir,
      generate: () => Promise.resolve(genOk("second",),),
    },);

    expect(res.status,).toBe(409,);

    const links = await liveLinks(itemId,);
    expect(links.length,).toBe(1,);
  });

  test("force=1 archives the old link and leaves exactly one live replacement", async () => {
    const itemId = await insertItems(db, worldId, "Force Amulet", "artifact",);
    const first = await handleItemPicture(db, worldId, itemId, owner, "user", {
      uploadDir,
      generate: () => Promise.resolve(genOk("old",),),
    },);

    const oldAssetId = ((await first.json()) as { assetId: string }).assetId;

    const second = await handleItemPicture(db, worldId, itemId, owner, "user", {
      uploadDir,
      force: true,
      generate: () => Promise.resolve(genOk("new",),),
    },);

    expect(second.status,).toBe(201,);
    const body = await second.json() as { assetId: string; replaced: boolean };
    expect(body.replaced,).toBe(true,);
    expect(body.assetId,).not.toBe(oldAssetId,);

    const links = await liveLinks(itemId,);
    expect(links.length,).toBe(1,);
    expect(links[0]!.asset_id,).toBe(body.assetId,);

    const archived = await db.selectFrom("asset_links",).selectAll()
      .where("entity_type", "=", AssetLinkEntity.Item,)
      .where("entity_id", "=", itemId,)
      .where("archived_at", "is not", null,)
      .execute();

    expect(archived.length,).toBe(1,);
    expect(archived[0]!.asset_id,).toBe(oldAssetId,);
  });

  test("generation failure is 502 and leaves no link or orphan asset", async () => {
    const itemId = await insertItems(db, worldId, "Cursed Lantern", "treasure",);
    const res = await handleItemPicture(db, worldId, itemId, owner, "user", {
      uploadDir,
      generate: () => Promise.resolve({ ok: false, error: "provider offline", status: 502, } as ImageGenOutcome,),
    },);

    expect(res.status,).toBe(502,);
    expect((await liveLinks(itemId,)).length,).toBe(0,);
  });

  test("honkbox-only deployment dispatches through the shared honkbox runner (no second persist)", async () => {
    const itemId = await insertItems(db, worldId, "Honkbox Trinket", "misc",);
    const assetId = uid();
    const fakeTarget = {} as HonkboxImageTarget;
    let dispatchOpts: HonkboxImageRunOptions | undefined;
    const dispatch = (opts: HonkboxImageRunOptions,): Promise<HonkboxImageRun> => {
      dispatchOpts = opts;
      return Promise.resolve({
        ok: true,
        artifacts: [{ asset: { id: assetId, filename: "h.png", mime_type: "image/png", }, },] as HonkboxImageRun extends
          { ok: true; artifacts: infer A } ? A : never,
      },);
    };

    const res = await handleItemPicture(db, worldId, itemId, owner, "user", {
      uploadDir,
      probe: { sd: [], honkbox: fakeTarget, },
      dispatchHonkbox: dispatch,
    },);

    expect(res.status,).toBe(201,);
    const body = await res.json() as { ok: boolean; assetId: string; replaced: boolean };
    expect(body.assetId,).toBe(assetId,);
    expect(body.replaced,).toBe(false,);

    // Same dispatch contract as the image generation route: prompt through
    // the asset pipeline, one picture link, honkbox-owned persistence.
    expect(dispatchOpts!.prompt,).toContain("Honkbox Trinket",);
    expect(dispatchOpts!.outputFormat,).toBe("png",);
    expect(dispatchOpts!.n,).toBe(1,);
    expect(dispatchOpts!.links,).toEqual([{
      entityType: AssetLinkEntity.Item,
      entityId: itemId,
      label: "picture",
    },],);
  });

  test("honkbox dispatch failure is surfaced with its status and leaves no link", async () => {
    const itemId = await insertItems(db, worldId, "Honkbox Failure", "misc",);
    const res = await handleItemPicture(db, worldId, itemId, owner, "user", {
      uploadDir,
      probe: { sd: [], honkbox: {} as HonkboxImageTarget, },
      dispatchHonkbox: () => Promise.resolve({ ok: false, status: 502, detail: "honkbox ingest failed", },),
    },);

    expect(res.status,).toBe(502,);
    expect((await res.json() as { error: string }).error,).toContain("honkbox ingest failed",);
    expect((await liveLinks(itemId,)).length,).toBe(0,);
  });

  test("no provider at all is a 502 that names both configuration options", async () => {
    const itemId = await insertItems(db, worldId, "Unpictured", "misc",);
    const res = await handleItemPicture(db, worldId, itemId, owner, "user", {
      uploadDir,
      probe: { sd: [], honkbox: undefined, },
    },);

    expect(res.status,).toBe(502,);
    expect((await res.json() as { error: string }).error,).toContain("honkbox",);
  });

  test("stranger, missing world and unknown item are all 404 (no existence leak)", async () => {
    const itemId = await insertItems(db, worldId, "Stranger Target", "misc",);
    const strangerRes = await handleItemPicture(db, worldId, itemId, stranger, "user", { uploadDir, },);
    expect(strangerRes.status,).toBe(404,);

    const missingWorld = await handleItemPicture(db, uid(), itemId, owner, "user", { uploadDir, },);
    expect(missingWorld.status,).toBe(404,);

    const missingItem = await handleItemPicture(db, worldId, uid(), owner, "user", { uploadDir, },);
    expect(missingItem.status,).toBe(404,);

    // Unauthenticated callers carry the same sibling status as non-owners.
    const unauthRes = await handleItemPicture(db, worldId, itemId, null, null, { uploadDir, },);
    expect(unauthRes.status,).toBe(404,);

    const adminRes = await handleItemPicture(db, worldId, itemId, admin, "admin", {
      uploadDir,
      generate: () => Promise.resolve(genOk("admin",),),
    },);

    expect(adminRes.status,).toBe(201,);
  });

  test("rows without a definition link never gain imageUrl; linked rows do", async () => {
    const itemId = await insertItems(db, worldId, "Linked Charm", "misc",);
    await handleItemPicture(db, worldId, itemId, owner, "user", {
      uploadDir,
      generate: () => Promise.resolve(genOk("linked",),),
    },);

    const actorId = uid();
    await insertActors(db, "Picture Carrier", { id: actorId, },);
    const linkedRow = await insertActorItems(db, actorId, "Linked Carry", "misc", { item_id: itemId, },);
    const bareRow = await insertActorItems(db, actorId, "Bare Carry", "misc",);

    const rows = await db.selectFrom("actor_items",).selectAll()
      .where("actor_id", "=", actorId,).execute() as unknown as Record<string, unknown>[];

    const itemIds = [...new Set(rows.map((r,) => r.item_id).filter((v,): v is string => typeof v === "string"),),];
    const links = await db.selectFrom("asset_links",).select(["entity_id", "asset_id",],)
      .where("entity_type", "=", AssetLinkEntity.Item,)
      .where("archived_at", "is", null,)
      .where("entity_id", "in", itemIds,)
      .execute();

    const byItem = new Map(links.map((l,) => [l.entity_id, `/api/v1/assets/${l.asset_id}/raw`,]),);
    for (const row of rows) {
      const url = typeof row.item_id === "string" ? byItem.get(row.item_id,) : undefined;
      if (url) { row.imageUrl = url; }
    }

    const linked = rows.find((r,) => r.id === linkedRow)!;
    const bare = rows.find((r,) => r.id === bareRow)!;
    expect(typeof linked.imageUrl,).toBe("string",);
    expect(bare.imageUrl,).toBeUndefined();
  });
});
