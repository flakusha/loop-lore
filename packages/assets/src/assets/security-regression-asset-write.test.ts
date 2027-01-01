// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Security regression pins for asset MUTATION authorization (ticket
 * TASK-add-security-regression-tests-for-critical-high-bugs): every mutating
 * route (visibility PATCH, transform PUT, single + batch DELETE) is owner-only,
 * denies a non-owner exactly like a missing asset, and a DENIED mutation
 * leaves the DB rows and the stored file untouched.
 */
import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import type { Config, } from "../../../../src/config/schema";
import { createConfigSchema, } from "../../../../src/config/schema-class";
import { AssetType, } from "../../../../src/db/enums";
import type { DB, } from "../../../../src/db/schema";
import { assetsRoutes as assetBatchRoutes, } from "../../../../src/routes/assets";
import { createTestDb, } from "../../../../src/test-utils/create-test-db";
import { insertUsers, } from "../../../../src/test-utils/insert-helpers";
import { assetRoutes, } from "./controller";
import { createAsset, } from "./service";
import { makeMinimalPng, } from "./test-helpers";

interface Fixture {
  db: Kysely<DB>;
  uploadDir: string;
  ownerId: string;
  outsiderId: string;
  assetId: string;
  assetFile: string;
}

function makeApp(db: Kysely<DB>, userId: string, uploadDir: string,): Elysia {
  const config = createConfigSchema().defaults as Config;
  config.assets.uploadDir = uploadDir;
  return new Elysia()
    .derive(() => ({ userId, userRole: "user", }))
    .use(assetRoutes({ database: db, config, },),)
    .use(assetBatchRoutes({ database: db, config, },),) as unknown as Elysia;
}

function jsonRequest(url: string, method: string, body: unknown,): Request {
  return new Request(`http://localhost${url}`, {
    method,
    headers: { "content-type": "application/json", },
    body: JSON.stringify(body,),
  },);
}

async function seed(): Promise<Fixture> {
  const { db, } = await createTestDb();
  const uploadDir = mkdtempSync(join(tmpdir(), "ll-asset-write-test-",),);
  const ownerId = randomUUID();
  const outsiderId = randomUUID();
  await insertUsers(db, `owner-${ownerId}`, "Owner", { id: ownerId, } as never,);
  await insertUsers(db, `out-${outsiderId}`, "Outsider", { id: outsiderId, } as never,);
  await db.insertInto("actors",).values({ id: ownerId, display_name: "Owner Actor", },).execute();
  await db.insertInto("actors",).values({ id: outsiderId, display_name: "Outsider Actor", },).execute();

  const buffer = makeMinimalPng(4, 3,);
  const { asset, } = await createAsset({
    database: db,
    input: {
      ownerId,
      filename: "private.png",
      mimeType: "image/png",
      assetType: AssetType.Image,
      sizeBytes: buffer.length,
      buffer,
    },
    uploadDir,
  },);

  return { db, uploadDir, ownerId, outsiderId, assetId: asset.id, assetFile: join(uploadDir, asset.storage_path,), };
}

async function cleanup(fx: Fixture,): Promise<void> {
  await fx.db.destroy();
  rmSync(fx.uploadDir, { recursive: true, force: true, },);
}

async function assetRow(fx: Fixture,): Promise<Record<string, unknown> | undefined> {
  return await fx.db.selectFrom("assets",).selectAll().where("id", "=", fx.assetId,).executeTakeFirst();
}

describe("PATCH /api/assets/:id — visibility is owner-only", () => {
  test("a non-owner gets the missing-asset deny and the visibility is untouched", async () => {
    const fx = await seed();
    try {
      const before = await assetRow(fx,);
      const res = await makeApp(fx.db, fx.outsiderId, fx.uploadDir,).handle(
        jsonRequest(`/api/assets/${fx.assetId}`, "PATCH", { visibility: "public", },),
      );

      expect(res.status,).toBe(404,);
      const after = await assetRow(fx,);
      expect(after?.visibility,).toBe(before?.visibility,);
    } finally {
      await cleanup(fx,);
    }
  });

  test("an invalid visibility value is rejected before any ownership check", async () => {
    const fx = await seed();
    try {
      const res = await makeApp(fx.db, fx.ownerId, fx.uploadDir,).handle(
        jsonRequest(`/api/assets/${fx.assetId}`, "PATCH", { visibility: "workspace", },),
      );

      expect(res.status,).toBe(400,);
    } finally {
      await cleanup(fx,);
    }
  });
});

