// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { randomUUID, } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";

import { AssetType, } from "../../db/enums";
import {
  FragmentOperation,
  FragmentStatus,
  ReferenceLane,
  ReferenceScope,
  SceneMode,
  SceneStatus,
} from "../../db/enums-generation";
import { getLogger, type Logger, setGlobalLogger, } from "../../logger";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { clearCachedDiscovery, } from "../discovery-cache";
import type { ComfyUINodeInfo, ComfyUIOutputFile, ComfyUIOutputKind, ComfyUIWorkflow, } from "../providers/comfyui";
import { cancelVideoJob, failVideoJob, getVideoJob, listVideoJobs, } from "../video-jobs";
import { uploadIvssReferences, } from "./reference-upload";
import {
  HonkboxVideoOffloadError,
  type IvssComfyClient,
  type IvssHonkboxOffload,
  type IvssRunDispatch,
  type IvssWorkflowLoader,
  startIvssFragmentRun,
  stubHonkboxVideoOffload,
} from "./run-pipeline";

import {
  insertAssets,
  insertScenarioFragments,
  insertScenarioReferences,
  insertScenarios,
  insertScenarioScenes,
  insertScenarioShots,
  insertUsers,
  insertWorlds,
} from "../../test-utils/insert-helpers";

const BIG_SEED = "9007199254740995";

// Resource contract: each test owns a fresh in-memory DB, temp upload dir,
// stub ComfyUI client and random ids; no test reads another test's job/asset.

