// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for rig manifest attach/get/detach service.
 *
 * Resource contract (parallel-safe): owns its own :memory: SQLite DB and a
 * repo-local temp upload dir under .tmp, both released in afterAll. No fixed
 * paths, no ports, no process-global state.
 */

import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { mkdirSync, mkdtempSync, rmSync, } from "node:fs";
import { join, } from "node:path";
import { createAsset, } from "../../../assets/service";
import { AssetType, } from "../../../db/enums-content";
import type { DB, } from "../../../db/schema";
import { createTestDb, destroyTestDb, } from "../../../test-utils/create-test-db";
import { createTestActors, } from "../test-helpers";
import { attachRigManifest, detachRigManifest, getAttachedRigManifest, getAttachedRigStatus, } from "./service";

const VALID_MANIFEST = {
  version: "rig-manifest/v1",
  name: "test-rig",
  baseSize: { w: 512, h: 512, },
  parts: [
    { id: "body", assetId: "part-body", z: 0, x: 0, y: 0, anchorX: 0.5, anchorY: 1, enabled: true, },
    { id: "head", assetId: "part-head", z: 10, x: 10, y: -20, anchorX: 0.5, anchorY: 0.9, },
  ],
  poses: { idle: { enabled: { body: true, head: true, }, }, },
  expressions: { happy: { head: { assetId: "part-head-happy", }, }, },
};

async function makeManifestAsset(
  db: Kysely<DB>,
  uploadDir: string,
  ownerId: string,
  content: unknown,
  filename: string,
) {
  const buf = Buffer.from(JSON.stringify(content,), "utf8",);
  const created = await createAsset({
    database: db,
    uploadDir,
    input: {
      ownerId,
      filename,
      mimeType: "application/json",
      assetType: AssetType.Other,
      sizeBytes: buf.length,
      buffer: buf,
      dedupe: false,
    },
  },);

  return created.asset;
}

