// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for character rig manifest routes/service behavior.
 *
 * Resource contract (parallel-safe): owns its own :memory: SQLite DB and a fresh
 * temp upload dir, both released in afterAll. No fixed paths, no ports, no
 * process-global state.
 */

import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { mkdtempSync, rmSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { createAsset, } from "../assets/service";
import type { Config, } from "../config/schema";
import { createConfigSchema, } from "../config/schema-class";
import { AssetLinkEntity, AssetType, } from "../db/enums-content";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { insertActors, insertUsers, } from "../test-utils/insert-helpers";
import { characterRigRoutes, } from "./character-rig";

const OWNER = "00000000-0000-4000-8000-000000000001";
const OWNER_USER = "00000000-0000-4000-8000-000000000011";
const OTHER_USER = "00000000-0000-4000-8000-000000000012";

function makeApp(db: Kysely<DB>, config: Config, userId?: string, userRole?: string, prefix = "/api",) {
  return new Elysia({ name: "test-rig", },)
    .derive(() => ({ userId, userRole, }))
    .use(characterRigRoutes({ database: db, config, }, prefix,),);
}

function validManifest(bodyAssetId: string, headAssetId: string,) {
  return {
    version: "rig-manifest/v1",
    name: "test-rig",
    baseSize: { w: 512, h: 512, },
    parts: [
      { id: "body", assetId: bodyAssetId, z: 0, x: 0, y: 0, anchorX: 0.5, anchorY: 1.0, enabled: true, },
      { id: "head", assetId: headAssetId, z: 10, x: 10, y: -20, anchorX: 0.5, anchorY: 0.9, },
    ],
    poses: { idle: { enabled: { body: true, head: true, }, }, },
    expressions: { happy: { head: { assetId: headAssetId, }, }, },
  };
}

async function makeImageAsset(
  db: Kysely<DB>,
  uploadDir: string,
  ownerId: string,
  filename: string,
) {
  const buf = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10,],);
  const created = await createAsset({
    database: db,
    uploadDir,
    input: {
      ownerId,
      filename,
      mimeType: "image/png",
      assetType: AssetType.Image,
      sizeBytes: buf.length,
      buffer: buf,
      dedupe: false,
    },
  },);

  return created.asset;
}