describe("IVSS ComfyUI run pipeline", () => {
  let fixture: TestDb;
  let uploadDir: string;

  beforeEach(async () => {
    clearCachedDiscovery("ivss:node-versions:",);
    fixture = await createTestDb();
    uploadDir = await mkdtemp(join(tmpdir(), "ivss-run-",),);
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
    await rm(uploadDir, { recursive: true, force: true, },);
  },);

  interface StubCalls {
    submitted: ComfyUIWorkflow[];
    waited: string[];
    downloaded: ComfyUIOutputFile[];
    cancelled: string[];
    uploaded: string[];
    masks: Array<{ filename: string; original: string }>;
  }

  const makeClient = (overrides: Partial<IvssComfyClient> = {},) => {
    const calls: StubCalls = {
      submitted: [],
      waited: [],
      downloaded: [],
      cancelled: [],
      uploaded: [],
      masks: [],
    };

    const base: IvssComfyClient = {
      async submitWorkflow(workflow,) {
        calls.submitted.push(workflow,);
        return { prompt_id: `prompt-${calls.submitted.length}`, };
      },
      async waitForFiles(promptId,) {
        calls.waited.push(promptId,);
        return [
          { kind: "video", file: { filename: "clip.webm", }, },
          { kind: "other", file: { filename: "h3-state.safetensors", }, },
        ];
      },
      async downloadFile(file,) {
        calls.downloaded.push(file,);
        return Buffer.from(`bytes:${file.filename}`,);
      },
      async cancelExecution(promptId,) {
        calls.cancelled.push(promptId ?? "",);
      },
      async uploadImage(_buffer, filename,) {
        calls.uploaded.push(filename,);
        return `comfy-${filename}`;
      },
      async uploadMask(_buffer, filename, originalRef,) {
        calls.masks.push({ filename, original: originalRef.filename, },);
        return `comfy-${filename}`;
      },
    };

    return { client: { ...base, ...overrides, }, calls, };
  };

  const makeLoader =
    (loaded: Array<{ name: string; vars: Record<string, string | number | boolean> }>,): IvssWorkflowLoader =>
    async (name, vars,) => {
      loaded.push({ name, vars, },);
      return { "1": { class_type: "SaveVideo", inputs: { prompt: vars.prompt, }, }, };
    };

  const immediateDispatch: IvssRunDispatch = async (opts,) => {
    await opts.run?.();
  };

  const seedScene = async () => {
    const db = fixture.db;
    const ownerId = await insertUsers(db, `owner-${randomUUID()}`, "Owner",);
    const worldId = await insertWorlds(db, ownerId, "World",);
    const scenarioId = await insertScenarios(db, worldId, ownerId, "Scenario",);
    const sceneId = await insertScenarioScenes(db, scenarioId, {
      mode: SceneMode.Image,
      seed: BIG_SEED,
      status: SceneStatus.Planned,
    },);

    const shotId = await insertScenarioShots(db, sceneId, 1500, "Dusk",);
    const fragmentId = await insertScenarioFragments(db, sceneId, FragmentOperation.Render, "h3-local", "sha256:abc", {
      shot_id: shotId,
      seed: BIG_SEED,
      status: FragmentStatus.Planned,
    },);

    return { db, ownerId, scenarioId, worldId, sceneId, fragmentId, };
  };

  const seedReferenceAsset = async (ownerId: string, filename: string,) => {
    const id = `ref-asset-${randomUUID()}`;
    const storagePath = `refs/${id}.png`;
    await mkdir(join(uploadDir, "refs",), { recursive: true, },);
    await writeFile(join(uploadDir, storagePath,), Buffer.from(`bytes:${id}`,),);
    return insertAssets(fixture.db, ownerId, filename, "image/png", AssetType.Image, 12, storagePath, {
      id,
    },);
  };

  test("stubbed ComfyUI run persists the clip", async () => {
    const seeded = await seedScene();
    const { db, ownerId, worldId, sceneId, fragmentId, } = seeded;
    const { client, calls, } = makeClient();
    const loaded: Array<{ name: string; vars: Record<string, string | number | boolean> }> = [];
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve,) => {
      release = resolve;
    },);

    let dispatched = 0;
    const gatedDispatch: IvssRunDispatch = async (opts,) => {
      dispatched += 1;
      await gate;
      await opts.run?.();
    };

    const handle = await startIvssFragmentRun({
      database: db,
      uploadDir,
      ownerId,
      fragmentId,
      client,
      loadWorkflow: makeLoader(loaded,),
      dispatch: gatedDispatch,
      now: () => 1_700_000_000_000,
    },);

    expect(getVideoJob(handle.jobId,)?.status,).toBe("pending",);
    expect(listVideoJobs(ownerId,).some((job,) => job.id === handle.jobId),).toBe(true,);
    release?.();
    const result = await handle.done;
    if (!result.ok) { throw new Error(result.error,); }
    expect(dispatched,).toBe(1,);
    expect(calls.submitted,).toHaveLength(1,);
    expect(calls.waited,).toEqual(["prompt-1",],);
    expect(loaded[0]?.name,).toBe("h3-local",);
    expect(loaded[0]?.vars.seed,).toBe(BIG_SEED,);
    expect(String(loaded[0]?.vars.timeline_data,),).toContain("Dusk",);
    const fragment = await db.selectFrom("scenario_fragments",).selectAll()
      .where("id", "=", fragmentId,).executeTakeFirstOrThrow();

    expect(fragment.status,).toBe(FragmentStatus.Completed,);
    expect(fragment.seed,).toBe(BIG_SEED,);
    expect(fragment.output_asset_id,).toBe(result.assetId,);
    expect(fragment.latent_asset_id ?? null,).toBe(result.latentAssetId ?? null,);
    expect(fragment.output_asset_id,).not.toBe(fragment.latent_asset_id,);
    expect(fragment.prompt_snapshot,).toContain("[Shot 1]",);
    const scene = await db.selectFrom("scenario_scenes",).selectAll()
      .where("id", "=", sceneId,).executeTakeFirstOrThrow();

    expect(scene.status,).toBe(SceneStatus.Ready,);
    expect(scene.generated_asset_id,).toBe(result.assetId,);
    const links = await db.selectFrom("asset_links",).selectAll()
      .where("asset_id", "=", result.assetId,).execute();

    expect(links.some((link,) => link.entity_type === "world" && link.entity_id === worldId),).toBe(true,);
    const doneJob = getVideoJob(handle.jobId,);
    expect(doneJob?.status,).toBe("done",);
    expect(doneJob?.asset?.mimeType,).toBe(result.mimeType,);
    expect(doneJob?.asset?.filename,).toBe(result.filename,);
  });

  test("cancel before submit marks the fragment cancelled", async () => {
    const seeded = await seedScene();
    const { client, calls, } = makeClient();
    let release: (() => void) | undefined;
    const gate = new Promise<void>((resolve,) => {
      release = resolve;
    },);

    const gatedDispatch: IvssRunDispatch = async (opts,) => {
      await gate;
      await opts.run?.();
    };

    const handle = await startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: makeLoader([],),
      dispatch: gatedDispatch,
    },);

    await handle.cancel();
    release?.();
    const result = await handle.done;
    expect(result.ok,).toBe(false,);
    if (result.ok) { throw new Error("expected cancellation",); }
    expect(result.status,).toBe(499,);
    expect(calls.submitted,).toHaveLength(0,);
    expect(calls.cancelled,).toHaveLength(0,);
    const fragment = await seeded.db.selectFrom("scenario_fragments",).select("status",)
      .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

    expect(fragment.status,).toBe(FragmentStatus.Cancelled,);
    expect(getVideoJob(handle.jobId,)?.status,).toBe("failed",);
    // The HTTP cancel route reaches this same live closure via the job store.
    expect(getVideoJob(handle.jobId,)?.cancel,).toBe(handle.cancel,);
    expect(cancelVideoJob(handle.jobId, seeded.ownerId,),).toBe(false,);
  });

  test("a claimed fragment cannot be submitted twice", async () => {
    const seeded = await seedScene();
    await seeded.db.updateTable("scenario_fragments",).set({ status: FragmentStatus.Completed, },)
      .where("id", "=", seeded.fragmentId,).execute();

    const { client, } = makeClient();
    await expect(startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: makeLoader([],),
      dispatch: immediateDispatch,
    },),).rejects.toThrow("not runnable",);
  });

  test("engine failure marks the fragment and job failed", async () => {
    const seeded = await seedScene();
    const { client, } = makeClient({
      async submitWorkflow() {
        throw new Error("engine down",);
      },
    },);

    const handle = await startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: makeLoader([],),
      dispatch: immediateDispatch,
    },);

    const result = await handle.done;
    expect(result.ok,).toBe(false,);
    if (result.ok) { throw new Error("expected engine failure",); }
    expect(result.status,).toBe(502,);
    expect(result.error,).toContain("engine down",);
    const fragment = await seeded.db.selectFrom("scenario_fragments",).selectAll()
      .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

    expect(fragment.status,).toBe(FragmentStatus.Failed,);
    expect(fragment.error,).toContain("engine down",);
    const scene = await seeded.db.selectFrom("scenario_scenes",).select("status",)
      .where("id", "=", seeded.sceneId,).executeTakeFirstOrThrow();

    expect(scene.status,).toBe(SceneStatus.Failed,);
    expect(getVideoJob(handle.jobId,)?.status,).toBe("failed",);
  });

  const PLAIN_FRAGMENT_GRAPH: ComfyUIWorkflow = {
    "1": { class_type: "SaveVideo", inputs: { prompt: "{{prompt}}", }, },
  };

  test("run without a captured latent fails loudly instead of a silent null", async () => {
    const seeded = await seedScene();
    // H2 shape: the run completes (video only) with no files-bucket latent
    // package — the state every currently expressible H3 fragment graph lands
    // in, since no installed node emits one. Unconditional gate: scenario
    // fragments pin only workflow_id/hash, so there is no opt-out column.
    const { client, } = makeClient({
      async waitForFiles() {
        return [{ kind: "video", file: { filename: "clip.webm", }, },];
      },
    },);

    const handle = await startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: async () => PLAIN_FRAGMENT_GRAPH,
      dispatch: immediateDispatch,
    },);

    const result = await handle.done;
    expect(result.ok,).toBe(false,);
    if (result.ok) { throw new Error("expected latent failure",); }
    expect(result.status,).toBe(502,);
    expect(result.error,).toContain("latent_not_captured",);
    expect(result.error,).toContain("GET /view",);
    const fragment = await seeded.db.selectFrom("scenario_fragments",).selectAll()
      .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

    expect(fragment.status,).toBe(FragmentStatus.Failed,);
    expect(fragment.error,).toContain("latent_not_captured",);
    expect(fragment.latent_asset_id,).toBeNull();
    expect(getVideoJob(handle.jobId,)?.status,).toBe("failed",);
  });

  test("run with a files-bucket latent package completes", async () => {
    const seeded = await seedScene();
    const { client, calls, } = makeClient({
      async waitForFiles() {
        return [
          { kind: "video", file: { filename: "clip.webm", }, },
          { kind: "other", file: { filename: "h3-state.safetensors", }, },
        ];
      },
    },);

    const handle = await startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: async () => PLAIN_FRAGMENT_GRAPH,
      dispatch: immediateDispatch,
    },);

    const result = await handle.done;
    expect(result.ok,).toBe(true,);
    if (!result.ok) { throw new Error(result.error,); }
    expect(result.latentAssetId,).toBeTruthy();
    expect(calls.downloaded.map((file,) => file.filename),).toEqual(["clip.webm", "h3-state.safetensors",],);
    const fragment = await seeded.db.selectFrom("scenario_fragments",).selectAll()
      .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

    expect(fragment.status,).toBe(FragmentStatus.Completed,);
    expect(fragment.latent_asset_id,).toBe(result.latentAssetId ?? null,);
  });

  test("cancel after settle leaves the fragment Completed", async () => {
    const seeded = await seedScene();
    const { client, calls, } = makeClient();
    const handle = await startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: async () => PLAIN_FRAGMENT_GRAPH,
      dispatch: immediateDispatch,
    },);

    const result = await handle.done;
    expect(result.ok,).toBe(true,);

    // The HTTP cancel raced the successful settle: the fragment keeps its
    // Completed status and attached assets, and is not flipped to Cancelled.
    await handle.cancel();
    expect(calls.cancelled,).toEqual(["prompt-1",],);
    const fragment = await seeded.db.selectFrom("scenario_fragments",).selectAll()
      .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

    expect(fragment.status,).toBe(FragmentStatus.Completed,);
    expect(fragment.output_asset_id,).toBeTruthy();
    expect(fragment.error,).toBeNull();
  });

  test("cancel flips a stale Running fragment even when the job is already terminal", async () => {
    const seeded = await seedScene();
    let release: (() => void) | undefined;
    let resolveEntered: (() => void) | undefined;
    const waitForFilesEntered = new Promise<void>((resolve,) => {
      resolveEntered = resolve;
    },);

    const gate = new Promise<void>((resolve,) => {
      release = resolve;
    },);

    const { client, } = makeClient({
      async waitForFiles(_promptId,) {
        resolveEntered?.();
        await gate;
        return [{ kind: "video", file: { filename: "clip.webm", }, },];
      },
    },);

    const handle = await startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: async () => PLAIN_FRAGMENT_GRAPH,
      dispatch: immediateDispatch,
    },);

    await waitForFilesEntered;

    // The video job reaches a terminal state through a path that never wrote
    // the fragment row (the divergent job-store hole); the fragment is still
    // Running when the cancel arrives.
    failVideoJob(handle.jobId, "external failure", 502,);
    await handle.cancel();

    // The cancel itself — not run()'s unwind — flips the stale Running row.
    const flipped = await seeded.db.selectFrom("scenario_fragments",).select("status",)
      .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

    expect(flipped.status,).toBe(FragmentStatus.Cancelled,);

    release?.();
    const result = await handle.done;
    expect(result.ok,).toBe(false,);
    const fragment = await seeded.db.selectFrom("scenario_fragments",).select("status",)
      .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

    expect(fragment.status,).toBe(FragmentStatus.Cancelled,);
    expect(getVideoJob(handle.jobId,)?.status,).toBe("failed",);
  });

  test("package_path-derived descriptor captures the latent (option b)", async () => {
    const seeded = await seedScene();
    // Option (b): the poll side maps the MiniMaxH3LQPackageSave package_path
    // string output (absolute package-dir path under output/) into a /view
    // descriptor; the pipeline downloads it like any files-bucket latent.
    const { client, calls, } = makeClient({
      async waitForFiles() {
        return [
          { kind: "video", file: { filename: "clip.webm", }, },
          {
            kind: "other",
            file: {
              filename: "latent.safetensors",
              subfolder: "h3_lq_stash/proj/shot1",
              type: "output",
            },
          },
        ];
      },
    },);

    const handle = await startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: async () => PLAIN_FRAGMENT_GRAPH,
      dispatch: immediateDispatch,
    },);

    const result = await handle.done;
    expect(result.ok,).toBe(true,);
    if (!result.ok) { throw new Error(result.error,); }
    expect(result.latentAssetId,).toBeTruthy();
    expect(calls.downloaded,).toEqual([
      { filename: "clip.webm", },
      {
        filename: "latent.safetensors",
        subfolder: "h3_lq_stash/proj/shot1",
        type: "output",
      },
    ],);

    const fragment = await seeded.db.selectFrom("scenario_fragments",).selectAll()
      .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

    expect(fragment.status,).toBe(FragmentStatus.Completed,);
    expect(fragment.latent_asset_id,).toBe(result.latentAssetId ?? null,);
  });

  test("uploads scenario, scene and shot references before submit", async () => {
    const seeded = await seedScene();
    const shot = await seeded.db.selectFrom("scenario_shots",).select("id",)
      .where("scene_id", "=", seeded.sceneId,).executeTakeFirstOrThrow();

    const assetId = await seedReferenceAsset(seeded.ownerId, "ref.png",);

    await insertScenarioReferences(seeded.db, seeded.scenarioId, ReferenceLane.Image, assetId, {
      role: "identity",
      sort_order: 0,
    },);

    await insertScenarioReferences(seeded.db, seeded.scenarioId, ReferenceLane.Video, assetId, {
      scope: ReferenceScope.Scene,
      scene_id: seeded.sceneId,
      sort_order: 1,
      trim_out_ms: 2000,
    },);

    await insertScenarioReferences(seeded.db, seeded.scenarioId, ReferenceLane.Audio, assetId, {
      scope: ReferenceScope.Shot,
      scene_id: seeded.sceneId,
      shot_id: shot.id,
      sort_order: 2,
    },);

    const { client, calls, } = makeClient();
    const loaded: Array<{ name: string; vars: Record<string, string | number | boolean> }> = [];
    const handle = await startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: makeLoader(loaded,),
      dispatch: immediateDispatch,
    },);

    const result = await handle.done;
    expect(result.ok,).toBe(true,);
    expect(calls.uploaded,).toHaveLength(3,);
    expect(calls.masks,).toHaveLength(0,);
    const slots = JSON.parse(String(loaded[0]?.vars.reference_slots,),) as Array<{ lane: string }>;
    expect(slots.map((slot,) => slot.lane),).toEqual(["image", "video", "audio",],);

    const direct = await uploadIvssReferences({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      scenarioId: seeded.scenarioId,
      sceneId: seeded.sceneId,
      shotId: shot.id,
      client: makeClient().client,
    },);

    expect(direct,).toHaveLength(3,);
  });

  test("a mask reference overlays the preceding image", async () => {
    const seeded = await seedScene();
    const assetId = await seedReferenceAsset(seeded.ownerId, "ref.png",);
    await insertScenarioReferences(seeded.db, seeded.scenarioId, ReferenceLane.Image, assetId, {
      role: "identity",
      sort_order: 0,
    },);

    await insertScenarioReferences(seeded.db, seeded.scenarioId, ReferenceLane.Image, assetId, {
      role: "mask",
      sort_order: 1,
    },);

    const { client, calls, } = makeClient();
    const loaded: Array<{ name: string; vars: Record<string, string | number | boolean> }> = [];
    const handle = await startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: makeLoader(loaded,),
      dispatch: immediateDispatch,
    },);

    const result = await handle.done;
    expect(result.ok,).toBe(true,);
    expect(calls.uploaded,).toHaveLength(1,);
    expect(calls.masks,).toHaveLength(1,);
    expect(calls.masks[0]?.original,).toBe(`comfy-${calls.uploaded[0]}`,);
    expect(String(loaded[0]?.vars.reference_slots,),).toContain("mask",);
  });

  test("cancel during reference upload never submits", async () => {
    const seeded = await seedScene();
    const assetId = await seedReferenceAsset(seeded.ownerId, "ref.png",);
    await insertScenarioReferences(seeded.db, seeded.scenarioId, ReferenceLane.Image, assetId, {
      role: "identity",
      sort_order: 0,
    },);

    const { resolve: entered, promise: entered$, } = Promise.withResolvers<void>();
    const { resolve: release, promise: gate, } = Promise.withResolvers<void>();
    const { client, calls, } = makeClient({
      async uploadImage(_buffer, filename,) {
        calls.uploaded.push(filename,);
        entered();
        await gate;
        return `comfy-${filename}`;
      },
    },);

    const handle = await startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: makeLoader([],),
      dispatch: immediateDispatch,
    },);

    await entered$;
    await handle.cancel();
    release();
    const result = await handle.done;
    expect(result.ok,).toBe(false,);
    if (result.ok) { throw new Error("expected cancellation",); }
    expect(result.status,).toBe(499,);
    expect(calls.submitted,).toHaveLength(0,);
    expect(calls.cancelled,).toHaveLength(0,);
    const fragment = await seeded.db.selectFrom("scenario_fragments",).select("status",)
      .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

    expect(fragment.status,).toBe(FragmentStatus.Cancelled,);
    expect(getVideoJob(handle.jobId,)?.status,).toBe("failed",);
  });

  test("cancel after submit cancels the remote execution once", async () => {
    const seeded = await seedScene();
    const { resolve: entered, promise: entered$, } = Promise.withResolvers<void>();
    const { resolve: release, promise: gate, } = Promise.withResolvers<
      Array<{ kind: ComfyUIOutputKind; file: ComfyUIOutputFile }>
    >();

    const { client, calls, } = makeClient({
      async waitForFiles(promptId, timeoutMs,) {
        calls.waited.push(promptId,);
        expect(timeoutMs,).toBe(300_000,);
        entered();
        return gate;
      },
    },);

    const handle = await startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: makeLoader([],),
      dispatch: immediateDispatch,
    },);

    await entered$;
    await handle.cancel();
    expect(calls.cancelled,).toEqual(["prompt-1",],);
    release([
      { kind: "video", file: { filename: "clip.webm", }, },
    ],);

    const result = await handle.done;
    expect(result.ok,).toBe(false,);
    if (result.ok) { throw new Error("expected cancellation",); }
    expect(result.status,).toBe(499,);
    expect(calls.submitted,).toHaveLength(1,);
    expect(calls.cancelled,).toEqual(["prompt-1",],);
    const fragment = await seeded.db.selectFrom("scenario_fragments",).select("status",)
      .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

    expect(fragment.status,).toBe(FragmentStatus.Cancelled,);
    expect(getVideoJob(handle.jobId,)?.status,).toBe("failed",);
  });

  test("a failing remote cancel still leaves the run cancelled", async () => {
    const seeded = await seedScene();
    const { resolve: entered, promise: entered$, } = Promise.withResolvers<void>();
    const { resolve: release, promise: gate, } = Promise.withResolvers<
      Array<{ kind: ComfyUIOutputKind; file: ComfyUIOutputFile }>
    >();

    const { client, calls, } = makeClient({
      async waitForFiles(promptId,) {
        calls.waited.push(promptId,);
        entered();
        return gate;
      },
      async cancelExecution(promptId,) {
        calls.cancelled.push(promptId ?? "",);
        throw new Error("comfy refused",);
      },
    },);

    const priorLogger = getLogger();
    const cancelWarnings: unknown[] = [];
    const noop = () => {};
    const stub = {
      warn: (...args: unknown[]) => {
        cancelWarnings.push(args,);
      },
      debug: noop,
      info: noop,
      error: noop,
      child: () => stub,
    } as unknown as Logger;

    setGlobalLogger(stub,);
    try {
      const handle = await startIvssFragmentRun({
        database: seeded.db,
        uploadDir,
        ownerId: seeded.ownerId,
        fragmentId: seeded.fragmentId,
        client,
        loadWorkflow: makeLoader([],),
        dispatch: immediateDispatch,
      },);

      await entered$;
      await handle.cancel();
      release([
        { kind: "video", file: { filename: "clip.webm", }, },
      ],);

      const result = await handle.done;
      expect(result.ok,).toBe(false,);
      if (result.ok) { throw new Error("expected cancellation",); }
      expect(result.status,).toBe(499,);
      expect(calls.cancelled,).toEqual(["prompt-1",],);
      expect(
        cancelWarnings.some((entry,) => String(entry,).includes("IVSS ComfyUI cancel failed",)),
      ).toBe(true,);

      const fragment = await seeded.db.selectFrom("scenario_fragments",).select("status",)
        .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

      expect(fragment.status,).toBe(FragmentStatus.Cancelled,);
    } finally {
      setGlobalLogger(priorLogger,);
    }
  });

  test("honkbox backend fails closed until a video job route exists", async () => {
    const seeded = await seedScene();
    const { client, calls, } = makeClient();
    const loaded: Array<{ name: string; vars: Record<string, string | number | boolean> }> = [];

    let caught: unknown;
    try {
      await startIvssFragmentRun({
        database: seeded.db,
        uploadDir,
        ownerId: seeded.ownerId,
        fragmentId: seeded.fragmentId,
        client,
        videoBackend: "honkbox",
        loadWorkflow: makeLoader(loaded,),
        dispatch: immediateDispatch,
      },);
    } catch (error) {
      caught = error;
    }

    expect(caught,).toBeInstanceOf(HonkboxVideoOffloadError,);
    expect((caught as HonkboxVideoOffloadError).status,).toBe(503,);

    expect(calls.submitted,).toHaveLength(0,);
    expect(loaded,).toHaveLength(0,);
    expect(listVideoJobs(seeded.ownerId,),).toHaveLength(0,);
    const fragment = await seeded.db.selectFrom("scenario_fragments",).select("status",)
      .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

    expect(fragment.status,).toBe(FragmentStatus.Planned,);
  });

  test("honkbox offload adapter supplies the render client", async () => {
    const seeded = await seedScene();
    const local = makeClient();
    const remote = makeClient();
    const offload: IvssHonkboxOffload = async (request,) => {
      expect(request.fragmentId,).toBe(seeded.fragmentId,);
      expect(request.workflowId,).toBe("h3-local",);
      return { ok: true, client: remote.client, };
    };

    const handle = await startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client: local.client,
      videoBackend: "honkbox",
      honkboxOffload: offload,
      loadWorkflow: makeLoader([],),
      dispatch: immediateDispatch,
    },);

    const result = await handle.done;
    if (!result.ok) { throw new Error(result.error,); }

    expect(remote.calls.submitted,).toHaveLength(1,);
    expect(local.calls.submitted,).toHaveLength(0,);
    expect(getVideoJob(handle.jobId,)?.status,).toBe("done",);
  });

  test("stub honkbox offload fails closed with a reason", async () => {
    const decision = await stubHonkboxVideoOffload({
      fragmentId: "frag-1",
      workflowId: "h3-local",
      prompt: "a shot",
    },);

    expect(decision.ok,).toBe(false,);
    if (!decision.ok) {
      expect(decision.reason.length,).toBeGreaterThan(0,);
    }
  });

  const NODE_INFO: Record<string, ComfyUINodeInfo> = {
    KSampler: {
      name: "KSampler",
      display_name: "KSampler",
      category: "sampling",
      input: { required: {}, optional: {}, },
      output: [],
      output_name: [],
    },
  };

  test("stamps a stable /object_info hash at claim", async () => {
    const seeded = await seedScene();
    const { client, } = makeClient({
      async getNodeInfo() {
        return NODE_INFO;
      },
    },);

    const handle = await startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: makeLoader([],),
      dispatch: immediateDispatch,
      now: () => 1_700_000_000_000,
    },);

    const result = await handle.done;
    if (!result.ok) { throw new Error(result.error,); }
    const row = await seeded.db.selectFrom("scenario_fragments",).select("node_versions",)
      .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

    expect(row.node_versions,).toMatch(/^\{"object_info_sha256":"[0-9a-f]{64}"\}$/,);
  });

  test("reuses the shared discovery cache for a second run", async () => {
    const first = await seedScene();
    let fetches = 0;
    const firstClient = makeClient({
      async getNodeInfo() {
        fetches += 1;
        return NODE_INFO;
      },
    },);

    const firstHandle = await startIvssFragmentRun({
      database: first.db,
      uploadDir,
      ownerId: first.ownerId,
      fragmentId: first.fragmentId,
      client: firstClient.client,
      loadWorkflow: makeLoader([],),
      dispatch: immediateDispatch,
    },);

    const firstResult = await firstHandle.done;
    if (!firstResult.ok) { throw new Error(firstResult.error,); }

    const second = await seedScene();
    const secondClient = makeClient({
      async getNodeInfo() {
        fetches += 1;
        throw new Error("cached discovery must not refetch",);
      },
    },);

    const secondHandle = await startIvssFragmentRun({
      database: second.db,
      uploadDir,
      ownerId: second.ownerId,
      fragmentId: second.fragmentId,
      client: secondClient.client,
      loadWorkflow: makeLoader([],),
      dispatch: immediateDispatch,
    },);

    const secondResult = await secondHandle.done;
    expect(secondResult.ok,).toBe(true,);
    expect(fetches,).toBe(1,);
  });

  test("absolute deadline stops a stuck poll and cancels the remote run", async () => {
    const seeded = await seedScene();
    const { client, calls, } = makeClient({
      async waitForFiles(promptId,) {
        calls.waited.push(promptId,);
        // Never resolves: the run deadline (300ms) must race and cancel the
        // poll without waiting on this stub. A resolved stub would make the
        // assertion depend on a wall-clock 1500ms sleep under load.
        await new Promise<void>(() => {},);

        return [{ kind: "video", file: { filename: "clip.webm", }, },];
      },
    },);

    const handle = await startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: makeLoader([],),
      dispatch: immediateDispatch,
      timeoutMs: 300,
    },);

    const result = await handle.done;
    expect(result.ok,).toBe(false,);
    if (result.ok) { throw new Error("expected deadline",); }
    expect(result.status,).toBe(504,);
    expect(result.error,).toContain("deadline",);
    expect(calls.cancelled,).toEqual(["prompt-1",],);
    expect(getVideoJob(handle.jobId,)?.status,).toBe("failed",);
  });

  test("enforces the absolute deadline after the poll resolves", async () => {
    const seeded = await seedScene();
    let clock = 1_700_000_000_000;
    const { client, } = makeClient({
      async waitForFiles() {
        clock += 1000;
        return [
          { kind: "video", file: { filename: "clip.webm", }, },
          { kind: "other", file: { filename: "h3-state.safetensors", }, },
        ];
      },
    },);

    const handle = await startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: makeLoader([],),
      dispatch: immediateDispatch,
      timeoutMs: 500,
      now: () => clock,
    },);

    const result = await handle.done;
    expect(result.ok,).toBe(false,);
    if (result.ok) { throw new Error("expected deadline",); }
    expect(result.status,).toBe(504,);
    expect(result.error,).toContain("deadline",);
  });

  test("refuses a fragment pinned to a Note-only placeholder workflow", async () => {
    const seeded = await seedScene();
    const { client, calls, } = makeClient();
    const noteOnly: IvssWorkflowLoader = async () => ({
      "1": { class_type: "Note", inputs: { text: "placeholder", }, },
    });

    const handle = await startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: noteOnly,
      dispatch: immediateDispatch,
    },);

    const result = await handle.done;

    expect(result.ok,).toBe(false,);
    if (result.ok) { return; }
    expect(result.status,).toBe(422,);
    expect(result.error,).toContain("no terminal sink",);
    expect(result.error,).toContain("replace configs/workflows/",);
    expect(calls.submitted,).toHaveLength(0,);
  });

  test("stamps the ComfyUI prompt id on the fragment row", async () => {
    const seeded = await seedScene();
    const { client, } = makeClient();

    const handle = await startIvssFragmentRun({
      database: seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: makeLoader([],),
      dispatch: immediateDispatch,
    },);

    const result = await handle.done;
    expect(result.ok,).toBe(true,);
    const fragment = await seeded.db.selectFrom("scenario_fragments",).selectAll()
      .where("id", "=", seeded.fragmentId,).executeTakeFirstOrThrow();

    expect(fragment.provider_job_id,).toBe("prompt-1",);
  });

  test("a failed provider-id stamp fails the run and cancels the remote render", async () => {
    const seeded = await seedScene();
    const { client, calls, } = makeClient();
    // Only the post-submit stamp write (the one carrying provider_job_id)
    // gets a store that rejects on execute; claim and failure-path writes
    // pass through untouched.
    const failingExecute = (): never => {
      throw new Error("stamp store gone",);
    };

    const brokenDb = new Proxy(seeded.db, {
      get(target, prop, _receiver,) {
        // Bind methods to the real instance: Kysely uses private fields, so
        // a method invoked with the proxy as `this` would explode.
        if (prop !== "updateTable") {
          const value = Reflect.get(target, prop, target,);
          return typeof value === "function" ? (value as (...a: unknown[]) => unknown).bind(target,) : value;
        }

        const realUpdateTable = target.updateTable.bind(target,);
        return (...args: unknown[]) => {
          const makeQueryProxy = (query: object,): object =>
            new Proxy(query, {
              get(queryTarget, queryProp, _queryReceiver,) {
                // Always bind to the real query builder: Kysely relies on
                // private instance fields that a proxy `this` cannot see.
                if (queryProp !== "set") { return Reflect.get(queryTarget, queryProp, queryTarget,); }
                return (...setArgs: unknown[]) => {
                  const values = setArgs[0] as Record<string, unknown> | undefined;
                  const setFn = Reflect.get(queryTarget, queryProp, queryTarget,) as (...a: unknown[]) => unknown;
                  const result = setFn.apply(queryTarget, setArgs,);
                  if (!values || !("provider_job_id" in values)) { return result; }
                  return new Proxy(result as object, {
                    get(setTarget, setProp, _setReceiver,) {
                      if (setProp !== "where") { return Reflect.get(setTarget, setProp, setTarget,); }
                      return (...whereArgs: unknown[]) => {
                        const whereFn = Reflect.get(setTarget, setProp, setTarget,) as (...a: unknown[]) => unknown;
                        const whereResult = whereFn.apply(setTarget, whereArgs,);
                        return new Proxy(whereResult as object, {
                          get(whereTarget, whereProp, _whereReceiver,) {
                            if (whereProp !== "execute") { return Reflect.get(whereTarget, whereProp, whereTarget,); }
                            return failingExecute;
                          },
                        },);
                      };
                    },
                  },);
                };
              },
            },);

          const qb = realUpdateTable(...(args as Parameters<typeof realUpdateTable>),);
          return makeQueryProxy(qb as object,);
        };
      },
    },);

    const handle = await startIvssFragmentRun({
      database: brokenDb as typeof seeded.db,
      uploadDir,
      ownerId: seeded.ownerId,
      fragmentId: seeded.fragmentId,
      client,
      loadWorkflow: makeLoader([],),
      dispatch: immediateDispatch,
    },);

    const result = await handle.done;
    expect(result.ok,).toBe(false,);
    if (result.ok) { throw new Error("expected stamp failure",); }
    expect(result.error,).toContain("stamp store gone",);
    // The submitted render was cancelled remotely before failing.
    expect(calls.cancelled,).toEqual(["prompt-1",],);
  });
});