describe("rig manifest service", () => {
  let db: Kysely<DB>;
  let sqlite: Database;
  let uploadDir: string;
  let actorId: string;
  let ownerId: string;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    const scratchRoot = join(process.cwd(), ".tmp",);
    mkdirSync(scratchRoot, { recursive: true, },);
    uploadDir = mkdtempSync(join(scratchRoot, "rig-svc-test-",),);

    const actors = await createTestActors(db, "rig-actor-001",);
    actorId = actors.actorId;
    ownerId = actors.userId;
  },);

  afterAll(async () => {
    await destroyTestDb({ db, sqlite, },);
    rmSync(uploadDir, { recursive: true, force: true, },);
  },);

  test("attach stores link and get returns manifest", async () => {
    const asset = await makeManifestAsset(db, uploadDir, ownerId, VALID_MANIFEST, "rig-good.json",);

    const attached = await attachRigManifest(db, actorId, asset, uploadDir,);
    expect(attached.ok,).toBe(true,);
    if (!attached.ok) { throw new Error(attached.error.message,); }
    expect(attached.value.manifestAssetId,).toBe(asset.id,);
    expect(attached.value.manifest.version,).toBe("rig-manifest/v1",);
    expect(attached.value.manifest.name,).toBe("test-rig",);
    expect(attached.value.manifest.parts,).toHaveLength(2,);

    const got = await getAttachedRigManifest(db, actorId, uploadDir,);
    expect(got,).not.toBeNull();
    expect(got?.manifestAssetId,).toBe(asset.id,);
    expect(got?.manifest.parts[0]?.id,).toBe("body",);
  });

  test("attach rejects encrypted manifest (unsupported_asset)", async () => {
    const asset = await makeManifestAsset(
      db,
      uploadDir,
      ownerId,
      VALID_MANIFEST,
      "rig-encrypted.json",
    );

    const encrypted = { ...asset, encryption_tier: "tier2", encrypted_key_id: "k1", };

    const result = await attachRigManifest(db, actorId, encrypted as typeof asset, uploadDir,);
    expect(result.ok,).toBe(false,);
    if (result.ok) { throw new Error("expected failure",); }
    expect(result.error.code,).toBe("unsupported_asset",);
  });

  test("attach rejects invalid manifest JSON/content", async () => {
    const badJson = await makeManifestAsset(db, uploadDir, ownerId, "not-json-shape", "rig-bad-json.json",);
    // overwrite file with invalid JSON text
    const badJsonRow = await db
      .selectFrom("assets",)
      .select(["storage_path",],)
      .where("id", "=", badJson.id,)
      .executeTakeFirstOrThrow();

    await Bun.write(join(uploadDir, badJsonRow.storage_path,), "{not-json",);

    const badJsonResult = await attachRigManifest(db, actorId, badJson, uploadDir,);
    expect(badJsonResult.ok,).toBe(false,);
    if (badJsonResult.ok) { throw new Error("expected failure",); }
    expect(badJsonResult.error.code,).toBe("invalid_manifest",);
    expect(badJsonResult.error.message,).toContain("not valid JSON",);

    const badContent = await makeManifestAsset(
      db,
      uploadDir,
      ownerId,
      { version: "rig-manifest/v2", parts: [], },
      "rig-bad-content.json",
    );

    const badContentResult = await attachRigManifest(db, actorId, badContent, uploadDir,);
    expect(badContentResult.ok,).toBe(false,);
    if (badContentResult.ok) { throw new Error("expected failure",); }
    expect(badContentResult.error.code,).toBe("invalid_manifest",);
  });

  test("get returns null when manifest file missing/invalid (fail-safe)", async () => {
    const asset = await makeManifestAsset(
      db,
      uploadDir,
      ownerId,
      { ...VALID_MANIFEST, name: "fragile", },
      "rig-fragile.json",
    );

    const attached = await attachRigManifest(db, actorId, asset, uploadDir,);
    expect(attached.ok,).toBe(true,);

    const row = await db
      .selectFrom("assets",)
      .select(["storage_path",],)
      .where("id", "=", asset.id,)
      .executeTakeFirstOrThrow();

    const filePath = join(uploadDir, row.storage_path,);
    const original = await Bun.file(filePath,).text();

    await Bun.write(filePath, "{broken",);
    expect(await getAttachedRigManifest(db, actorId, uploadDir,),).toBeNull();

    rmSync(filePath, { force: true, },);
    expect(await getAttachedRigManifest(db, actorId, uploadDir,),).toBeNull();

    // restore so we don't leave a missing-file asset behind in shared state
    await Bun.write(filePath, original,);
  });

  test("status reports invalid manifest with reason and manifestAssetId", async () => {
    const actor = await createTestActors(db, "rig-actor-invalid-status",);
    const asset = await makeManifestAsset(
      db,
      uploadDir,
      actor.userId,
      { ...VALID_MANIFEST, name: "broken-status", },
      "rig-broken-status.json",
    );

    const attached = await attachRigManifest(db, actor.actorId, asset, uploadDir,);
    expect(attached.ok,).toBe(true,);

    const row = await db
      .selectFrom("assets",)
      .select(["storage_path",],)
      .where("id", "=", asset.id,)
      .executeTakeFirstOrThrow();

    const filePath = join(uploadDir, row.storage_path,);
    const original = await Bun.file(filePath,).text();

    await Bun.write(filePath, "{broken",);
    const invalidJson = await getAttachedRigStatus(db, actor.actorId, uploadDir,);
    expect(invalidJson,).toEqual({
      status: "invalid",
      rig: null,
      manifestAssetId: asset.id,
      error: "Manifest asset is not valid JSON",
    },);

    await Bun.write(filePath, JSON.stringify({ version: "rig-manifest/v2", parts: [], },),);
    const invalidSchema = await getAttachedRigStatus(db, actor.actorId, uploadDir,);
    expect(invalidSchema.status,).toBe("invalid",);
    if (invalidSchema.status !== "invalid") { throw new Error("expected invalid",); }
    expect(invalidSchema.manifestAssetId,).toBe(asset.id,);
    expect(invalidSchema.error,).toContain("version",);

    rmSync(filePath, { force: true, },);
    const missingFile = await getAttachedRigStatus(db, actor.actorId, uploadDir,);
    expect(missingFile,).toEqual({
      status: "invalid",
      rig: null,
      manifestAssetId: asset.id,
      error: "Manifest asset file is missing",
    },);

    await Bun.write(filePath, original,);
  });

  test("status reports missing when no rig attached", async () => {
    const actor = await createTestActors(db, "rig-actor-missing-status",);
    expect(await getAttachedRigStatus(db, actor.actorId, uploadDir,),).toEqual({
      status: "missing",
      rig: null,
    },);
  });

  test("detach removes link / returns false when absent", async () => {
    const actor = await createTestActors(db, "rig-actor-detach",);
    expect(await detachRigManifest(db, actor.actorId,),).toBe(false,);

    const asset = await makeManifestAsset(
      db,
      uploadDir,
      actor.userId,
      VALID_MANIFEST,
      "rig-detach.json",
    );

    const attached = await attachRigManifest(db, actor.actorId, asset, uploadDir,);
    expect(attached.ok,).toBe(true,);

    expect(await detachRigManifest(db, actor.actorId,),).toBe(true,);
    expect(await getAttachedRigManifest(db, actor.actorId, uploadDir,),).toBeNull();
    expect(await detachRigManifest(db, actor.actorId,),).toBe(false,);
  });

  test("attach replaces previous rig link for actor (single effective)", async () => {
    const actor = await createTestActors(db, "rig-actor-replace",);
    const first = await makeManifestAsset(
      db,
      uploadDir,
      actor.userId,
      { ...VALID_MANIFEST, name: "first", },
      "rig-first.json",
    );

    const second = await makeManifestAsset(
      db,
      uploadDir,
      actor.userId,
      { ...VALID_MANIFEST, name: "second", },
      "rig-second.json",
    );

    const firstAttach = await attachRigManifest(db, actor.actorId, first, uploadDir,);
    expect(firstAttach.ok,).toBe(true,);
    const secondAttach = await attachRigManifest(db, actor.actorId, second, uploadDir,);
    expect(secondAttach.ok,).toBe(true,);

    const links = await db
      .selectFrom("asset_links",)
      .select(["asset_id",],)
      .where("entity_type", "=", "actor",)
      .where("entity_id", "=", actor.actorId,)
      .where("label", "=", "rig_manifest",)
      .where("archived_at", "is", null,)
      .execute();

    expect(links,).toHaveLength(1,);
    expect(links[0]?.asset_id,).toBe(second.id,);

    const got = await getAttachedRigManifest(db, actor.actorId, uploadDir,);
    expect(got?.manifestAssetId,).toBe(second.id,);
    expect(got?.manifest.name,).toBe("second",);
  });
});