describe("characterRigRoutes", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  let config: Config;
  let uploadDir: string;
  let manifestAssetId: string;
  let badManifestAssetId: string;
  let otherUserAssetId: string;
  let bodyAssetId: string;
  let headAssetId: string;

  beforeAll(async () => {
    createLogger({ level: "warn", },);
    ({ db, sqlite, } = await createTestDb());
    uploadDir = mkdtempSync(join(tmpdir(), "ll-rig-test-",),);
    config = createConfigSchema().defaults as Config;
    config.assets.uploadDir = uploadDir;

    await insertUsers(db, "owner", "Owner", { id: OWNER_USER as never, },);
    await insertUsers(db, "other", "Other", { id: OTHER_USER as never, },);
    await insertActors(db, "Owner Actor", {
      id: OWNER as never,
      owner_id: OWNER_USER,
      user_id: OWNER_USER,
    },);

    bodyAssetId = (await makeImageAsset(db, uploadDir, OWNER_USER, "body.png",)).id;
    headAssetId = (await makeImageAsset(db, uploadDir, OWNER_USER, "head.png",)).id;

    const goodBuf = Buffer.from(JSON.stringify(validManifest(bodyAssetId, headAssetId,),), "utf8",);
    const good = await createAsset({
      database: db,
      uploadDir,
      input: {
        ownerId: OWNER_USER,
        filename: "rig.json",
        mimeType: "application/json",
        assetType: AssetType.Other,
        sizeBytes: goodBuf.length,
        buffer: goodBuf,
      },
    },);

    manifestAssetId = good.asset.id;

    const badBuf = Buffer.from(JSON.stringify({ version: "rig-manifest/v2", parts: [], },), "utf8",);
    const bad = await createAsset({
      database: db,
      uploadDir,
      input: {
        ownerId: OWNER_USER,
        filename: "bad-rig.json",
        mimeType: "application/json",
        assetType: AssetType.Other,
        sizeBytes: badBuf.length,
        buffer: badBuf,
      },
    },);

    badManifestAssetId = bad.asset.id;

    const otherBuf = Buffer.from(
      JSON.stringify(validManifest("part-body", "part-head",),),
      "utf8",
    );

    const other = await createAsset({
      database: db,
      uploadDir,
      input: {
        ownerId: OTHER_USER,
        filename: "other-rig.json",
        mimeType: "application/json",
        assetType: AssetType.Other,
        sizeBytes: otherBuf.length,
        buffer: otherBuf,
      },
    },);

    otherUserAssetId = other.asset.id;
  },);

  afterAll(async () => {
    if (db) { await db.destroy(); }
    sqlite?.close();
    if (uploadDir) { rmSync(uploadDir, { recursive: true, force: true, },); }
  },);

  test("GET returns null rig when none attached", async () => {
    const app = makeApp(db, config, OWNER_USER, "user",);
    const res = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/rig`,),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { rig: null; rigStatus: string };
    expect(body.rig,).toBeNull();
    expect(body.rigStatus,).toBe("missing",);
  });

  test("GET returns 401 without auth", async () => {
    const app = makeApp(db, config,);
    const res = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/rig`,),);
    expect(res.status,).toBe(401,);
  });

  test("GET returns 404 for another user's actor", async () => {
    const app = makeApp(db, config, OTHER_USER, "user",);
    const res = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/rig`,),);
    expect(res.status,).toBe(404,);
  });

  test("PUT rejects invalid manifest asset content", async () => {
    const app = makeApp(db, config, OWNER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/rig`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ manifestAssetId: badManifestAssetId, },),
      },),
    );

    expect(res.status,).toBe(400,);
    const body = await res.json() as { error?: string };
    expect(body.error ?? "",).toContain("version",);
  });

  test("PUT rejects manifest asset not owned by caller", async () => {
    const app = makeApp(db, config, OWNER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/rig`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ manifestAssetId: otherUserAssetId, },),
      },),
    );

    expect(res.status,).toBe(404,);
  });

  test("PUT rejects encrypted manifest asset", async () => {
    const app = makeApp(db, config, OWNER_USER, "user",);
    const encBuf = Buffer.from(
      JSON.stringify({ ...validManifest(bodyAssetId, headAssetId,), name: "encrypted-rig", },),
      "utf8",
    );

    const enc = await createAsset({
      database: db,
      uploadDir,
      input: {
        ownerId: OWNER_USER,
        filename: "encrypted-rig.json",
        mimeType: "application/json",
        assetType: AssetType.Other,
        sizeBytes: encBuf.length,
        buffer: encBuf,
        dedupe: false,
      },
    },);

    await db.updateTable("assets",).set({ encryption_tier: "chat", encrypted_key_id: "test-key-1", },)
      .where("id", "=", enc.asset.id,).execute();

    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/rig`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ manifestAssetId: enc.asset.id, },),
      },),
    );

    expect(res.status,).toBe(400,);
    const body = await res.json() as { error?: string };
    expect(body.error ?? "",).toContain("Encrypted",);
  });

  test("PUT rejects when a referenced part asset is missing", async () => {
    const app = makeApp(db, config, OWNER_USER, "user",);
    const buf = Buffer.from(
      JSON.stringify(validManifest("00000000-0000-4000-8000-000000000099", headAssetId,),),
      "utf8",
    );

    const manifest = await createAsset({
      database: db,
      uploadDir,
      input: {
        ownerId: OWNER_USER,
        filename: "rig-missing-part.json",
        mimeType: "application/json",
        assetType: AssetType.Other,
        sizeBytes: buf.length,
        buffer: buf,
        dedupe: false,
      },
    },);

    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/rig`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ manifestAssetId: manifest.asset.id, },),
      },),
    );

    expect(res.status,).toBe(400,);
    const body = await res.json() as { error?: string };
    expect(body.error ?? "",).toContain("missing asset",);
  });

  test("PUT rejects when referenced part asset is non-image", async () => {
    const app = makeApp(db, config, OWNER_USER, "user",);
    const notImageBuf = Buffer.from(JSON.stringify({ nope: true, },), "utf8",);
    const notImage = await createAsset({
      database: db,
      uploadDir,
      input: {
        ownerId: OWNER_USER,
        filename: "not-image.json",
        mimeType: "application/json",
        assetType: AssetType.Other,
        sizeBytes: notImageBuf.length,
        buffer: notImageBuf,
        dedupe: false,
      },
    },);

    const buf = Buffer.from(JSON.stringify(validManifest(notImage.asset.id, headAssetId,),), "utf8",);
    const manifest = await createAsset({
      database: db,
      uploadDir,
      input: {
        ownerId: OWNER_USER,
        filename: "rig-non-image-part.json",
        mimeType: "application/json",
        assetType: AssetType.Other,
        sizeBytes: buf.length,
        buffer: buf,
        dedupe: false,
      },
    },);

    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/rig`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ manifestAssetId: manifest.asset.id, },),
      },),
    );

    expect(res.status,).toBe(400,);
    const body = await res.json() as { error?: string };
    expect(body.error ?? "",).toContain("non-image",);
  });

  test("PUT rejects when referenced part asset belongs to another owner", async () => {
    const app = makeApp(db, config, OWNER_USER, "user",);
    const foreign = await makeImageAsset(db, uploadDir, OTHER_USER, "foreign.png",);
    const buf = Buffer.from(JSON.stringify(validManifest(foreign.id, headAssetId,),), "utf8",);
    const manifest = await createAsset({
      database: db,
      uploadDir,
      input: {
        ownerId: OWNER_USER,
        filename: "rig-foreign-part.json",
        mimeType: "application/json",
        assetType: AssetType.Other,
        sizeBytes: buf.length,
        buffer: buf,
        dedupe: false,
      },
    },);

    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/rig`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ manifestAssetId: manifest.asset.id, },),
      },),
    );

    expect(res.status,).toBe(400,);
    const body = await res.json() as { error?: string };
    expect(body.error ?? "",).toContain("another user",);
  });

  test("PUT attaches valid manifest for owned actor", async () => {
    const app = makeApp(db, config, OWNER_USER, "user",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/rig`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ manifestAssetId, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { rig: { manifestAssetId: string; manifest: { version: string; name?: string } } };
    expect(body.rig.manifestAssetId,).toBe(manifestAssetId,);
    expect(body.rig.manifest.version,).toBe("rig-manifest/v1",);
    expect(body.rig.manifest.name,).toBe("test-rig",);
  });

  test("GET returns attached rig after attach", async () => {
    const app = makeApp(db, config, OWNER_USER, "user",);
    const res = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/rig`,),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      rig: { manifestAssetId: string; manifest: { parts: unknown[] } } | null;
      rigStatus: string;
      manifestAssetId?: string;
    };

    expect(body.rig?.manifestAssetId,).toBe(manifestAssetId,);
    expect(body.rig?.manifest.parts,).toHaveLength(2,);
    expect(body.rigStatus,).toBe("ok",);
    expect(body.manifestAssetId,).toBe(manifestAssetId,);
  });

  test("DELETE detaches rig", async () => {
    const app = makeApp(db, config, OWNER_USER, "user",);
    const res = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/rig`, { method: "DELETE", },),);
    expect(res.status,).toBe(204,);
  });

  test("GET returns null after detach", async () => {
    const app = makeApp(db, config, OWNER_USER, "user",);
    const res = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/rig`,),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { rig: null };
    expect(body.rig,).toBeNull();
  });

  test("PUT rejects previously attached manifest when content is invalid", async () => {
    const app = makeApp(db, config, OWNER_USER, "user",);
    const first = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/rig`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ manifestAssetId: badManifestAssetId, },),
      },),
    );

    // bad manifest should not replace anything
    expect(first.status,).toBe(400,);

    const attach = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/rig`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ manifestAssetId, },),
      },),
    );

    expect(attach.status,).toBe(200,);

    // attach same again (idempotent replace)
    const attach2 = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/rig`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ manifestAssetId, },),
      },),
    );

    expect(attach2.status,).toBe(200,);
    const body = await attach2.json() as { rig: { manifestAssetId: string } };
    expect(body.rig.manifestAssetId,).toBe(manifestAssetId,);
  });

  test("DELETE is idempotent when no rig attached", async () => {
    const app = makeApp(db, config, OWNER_USER, "user",);
    // ensure detached
    await app.handle(new Request(`http://localhost/api/actors/${OWNER}/rig`, { method: "DELETE", },),);
    const res = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/rig`, { method: "DELETE", },),);
    expect(res.status,).toBe(204,);
  });

  test("GET fails safe to null when manifest content is invalid on disk", async () => {
    const app = makeApp(db, config, OWNER_USER, "user",);
    const attach = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/rig`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ manifestAssetId, },),
      },),
    );

    expect(attach.status,).toBe(200,);

    const row = await db.selectFrom("assets",).select(["storage_path",],).where("id", "=", manifestAssetId,)
      .executeTakeFirst();

    expect(row?.storage_path,).toBeTruthy();
    const filePath = join(uploadDir, row!.storage_path,);
    const original = await Bun.file(filePath,).text();
    await Bun.write(filePath, "{not-json",);

    const res = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/rig`,),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { rig: null; rigStatus: string; manifestAssetId?: string; rigError?: string };
    expect(body.rig,).toBeNull();
    expect(body.rigStatus,).toBe("invalid",);
    expect(body.manifestAssetId,).toBe(manifestAssetId,);
    expect(body.rigError,).toContain("not valid JSON",);

    await Bun.write(filePath, original,);
  });

  test("GET fails safe to null when manifest file is missing on disk", async () => {
    const app = makeApp(db, config, OWNER_USER, "user",);
    const attach = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/rig`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ manifestAssetId, },),
      },),
    );

    expect(attach.status,).toBe(200,);

    const row = await db.selectFrom("assets",).select(["storage_path",],).where("id", "=", manifestAssetId,)
      .executeTakeFirst();

    expect(row?.storage_path,).toBeTruthy();
    const filePath = join(uploadDir, row!.storage_path,);
    const original = await Bun.file(filePath,).text();
    rmSync(filePath, { force: true, },);

    try {
      const res = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/rig`,),);
      expect(res.status,).toBe(200,);
      const body = await res.json() as { rig: null; rigStatus: string; manifestAssetId?: string; rigError?: string };
      expect(body.rig,).toBeNull();
      expect(body.rigStatus,).toBe("invalid",);
      expect(body.manifestAssetId,).toBe(manifestAssetId,);
      expect(body.rigError,).toContain("missing",);
    } finally {
      await Bun.write(filePath, original,);
    }
  });

  test("PUT replacement leaves a single effective manifest link", async () => {
    const app = makeApp(db, config, OWNER_USER, "user",);
    const altBuf = Buffer.from(
      JSON.stringify({ ...validManifest(bodyAssetId, headAssetId,), name: "alt-rig", },),
      "utf8",
    );

    const alt = await createAsset({
      database: db,
      uploadDir,
      input: {
        ownerId: OWNER_USER,
        filename: "alt-rig.json",
        mimeType: "application/json",
        assetType: AssetType.Other,
        sizeBytes: altBuf.length,
        buffer: altBuf,
        dedupe: false,
      },
    },);

    const attachFirst = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/rig`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ manifestAssetId, },),
      },),
    );

    expect(attachFirst.status,).toBe(200,);

    const attachAlt = await app.handle(
      new Request(`http://localhost/api/actors/${OWNER}/rig`, {
        method: "PUT",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ manifestAssetId: alt.asset.id, },),
      },),
    );

    expect(attachAlt.status,).toBe(200,);

    const links = await db
      .selectFrom("asset_links",)
      .select(["asset_id",],)
      .where("entity_type", "=", AssetLinkEntity.Actor,)
      .where("entity_id", "=", OWNER,)
      .where("label", "=", "rig_manifest",)
      .where("archived_at", "is", null,)
      .execute();

    expect(links,).toHaveLength(1,);
    expect(links[0]?.asset_id,).toBe(alt.asset.id,);

    const res = await app.handle(new Request(`http://localhost/api/actors/${OWNER}/rig`,),);
    expect(res.status,).toBe(200,);
    const body = await res.json() as { rig: { manifestAssetId: string; manifest: { name?: string } } | null };
    expect(body.rig?.manifestAssetId,).toBe(alt.asset.id,);
    expect(body.rig?.manifest.name,).toBe("alt-rig",);
  });
});
