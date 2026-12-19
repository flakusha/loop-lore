// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { randomUUID, } from "node:crypto";
import { mkdtemp, rm, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";

import { FragmentOperation, FragmentStatus, SceneMode, SceneStatus, } from "../../db/enums-generation";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertScenarioFragments,
  insertScenarios,
  insertScenarioScenes,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import type { ComfyUIOutputFile, ComfyUIOutputKind, } from "../providers/comfyui";
import { settleFragmentOutputs, type SettleOutputClient, } from "./settle-outputs";

// Resource contract: each test owns a fresh in-memory DB and a temp upload
// dir; ids are random per test, fakes are per-test closures, and nothing is
// shared across tests.

describe("settleFragmentOutputs", () => {
  let fixture: TestDb;
  let uploadDir: string;

  beforeEach(async () => {
    fixture = await createTestDb();
    uploadDir = await mkdtemp(join(tmpdir(), "ivss-settle-",),);
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
    await rm(uploadDir, { recursive: true, force: true, },);
  },);

  const okClient: SettleOutputClient = {
    async downloadFile(file,) {
      return Buffer.from(`bytes:${file.filename}`,);
    },
  };

  const videoRefs: Array<{ kind: ComfyUIOutputKind; file: ComfyUIOutputFile }> = [
    { kind: "video", file: { filename: "clip.webm", }, },
    { kind: "other", file: { filename: "h3-state.safetensors", }, },
  ];

  const seedFragment = async () => {
    const db = fixture.db;
    const ownerId = await insertUsers(db, `owner-${randomUUID()}`, "Owner",);
    const worldId = await insertWorlds(db, ownerId, "World",);
    const scenarioId = await insertScenarios(db, worldId, ownerId, "Scenario",);
    const sceneId = await insertScenarioScenes(db, scenarioId, {
      mode: SceneMode.Image,
      status: SceneStatus.Planned,
    },);

    const fragmentId = await insertScenarioFragments(
      db,
      sceneId,
      FragmentOperation.Render,
      "h3-local",
      "sha256:abc",
      { status: FragmentStatus.Queued, },
    );

    return { db, ownerId, worldId, sceneId, fragmentId, };
  };

  const settle = async (
    seeded: Awaited<ReturnType<typeof seedFragment>>,
    overrides: Partial<Parameters<typeof settleFragmentOutputs>[0]> = {},
  ) =>
    settleFragmentOutputs({
      database: seeded.db,
      client: okClient,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      sceneId: seeded.sceneId,
      worldId: seeded.worldId,
      fileKey: `job-${randomUUID()}`,
      refs: videoRefs,
      now: () => 1_700_000_000_000,
      ...overrides,
    },);

  const fragmentRow = async (fragmentId: string,) =>
    fixture.db.selectFrom("scenario_fragments",).selectAll()
      .where("id", "=", fragmentId,).executeTakeFirstOrThrow();

  test("success persists clip and latent and writes both status updates", async () => {
    const seeded = await seedFragment();
    const fileKey = `job-${randomUUID()}`;
    const result = await settle(seeded, { fileKey, },);

    expect(result.asset.filename,).toBe(`${seeded.fragmentId}-${fileKey}.webm`,);
    expect(result.asset.mime_type,).toContain("video",);
    expect(result.latentAssetId,).toBeDefined();

    const fragment = await fragmentRow(seeded.fragmentId,);
    expect(fragment.status,).toBe(FragmentStatus.Completed,);
    expect(fragment.output_asset_id,).toBe(result.asset.id,);
    expect(fragment.latent_asset_id,).toBe(result.latentAssetId ?? null,);

    const scene = await fixture.db.selectFrom("scenario_scenes",).selectAll()
      .where("id", "=", seeded.sceneId,).executeTakeFirstOrThrow();

    expect(scene.status,).toBe(SceneStatus.Ready,);
    expect(scene.generated_asset_id,).toBe(result.asset.id,);

    const links = await fixture.db.selectFrom("asset_links",).selectAll()
      .where("asset_id", "=", result.asset.id,).execute();

    expect(links,).toHaveLength(1,);
    expect(links[0]?.entity_type,).toBe("world",);
    expect(links[0]?.entity_id,).toBe(seeded.worldId,);
    expect(links[0]?.label,).toBe("ivss",);

    const assets = await fixture.db.selectFrom("assets",).selectAll().execute();
    expect(assets,).toHaveLength(2,);
  });

  test("missing latent fails the 502 gate without changing rows", async () => {
    const seeded = await seedFragment();
    const before = await fragmentRow(seeded.fragmentId,);

    try {
      await settle(seeded, { refs: [videoRefs[0]!,], },);
      throw new Error("expected latent gate rejection",);
    } catch (error) {
      expect((error as Error & { status?: number }).message,).toContain("latent_not_captured",);
      expect((error as Error & { status?: number }).status,).toBe(502,);
    }

    const after = await fragmentRow(seeded.fragmentId,);
    expect(after.status,).toBe(before.status,);
    expect(after.output_asset_id,).toBeNull();
    expect(after.updated_at,).toBe(before.updated_at,);
    const scene = await fixture.db.selectFrom("scenario_scenes",).selectAll()
      .where("id", "=", seeded.sceneId,).executeTakeFirstOrThrow();

    expect(scene.status,).toBe(SceneStatus.Planned,);
    expect(await fixture.db.selectFrom("assets",).selectAll().execute(),).toHaveLength(0,);
  });

  test("no video sink throws without changing rows", async () => {
    const seeded = await seedFragment();
    const before = await fragmentRow(seeded.fragmentId,);

    try {
      await settle(seeded, { refs: [videoRefs[1]!,], },);
      throw new Error("expected no-video-sink throw",);
    } catch (error) {
      expect((error as Error).message,).toBe("ComfyUI workflow produced no video output",);
    }

    const after = await fragmentRow(seeded.fragmentId,);
    expect(after.status,).toBe(before.status,);
    expect(after.updated_at,).toBe(before.updated_at,);
    const scene = await fixture.db.selectFrom("scenario_scenes",).selectAll()
      .where("id", "=", seeded.sceneId,).executeTakeFirstOrThrow();

    expect(scene.status,).toBe(SceneStatus.Planned,);
    expect(await fixture.db.selectFrom("assets",).selectAll().execute(),).toHaveLength(0,);
  });

  test("a rejected download rejects without changing rows", async () => {
    const seeded = await seedFragment();
    const before = await fragmentRow(seeded.fragmentId,);

    try {
      await settle(seeded, {
        client: {
          async downloadFile() {
            throw new Error("download blew up",);
          },
        },
      },);

      throw new Error("expected download rejection",);
    } catch (error) {
      expect((error as Error).message,).toBe("download blew up",);
    }

    const after = await fragmentRow(seeded.fragmentId,);
    expect(after.status,).toBe(before.status,);
    expect(after.updated_at,).toBe(before.updated_at,);
    const scene = await fixture.db.selectFrom("scenario_scenes",).selectAll()
      .where("id", "=", seeded.sceneId,).executeTakeFirstOrThrow();

    expect(scene.status,).toBe(SceneStatus.Planned,);
    expect(await fixture.db.selectFrom("assets",).selectAll().execute(),).toHaveLength(0,);
  });
});
