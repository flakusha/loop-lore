// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route-level regression tests for FB9 gallery private-asset auth gating
 * (TASK-fb9-gallery-private-asset-auth-gating-logxgal).
 *
 * Pins the existing gating end to end: the gallery fragments
 * (/dynamic/gallery/grid, /dynamic/gallery/search) must hide private assets
 * from anonymous and cross-user callers at the route layer (the
 * visibleGalleryAssetFilter visibility branch), and the asset byte routes
 * (/api/v1/assets/:id/raw, /thumb) must deny the same callers instead of
 * relying on anything downstream of the route.
 *
 * Resource contract: FILE owns one :memory: SQLite DB and one temp uploadDir
 * (created in beforeAll, closed/removed in afterAll). Tests only read and
 * assert on fixed ids (owner/outsider/priv/pub) — order-independent. The two
 * seeded assets use distinct PNG content so the idempotent-upload dedupe does
 * not collapse them into one row.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { mkdtempSync, rmSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { assetRoutes, } from "../../assets/controller";
import { createAsset, } from "../../assets/service";
import { makeMinimalPng, } from "../../assets/test-helpers";
import type { Config, } from "../../config/schema";
import { createConfigSchema, } from "../../config/schema-class";
import { AssetType, AssetVisibility, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { dynamicRoutes, } from "./plugin-dynamic";

interface Fixture {
  db: Kysely<DB>;
  uploadDir: string;
  ownerId: string;
  outsiderId: string;
  privateId: string;
  publicId: string;
}

let fx: Fixture;

function galleryApp(userId?: string, userRole?: string,) {
  const app = new Elysia({ name: "test-gallery-gating-views", },);
  if (userId) {
    app.derive(() => ({ userId, userRole, }));
  }

  return app.use(dynamicRoutes(fx.db,),);
}

function bytesApp(userId: string | null,) {
  const config = createConfigSchema().defaults as Config;
  config.assets.uploadDir = fx.uploadDir;
  return new Elysia({ name: "test-gallery-gating-bytes", },)
    .derive(() => ({ userId, userRole: userId ? "user" : null, }))
    .use(assetRoutes({ database: fx.db, config, },),);
}

async function gridHtml(path: string, userId?: string,): Promise<string> {
  const res = await galleryApp(userId, userId ? "user" : undefined,).handle(
    new Request(`http://localhost${path}`, { headers: { "HX-Request": "true", }, },),
  );

  expect(res.status,).toBe(200,);
  return await res.text();
}

beforeAll(async () => {
  const { db, } = await createTestDb();
  const uploadDir = mkdtempSync(join(tmpdir(), "loop-lore-gallery-gating-",),);
  const ownerId = randomUUID();
  const outsiderId = randomUUID();
  await insertUsers(db, `owner-${ownerId}`, "Owner", { id: ownerId, } as never,);
  await insertUsers(db, `out-${outsiderId}`, "Outsider", { id: outsiderId, } as never,);
  await db.insertInto("actors",).values({ id: ownerId, display_name: "Owner Actor", },).execute();
  await db.insertInto("actors",).values({ id: outsiderId, display_name: "Outsider Actor", },).execute();

  const makeAsset = async (filename: string, width: number,) => {
    const src = makeMinimalPng(width, 3,);
    const buffer = new Uint8Array(src.length,);
    buffer.set(src,);
    const { asset, } = await createAsset({
      database: db,
      input: {
        ownerId,
        filename,
        mimeType: "image/png",
        assetType: AssetType.Image,
        sizeBytes: buffer.length,
        buffer,
      },
      uploadDir,
    },);

    return asset;
  };

  const priv = await makeAsset("private.png", 4,);
  const pub = await makeAsset("public.png", 8,);
  await db.updateTable("assets",)
    .set({ visibility: AssetVisibility.Public, },)
    .where("id", "=", pub.id,)
    .execute();

  fx = { db, uploadDir, ownerId, outsiderId, privateId: priv.id, publicId: pub.id, };
},);

afterAll(() => {
  void fx.db.destroy();
  rmSync(fx.uploadDir, { recursive: true, force: true, },);
},);

describe("gallery route hides private assets (FB9)", () => {
  test("anonymous caller is served public assets only, never a private one", async () => {
    for (const path of ["/dynamic/gallery/grid", "/dynamic/gallery/search",]) {
      const html = await gridHtml(path,);
      expect(html,).toContain(fx.publicId,);
      expect(html,).not.toContain(fx.privateId,);
    }
  });

  test("cross-user caller is served public assets only, never a foreign private one", async () => {
    for (const path of ["/dynamic/gallery/grid", "/dynamic/gallery/search",]) {
      const html = await gridHtml(path, fx.outsiderId,);
      expect(html,).toContain(fx.publicId,);
      expect(html,).not.toContain(fx.privateId,);
    }
  });

  test("the owner sees their private asset listed", async () => {
    for (const path of ["/dynamic/gallery/grid", "/dynamic/gallery/search",]) {
      const html = await gridHtml(path, fx.ownerId,);
      expect(html,).toContain(fx.privateId,);
    }
  });
});

describe("asset byte routes deny unauthorized callers on a private asset (FB9)", () => {
  test("anonymous raw request gets 404, never bytes", async () => {
    const res = await bytesApp(null,).handle(
      new Request(`http://localhost/api/assets/${fx.privateId}/raw`,),
    );

    expect(res.status,).toBe(404,);
  });

  test("cross-user raw request gets 404, never bytes", async () => {
    const res = await bytesApp(fx.outsiderId,).handle(
      new Request(`http://localhost/api/assets/${fx.privateId}/raw`,),
    );

    expect(res.status,).toBe(404,);
  });

  test("thumb denies anonymous callers like raw", async () => {
    const res = await bytesApp(null,).handle(
      new Request(`http://localhost/api/assets/${fx.privateId}/thumb`,),
    );

    expect(res.status,).toBe(404,);
  });

  test("owner gets the private bytes back", async () => {
    const res = await bytesApp(fx.ownerId,).handle(
      new Request(`http://localhost/api/assets/${fx.privateId}/raw`,),
    );

    expect(res.status,).toBe(200,);
    const bytes = new Uint8Array(await res.arrayBuffer(),);
    expect(bytes.length,).toBeGreaterThan(0,);
  });
});