describe("PUT /api/assets/:id/transform — framing metadata is owner-only", () => {
  test("a non-owner gets the missing-asset deny and no transform row appears", async () => {
    const fx = await seed();
    try {
      const res = await makeApp(fx.db, fx.outsiderId, fx.uploadDir,).handle(
        jsonRequest(`/api/assets/${fx.assetId}/transform`, "PUT", { zoom: 2, },),
      );

      expect(res.status,).toBe(404,);

      // The owner-only GET must not resolve the denied values (whatever the
      // default-transform shape: 404, or a 200 without the rejected zoom).
      const peek = await makeApp(fx.db, fx.ownerId, fx.uploadDir,).handle(
        new Request(`http://localhost/api/assets/${fx.assetId}/transform`,),
      );

      if (peek.status === 200) {
        const body = await peek.json() as { zoom?: number };
        expect(body.zoom,).not.toBe(2,);
      } else {
        expect(peek.status,).toBe(404,);
      }
    } finally {
      await cleanup(fx,);
    }
  });
});

describe("DELETE /api/assets/:id — hard delete is owner-only", () => {
  test("a denied delete leaves the row and the stored file untouched", async () => {
    const fx = await seed();
    try {
      expect(existsSync(fx.assetFile,),).toBe(true,);
      const res = await makeApp(fx.db, fx.outsiderId, fx.uploadDir,).handle(
        new Request(`http://localhost/api/assets/${fx.assetId}`, { method: "DELETE", },),
      );

      expect(res.status,).toBe(404,);
      expect(await assetRow(fx,),).toBeDefined();
      expect(existsSync(fx.assetFile,),).toBe(true,);
    } finally {
      await cleanup(fx,);
    }
  });

  test("the owner's delete removes both the row and the file", async () => {
    const fx = await seed();
    try {
      const bytesBefore = readFileSync(fx.assetFile,).byteLength;
      expect(bytesBefore,).toBeGreaterThan(0,);

      const res = await makeApp(fx.db, fx.ownerId, fx.uploadDir,).handle(
        new Request(`http://localhost/api/assets/${fx.assetId}`, { method: "DELETE", },),
      );

      expect(res.status,).toBe(204,);
      expect(await assetRow(fx,),).toBeUndefined();
      expect(existsSync(fx.assetFile,),).toBe(false,);
    } finally {
      await cleanup(fx,);
    }
  });
});

describe("POST /api/assets/batch-delete — owner-only, per-asset", () => {
  test("a non-owner selection deletes nothing and answers the missing-deny", async () => {
    const fx = await seed();
    try {
      expect(existsSync(fx.assetFile,),).toBe(true,);
      const res = await makeApp(fx.db, fx.outsiderId, fx.uploadDir,).handle(
        jsonRequest("/api/assets/batch-delete", "POST", { ids: [fx.assetId,], },),
      );

      expect(res.status,).toBe(404,);
      expect(await assetRow(fx,),).toBeDefined();
      expect(existsSync(fx.assetFile,),).toBe(true,);
    } finally {
      await cleanup(fx,);
    }
  });

  test("a mixed selection deletes only the caller's own assets", async () => {
    const fx = await seed();
    try {
      const buffer = makeMinimalPng(5, 4,);
      const { asset: ownAsset, } = await createAsset({
        database: fx.db,
        input: {
          ownerId: fx.outsiderId,
          filename: "mine.png",
          mimeType: "image/png",
          assetType: AssetType.Image,
          sizeBytes: buffer.length,
          buffer,
        },
        uploadDir: fx.uploadDir,
      },);

      const res = await makeApp(fx.db, fx.outsiderId, fx.uploadDir,).handle(
        jsonRequest("/api/assets/batch-delete", "POST", { ids: [fx.assetId, ownAsset.id,], },),
      );

      expect(res.status,).toBe(200,);
      const body = await res.json() as { deleted: string[] };
      expect(body.deleted,).toEqual([ownAsset.id,],);
      expect(await assetRow(fx,),).toBeDefined();
    } finally {
      await cleanup(fx,);
    }
  });
});

describe("upload authorization", () => {
  test("an uploaded asset is owned by its uploader and invisible to others", async () => {
    const fx = await seed();
    try {
      // The owner sees it; a stranger reading by id gets the missing-deny.
      const ownerView = await makeApp(fx.db, fx.ownerId, fx.uploadDir,).handle(
        new Request(`http://localhost/api/assets/${fx.assetId}`,),
      );

      expect(ownerView.status,).toBe(200,);

      const strangerView = await makeApp(fx.db, fx.outsiderId, fx.uploadDir,).handle(
        new Request(`http://localhost/api/assets/${fx.assetId}`,),
      );

      expect(strangerView.status,).toBe(404,);
    } finally {
      await cleanup(fx,);
    }
  });
});
