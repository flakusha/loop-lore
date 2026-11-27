// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { randomUUID, } from "node:crypto";
import { mkdir, mkdtemp, rm, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";

import type { Kysely, } from "kysely";
import {
  FragmentOperation,
  FragmentStatus,
  SceneMode,
  SceneStatus,
} from "../../db/enums-generation";
import type { DB, } from "../../db/schema";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import {
  insertScenarioFragments,
  insertScenarios,
  insertScenarioScenes,
  insertScenarioShots,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";
import type { IvssProviderVerdict, IvssRestartProvider, } from "./restart-provider";
import {
  reconcileInterruptedFragments,
  RESTART_INTERRUPTED_REASON,
} from "./restart-reconcile";
import { startIvssFragmentRun, } from "./run-pipeline";

describe("IVSS restart fragment reconciliation", () => {
  let fixture: TestDb;

  beforeEach(async () => {
    fixture = await createTestDb();
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  interface SceneSeed {
    sceneId: string;
    fragments: Array<{ id: string; status: FragmentStatus }>;
  }

  const seedScene = async (
    status: SceneStatus,
  ): Promise<SceneSeed> => {
    const db = fixture.db;
    const ownerId = await insertUsers(db, `owner-${randomUUID()}`, "Owner",);
    const worldId = await insertWorlds(db, ownerId, "World",);
    const scenarioId = await insertScenarios(db, worldId, ownerId, "Scenario",);
    const sceneId = await insertScenarioScenes(db, scenarioId, {
      mode: SceneMode.Image,
      status,
    },);

    return { sceneId, fragments: [], };
  };

  const seedFragment = async (
    scene: SceneSeed,
    status: FragmentStatus,
    error?: string,
  ): Promise<string> => {
    const id = await insertScenarioFragments(
      fixture.db,
      scene.sceneId,
      FragmentOperation.Render,
      "h3-local",
      "sha256:abc",
      {
        status,
        error: error ?? null,
      },
    );

    scene.fragments.push({ id, status, },);
    return id;
  };

  const fragmentRow = async (id: string,) => {
    return await fixture.db.selectFrom("scenario_fragments",).selectAll()
      .where("id", "=", id,).executeTakeFirstOrThrow();
  };

  const sceneRow = async (id: string,) => {
    return await fixture.db.selectFrom("scenario_scenes",).selectAll()
      .where("id", "=", id,).executeTakeFirstOrThrow();
  };

  test("sweeps queued and running fragments to failed and fails their scenes", async () => {
    const now = new Date("2026-01-02T03:04:05.000Z",);
    const sceneA = await seedScene(SceneStatus.Rendering,);
    const queued = await seedFragment(sceneA, FragmentStatus.Queued,);
    const sceneB = await seedScene(SceneStatus.Rendering,);
    const running = await seedFragment(sceneB, FragmentStatus.Running,);
    const planned = await seedFragment(sceneB, FragmentStatus.Planned,);
    const sceneC = await seedScene(SceneStatus.Ready,);
    const completed = await seedFragment(sceneC, FragmentStatus.Completed,);
    const sceneD = await seedScene(SceneStatus.Failed,);
    const failed = await seedFragment(sceneD, FragmentStatus.Failed, "render boom",);

    const summary = await reconcileInterruptedFragments(fixture.db, { now: () => now, },);

    expect(summary,).toEqual({ interrupted: 2, adopted: 0, scenesFailed: 2, },);
    for (const id of [queued, running,]) {
      const row = await fragmentRow(id,);
      expect(row.status,).toBe(FragmentStatus.Failed,);
      expect(row.error,).toBe(RESTART_INTERRUPTED_REASON,);
      expect(row.updated_at,).toBe(now.toISOString(),);
    }

    expect(await fragmentRow(planned,),).toMatchObject({ status: FragmentStatus.Planned, error: null, },);
    expect(await fragmentRow(completed,),).toMatchObject({ status: FragmentStatus.Completed, },);
    expect(await fragmentRow(failed,),).toMatchObject({ status: FragmentStatus.Failed, error: "render boom", },);
    for (const sceneId of [sceneA.sceneId, sceneB.sceneId,]) {
      const row = await sceneRow(sceneId,);
      expect(row.status,).toBe(SceneStatus.Failed,);
      expect(row.updated_at,).toBe(now.toISOString(),);
    }

    expect((await sceneRow(sceneC.sceneId,)).status,).toBe(SceneStatus.Ready,);
    expect((await sceneRow(sceneD.sceneId,)).status,).toBe(SceneStatus.Failed,);
  });

  test("with no in-flight fragments nothing changes", async () => {
    const scene = await seedScene(SceneStatus.Ready,);
    await seedFragment(scene, FragmentStatus.Completed,);
    await seedFragment(scene, FragmentStatus.Planned,);
    const beforeFragments = await fixture.db.selectFrom("scenario_fragments",).selectAll().execute();
    const beforeScenes = await fixture.db.selectFrom("scenario_scenes",).selectAll().execute();

    const summary = await reconcileInterruptedFragments(fixture.db,);

    expect(summary,).toEqual({ interrupted: 0, adopted: 0, scenesFailed: 0, },);
    expect(await fixture.db.selectFrom("scenario_fragments",).selectAll().execute(),).toEqual(beforeFragments,);
    expect(await fixture.db.selectFrom("scenario_scenes",).selectAll().execute(),).toEqual(beforeScenes,);
  });

  test("a second pass is idempotent", async () => {
    const sceneA = await seedScene(SceneStatus.Rendering,);
    await seedFragment(sceneA, FragmentStatus.Queued,);
    const sceneB = await seedScene(SceneStatus.Rendering,);
    await seedFragment(sceneB, FragmentStatus.Running,);
    await reconcileInterruptedFragments(fixture.db,);
    const beforeFragments = await fixture.db.selectFrom("scenario_fragments",).selectAll().execute();
    const beforeScenes = await fixture.db.selectFrom("scenario_scenes",).selectAll().execute();

    const summary = await reconcileInterruptedFragments(fixture.db,);

    expect(summary,).toEqual({ interrupted: 0, adopted: 0, scenesFailed: 0, },);
    expect(await fixture.db.selectFrom("scenario_fragments",).selectAll().execute(),).toEqual(beforeFragments,);
    expect(await fixture.db.selectFrom("scenario_scenes",).selectAll().execute(),).toEqual(beforeScenes,);
  });

  test("swept fragments satisfy the pipeline claim predicate", async () => {
    const scene = await seedScene(SceneStatus.Rendering,);
    const fragmentId = await seedFragment(scene, FragmentStatus.Running,);
    await reconcileInterruptedFragments(fixture.db,);

    const row = await fragmentRow(fragmentId,);
    expect(row.status,).toBe("failed",);
  });

  test("a real pipeline run claims the swept fragment", async () => {
    const scene = await seedScene(SceneStatus.Rendering,);
    const shotId = await insertScenarioShots(fixture.db, scene.sceneId, 1500, "Dusk",);
    const fragmentId = await insertScenarioFragments(
      fixture.db,
      scene.sceneId,
      FragmentOperation.Render,
      "h3-local",
      "sha256:abc",
      {
        shot_id: shotId,
        seed: "9007199254740995",
        status: FragmentStatus.Running,
      },
    );

    await reconcileInterruptedFragments(fixture.db,);

    const uploadDir = `.tmp/ivss-restart-${randomUUID()}`;
    await mkdir(uploadDir, { recursive: true, },);
    try {
      const { client, } = {
        client: {
          async submitWorkflow(): Promise<{ prompt_id: string }> {
            throw new Error("engine down",);
          },
        },
      };

      const handle = await startIvssFragmentRun({
        database: fixture.db,
        uploadDir,
        ownerId: (await fixture.db.selectFrom("users",).select("id",).executeTakeFirstOrThrow()).id,
        fragmentId,
        client: client as never,
        loadWorkflow: async () => ({ "1": { class_type: "SaveVideo", inputs: { prompt: "x", }, }, }),
        dispatch: async (opts,) => {
          await opts.run?.();
        },
      },);

      const result = await handle.done;
      expect(result.ok,).toBe(false,);
      if (result.ok) { throw new Error("expected engine failure",); }
      // Reaching the engine (502 engine down) proves the CAS claim passed;
      // an unclaimed fragment rejects up front with "not runnable".
      expect(result.status,).toBe(502,);
      expect(result.error,).toContain("engine down",);
    } finally {
      await rm(uploadDir, { recursive: true, force: true, },);
    }
  });

  test("storage failure inside the transaction propagates", async () => {
    const failure = new Error("store gone",);
    const stub = {
      selectFrom() {
        const qb: { execute: () => Promise<unknown[]> } & Record<string, unknown> = {
          select: () => qb,
          where: () => qb,
          $if: () => qb,
          execute: async () => [{ id: "f1", scene_id: "s1", provider_job_id: null, },],
        };

        return qb;
      },
      transaction() {
        return {
          async execute<T,>(_cb: (tx: unknown,) => Promise<T>,): Promise<T> {
            throw failure;
          },
        };
      },
    } as unknown as Kysely<DB>;

    await expect(reconcileInterruptedFragments(stub,),).rejects.toThrow("store gone",);
  });

  describe("instance scoping", () => {
    /** Stamp `owner_slug` on a seeded fragment the way a claim-time writer would. */
    async function stampOwner(id: string, ownerSlug: string | null,): Promise<void> {
      await fixture.db.updateTable("scenario_fragments",).set({ owner_slug: ownerSlug, },)
        .where("id", "=", id,).execute();
    }

    test("fails fragments owned by the sweeping instance and ownerless fragments", async () => {
      const sceneA = await seedScene(SceneStatus.Rendering,);
      const own = await seedFragment(sceneA, FragmentStatus.Queued,);
      const orphan = await seedFragment(sceneA, FragmentStatus.Running,);
      await stampOwner(own, "instance-b",);

      const summary = await reconcileInterruptedFragments(fixture.db, { instanceSlug: "instance-b", },);

      expect(summary.interrupted,).toBe(2,);
      expect((await fragmentRow(own,)).status,).toBe(FragmentStatus.Failed,);
      expect((await fragmentRow(orphan,)).status,).toBe(FragmentStatus.Failed,);
    });

    test("leaves a sibling instance's fragments untouched", async () => {
      const scene = await seedScene(SceneStatus.Rendering,);
      const sibling = await seedFragment(scene, FragmentStatus.Running,);
      await stampOwner(sibling, "instance-a",);
      const before = await fragmentRow(sibling,);
      const sceneBefore = await sceneRow(scene.sceneId,);

      const summary = await reconcileInterruptedFragments(fixture.db, { instanceSlug: "instance-b", },);

      expect(summary.interrupted,).toBe(0,);
      expect(summary.scenesFailed,).toBe(0,);
      expect(await fragmentRow(sibling,),).toEqual(before,);
      expect(await sceneRow(scene.sceneId,),).toEqual(sceneBefore,);
    });

    test("with instanceSlug null sweeps ownerless fragments only", async () => {
      const scene = await seedScene(SceneStatus.Rendering,);
      const orphan = await seedFragment(scene, FragmentStatus.Queued,);
      const sibling = await seedFragment(scene, FragmentStatus.Running,);
      await stampOwner(sibling, "instance-a",);

      const summary = await reconcileInterruptedFragments(fixture.db, { instanceSlug: null, },);

      expect(summary.interrupted,).toBe(1,);
      expect((await fragmentRow(orphan,)).status,).toBe(FragmentStatus.Failed,);
      expect((await fragmentRow(sibling,)).status,).toBe(FragmentStatus.Running,);
    });

    /** Drive one pipeline claim against a fragment seeded as `failed`. */
    async function claimThroughPipeline(fragmentId: string,): Promise<void> {
      const uploadDir = `.tmp/ivss-restart-${randomUUID()}`;
      await mkdir(uploadDir, { recursive: true, },);
      try {
        const client = {
          async submitWorkflow(): Promise<{ prompt_id: string }> {
            throw new Error("engine down",);
          },
        };

        const handle = await startIvssFragmentRun({
          database: fixture.db,
          uploadDir,
          ownerId: (await fixture.db.selectFrom("users",).select("id",).executeTakeFirstOrThrow()).id,
          fragmentId,
          client: client as never,
          loadWorkflow: async () => ({ "1": { class_type: "SaveVideo", inputs: { prompt: "x", }, }, }),
          dispatch: async (opts,) => {
            await opts.run?.();
          },
        },);

        await handle.done;
      } finally {
        await rm(uploadDir, { recursive: true, force: true, },);
      }
    }

    test("the pipeline claim stamps the resolved instance slug", async () => {
      const scene = await seedScene(SceneStatus.Rendering,);
      const shotId = await insertScenarioShots(fixture.db, scene.sceneId, 1500, "Dusk",);
      const fragmentId = await insertScenarioFragments(
        fixture.db,
        scene.sceneId,
        FragmentOperation.Render,
        "h3-local",
        "sha256:abc",
        { shot_id: shotId, seed: "9007199254740995", status: FragmentStatus.Failed, },
      );

      const previous = { instance: process.env.LOOP_LORE_INSTANCE, };
      process.env.LOOP_LORE_INSTANCE = "instance-b";
      try {
        await claimThroughPipeline(fragmentId,);
      } finally {
        if (previous.instance === undefined) {
          delete process.env.LOOP_LORE_INSTANCE;
        } else {
          process.env.LOOP_LORE_INSTANCE = previous.instance;
        }
      }

      expect((await fragmentRow(fragmentId,)).owner_slug,).toBe("instance-b",);
    });

    test("the pipeline claim leaves owner_slug NULL when identity is unstable", async () => {
      const scene = await seedScene(SceneStatus.Rendering,);
      const shotId = await insertScenarioShots(fixture.db, scene.sceneId, 1500, "Dusk",);
      const fragmentId = await insertScenarioFragments(
        fixture.db,
        scene.sceneId,
        FragmentOperation.Render,
        "h3-local",
        "sha256:abc",
        { shot_id: shotId, seed: "9007199254740995", status: FragmentStatus.Failed, },
      );

      const previous = { instance: process.env.LOOP_LORE_INSTANCE, port: process.env.PORT, };
      delete process.env.LOOP_LORE_INSTANCE;
      process.env.PORT = "0";
      try {
        await claimThroughPipeline(fragmentId,);
      } finally {
        if (previous.instance === undefined) {
          delete process.env.LOOP_LORE_INSTANCE;
        } else {
          process.env.LOOP_LORE_INSTANCE = previous.instance;
        }

        if (previous.port === undefined) {
          delete process.env.PORT;
        } else {
          process.env.PORT = previous.port;
        }
      }

      expect((await fragmentRow(fragmentId,)).owner_slug,).toBeNull();
    });
  });

  describe("provider adoption", () => {
    let uploadDir: string;

    beforeEach(async () => {
      uploadDir = await mkdtemp(join(tmpdir(), "ivss-adopt-",),);
    },);

    afterEach(async () => {
      await rm(uploadDir, { recursive: true, force: true, },);
    },);

    const doneRefs: IvssProviderVerdict = {
      done: true,
      refs: [
        { kind: "video", file: { filename: "clip.webm", }, },
        { kind: "other", file: { filename: "h3-state.safetensors", }, },
      ],
    };

    const makeProvider = (
      verdict: IvssProviderVerdict | Error,
    ): IvssRestartProvider => ({
      poll: async () => {
        if (verdict instanceof Error) { throw verdict; }
        return verdict;
      },
      downloadFile: async (file,) => Buffer.from(`bytes:${file.filename}`,),
      uploadDir,
    });

    const seedInFlight = async (ownerSlug: string | null,): Promise<{
      fragmentId: string;
      sceneId: string;
      worldId: string;
      ownerId: string;
    }> => {
      const db = fixture.db;
      const ownerId = await insertUsers(db, `owner-${randomUUID()}`, "Owner",);
      const worldId = await insertWorlds(db, ownerId, "World",);
      const scenarioId = await insertScenarios(db, worldId, ownerId, "Scenario",);
      const sceneId = await insertScenarioScenes(db, scenarioId, {
        mode: SceneMode.Image,
        status: SceneStatus.Rendering,
      },);

      const fragmentId = await insertScenarioFragments(
        db,
        sceneId,
        FragmentOperation.Render,
        "h3-local",
        "sha256:abc",
        {
          status: FragmentStatus.Running,
          owner_slug: ownerSlug,
          provider_job_id: `prompt-${randomUUID()}`,
        },
      );

      return { fragmentId, sceneId, worldId, ownerId, };
    };

    test("a finished verdict is adopted with assets, links and status updates", async () => {
      const { db, } = { db: fixture.db, };
      const seeded = await seedInFlight("instance-b",);

      const summary = await reconcileInterruptedFragments(db, {
        instanceSlug: "instance-b",
        provider: makeProvider(doneRefs,),
      },);

      expect(summary,).toEqual({ interrupted: 0, adopted: 1, scenesFailed: 0, },);
      const fragment = await fixture.db.selectFrom("scenario_fragments",).selectAll()
        .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

      expect(fragment.status,).toBe(FragmentStatus.Completed,);
      expect(fragment.output_asset_id,).not.toBeNull();
      expect(fragment.latent_asset_id,).not.toBeNull();

      const scene = await fixture.db.selectFrom("scenario_scenes",).selectAll()
        .where("id", "=", seeded.sceneId,).executeTakeFirstOrThrow();

      expect(scene.status,).toBe(SceneStatus.Ready,);
      expect(scene.generated_asset_id,).toBe(fragment.output_asset_id,);

      const assets = await fixture.db.selectFrom("assets",).selectAll().execute();
      expect(assets,).toHaveLength(2,);
      for (const asset of assets) {
        expect(asset.owner_id,).toBe(seeded.ownerId,);
      }

      const links = await fixture.db.selectFrom("asset_links",).selectAll().execute();
      expect(links,).toHaveLength(1,);
      expect(links[0]?.entity_type,).toBe("world",);
      expect(links[0]?.entity_id,).toBe(seeded.worldId,);
      expect(links[0]?.asset_id,).toBe(fragment.output_asset_id ?? "",);
    });

    test("an unfinished verdict fails the fragment as today", async () => {
      const seeded = await seedInFlight("instance-b",);

      const summary = await reconcileInterruptedFragments(fixture.db, {
        instanceSlug: "instance-b",
        provider: makeProvider({ done: false, },),
      },);

      expect(summary,).toEqual({ interrupted: 1, adopted: 0, scenesFailed: 1, },);
      const fragment = await fixture.db.selectFrom("scenario_fragments",).selectAll()
        .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

      expect(fragment.status,).toBe(FragmentStatus.Failed,);
      expect(fragment.error,).toBe(RESTART_INTERRUPTED_REASON,);
    });

    test("a rejecting poll fails the fragment and does not adopt", async () => {
      const seeded = await seedInFlight("instance-b",);

      const summary = await reconcileInterruptedFragments(fixture.db, {
        instanceSlug: "instance-b",
        provider: makeProvider(new Error("comfyui unreachable",),),
      },);

      expect(summary,).toEqual({ interrupted: 1, adopted: 0, scenesFailed: 1, },);
      const fragment = await fixture.db.selectFrom("scenario_fragments",).selectAll()
        .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

      expect(fragment.status,).toBe(FragmentStatus.Failed,);
      expect(await fixture.db.selectFrom("assets",).selectAll().execute(),).toHaveLength(0,);
    });

    test("without a seam every in-flight fragment is failed", async () => {
      const seeded = await seedInFlight("instance-b",);

      const summary = await reconcileInterruptedFragments(fixture.db, {
        instanceSlug: "instance-b",
      },);

      expect(summary,).toEqual({ interrupted: 1, adopted: 0, scenesFailed: 1, },);
      const fragment = await fixture.db.selectFrom("scenario_fragments",).selectAll()
        .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

      expect(fragment.status,).toBe(FragmentStatus.Failed,);
    });

    test("a fragment without a provider job id is failed even with a seam", async () => {
      const db = fixture.db;
      const ownerId = await insertUsers(db, `owner-${randomUUID()}`, "Owner",);
      const worldId = await insertWorlds(db, ownerId, "World",);
      const scenarioId = await insertScenarios(db, worldId, ownerId, "Scenario",);
      const sceneId = await insertScenarioScenes(db, scenarioId, {
        mode: SceneMode.Image,
        status: SceneStatus.Rendering,
      },);

      const fragmentId = await insertScenarioFragments(
        db,
        sceneId,
        FragmentOperation.Render,
        "h3-local",
        "sha256:abc",
        { status: FragmentStatus.Running, owner_slug: "instance-b", },
      );

      const summary = await reconcileInterruptedFragments(db, {
        instanceSlug: "instance-b",
        provider: makeProvider(doneRefs,),
      },);

      expect(summary,).toEqual({ interrupted: 1, adopted: 0, scenesFailed: 1, },);
      const fragment = await fixture.db.selectFrom("scenario_fragments",).selectAll()
        .where("id", "=", fragmentId,).executeTakeFirstOrThrow();

      expect(fragment.status,).toBe(FragmentStatus.Failed,);
      expect(await fixture.db.selectFrom("assets",).selectAll().execute(),).toHaveLength(0,);
    });

    test("a settling failure joins the failure batch without asset rows", async () => {
      const seeded = await seedInFlight("instance-b",);
      // No latent in the refs → settleFragmentOutputs raises the 502 gate.
      const clipOnly: IvssProviderVerdict = {
        done: true,
        refs: [{ kind: "video", file: { filename: "clip.webm", }, },],
      };

      const summary = await reconcileInterruptedFragments(fixture.db, {
        instanceSlug: "instance-b",
        provider: makeProvider(clipOnly,),
      },);

      expect(summary,).toEqual({ interrupted: 1, adopted: 0, scenesFailed: 1, },);
      const fragment = await fixture.db.selectFrom("scenario_fragments",).selectAll()
        .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

      expect(fragment.status,).toBe(FragmentStatus.Failed,);
      expect(await fixture.db.selectFrom("assets",).selectAll().execute(),).toHaveLength(0,);
    });

    test("a sibling-owned fragment with a provider job id is untouched", async () => {
      const seeded = await seedInFlight("instance-a",);
      const before = await fixture.db.selectFrom("scenario_fragments",).selectAll()
        .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

      const summary = await reconcileInterruptedFragments(fixture.db, {
        instanceSlug: "instance-b",
        provider: makeProvider(doneRefs,),
      },);

      expect(summary,).toEqual({ interrupted: 0, adopted: 0, scenesFailed: 0, },);
      expect(
        await fixture.db.selectFrom("scenario_fragments",).selectAll()
          .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow(),
      ).toEqual(before,);

      expect(await fixture.db.selectFrom("assets",).selectAll().execute(),).toHaveLength(0,);
    });
  });
});
