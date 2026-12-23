// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Library round-trip tests: seed -> read back -> hydrate -> build graph.
 *
 * These seams only break at boot, so they run against a real migrated SQLite
 * DB rather than a stub. A temp dir is used for the bad-file case because the
 * seed scans a directory, not a list of injected records.
 */
import { Database, } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, } from "bun:test";
import { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { mkdir, mkdtemp, readdir, rm, symlink, writeFile, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import type { DB, } from "../../db/schema";
import { TemplateRegistry, } from "../../image-edit/template-registry";
import { builtinTemplates, } from "../../image-edit/templates/builtin";
import type { TemplateParameter, TemplateParamType, } from "../../image-edit/types";
import { createTestDb, destroyTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { jsonStringifyOr, } from "../../utils";
import type { ComfyUIWorkflow, } from "../providers/comfyui";
import type { WorkflowPayload, } from "../template-types";
import { collectPlaceholders, PRESERVED_LITERAL_DEFAULTS, } from "../workflow-substitutor";
import { BINDINGS_FILE, } from "./binding-config";
import {
  ensureWorkflowRegistry,
  hydrateWorkflowRegistry,
  invalidateWorkflowRegistry,
  resetWorkflowRegistryForTests,
} from "./hydrate";
import { buildWorkflowGraph, rowToPayload, rowToTemplate, } from "./row";
import { resetSeedOwnerForTests, seedWorkflowLibrary, } from "./seed";
import { baseWorkflowId, } from "./seed-parameters";

const SHIPPED_DIR = "./configs/workflows";

/** Why each shipped export the seed refuses is skipped (id -> reason). */
const SHIPPED_SKIP_REASONS: Record<string, string> = {
  "minimax-h3-assemble-wf": "video workflow is not an image-edit template",
  "minimax-h3-audio-fallback-v1": "not a loadable ComfyUI graph (needs a real output sink)",
  "minimax-h3-audio-wf": "audio workflow is not an image-edit template",
  "minimax-h3-fragment-assemble-v1": "not a loadable ComfyUI graph (needs a real output sink)",
  "minimax-h3-i2v-fragment-v1": "not a loadable ComfyUI graph (needs a real output sink)",
  "minimax-h3-ref2va-fragment-v1": "not a loadable ComfyUI graph (needs a real output sink)",
  "minimax-h3-t2v-fragment-v1": "not a loadable ComfyUI graph (needs a real output sink)",
  "minimax-h3-video-fl2va-opt-v1": "video workflow is not an image-edit template",
  "minimax-h3-video-fl2va-v1": "video workflow is not an image-edit template",
  "minimax-h3-video-ref2va-opt-v1": "video workflow is not an image-edit template",
  "minimax-h3-video-ref2va-v1": "video workflow is not an image-edit template",
  "qwen-image-2-1-image-edit-v1": "dead node(s) not linked into the graph: 472, 518",
};

/**
 * RESOURCE CONTRACT
 *
 * - The file-scoped `db`/`sqlite` pair below is the SHARED fixture: created
 *   once in `beforeAll`, torn down once in `afterAll`. Every case that reads
 *   a seeded row shares it, and therefore shares its state.
 * - The `seedWorkflowLibrary idempotence` case owns a SEPARATE in-memory DB,
 *   created per case in `beforeEach` and destroyed unconditionally in
 *   `afterEach`, plus a `randomUUID()` admin id, so it can never collide
 *   with another case and never leaves a handle behind.
 * - The only fixture directory either case uses is the shipped
 *   `configs/workflows` catalog, which is READ-ONLY here. The temp
 *   directories the bad-file cases scan are `mkdtemp` dirs removed in a
 *   `finally`, so no fixed path is ever written.
 * - The seed caches the owning user id in module state; the isolated case
 *   resets that cache on both sides of the case so it neither inherits nor
 *   leaks an owner id.
 */
let db: Kysely<DB>;
let sqlite: Database;

beforeAll(async () => {
  const made = await createTestDb();
  db = made.db;
  sqlite = made.sqlite;
  await insertUsers(db, "admin", "Admin", { id: "admin-1", role: "admin", },);
},);

afterAll(async () => {
  await db.destroy();
  sqlite.close();
},);

/** A library row by id, for the projection tests. */
async function workflowRowById(id: string,) {
  const row = await db
    .selectFrom("prompt_templates",)
    .selectAll()
    .where("id", "=", id,)
    .executeTakeFirstOrThrow();

  return row;
}

/** Minimal `TemplateParameter` for tests — `label` and `default` are required. */
function param(name: string, type: TemplateParamType, required: boolean,): TemplateParameter {
  return { name, type, label: name, default: "", required, };
}

/** Inputs of the first node of a given class, for substitution assertions. */
function inputsOf(graph: ComfyUIWorkflow, classType: string,): Record<string, unknown> {
  const node = Object.values(graph,).find((candidate,) => candidate.class_type === classType);
  return (node?.inputs ?? {}) as Record<string, unknown>;
}

describe("seedWorkflowLibrary", () => {
  it("imports the shipped workflows owned by the first admin", async () => {
    resetSeedOwnerForTests();
    const outcome = await seedWorkflowLibrary(db, SHIPPED_DIR,);
    expect(outcome.imported.length,).toBeGreaterThan(0,);
    // Operator exports with unreferenced ImageCompare / attention nodes are
    // pinned here: the loader skips them until those nodes are wired or
    // registered as live sinks. Deleting operator rule nodes is not this lane's call.
    // API graphs with a UI original are superseded rows now, so their pinned
    // reason can give way to "already in library"; API-only exports keep it.
    const originalIds = new Set(
      (await readdir(join(SHIPPED_DIR, "originals",),))
        .filter((entry,) => entry.endsWith("-wf.json",))
        .map((entry,) => `${entry.slice(0, -"-wf.json".length,)}-v1`),
    );

    for (const [id, reason,] of Object.entries(SHIPPED_SKIP_REASONS,)) {
      if (originalIds.has(id,)) { continue; }
      expect(outcome.skipped,).toContainEqual({ id, reason, },);
    }

    const row = await workflowRowById("txt2img-v1",);
    expect(row.owner_id,).toBe("admin-1",);
    expect(row.modality,).toBe("workflow",);
  });

  it("operator image exports expose the generation placeholders", async () => {
    for (const id of ["sdxl-v1", "illustrious-v1", "noob-v1", "krea2-v1", "moss-v1", "anima-v1",]) {
      const graph = await Bun.file(join(SHIPPED_DIR, `${id}.json`,),).json();
      const placeholders = collectPlaceholders(graph,);
      expect(placeholders.has("prompt",),).toBe(true,);
      expect(placeholders.has("negative_prompt",),).toBe(true,);
      expect(placeholders.has("scheduler",),).toBe(true,);
    }
  });

  it("skips one bad file without failing the whole seed", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wf-seed-",),);
    await writeFile(
      join(dir, "good.json",),
      JSON.stringify({
        "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "{{model}}", }, },
        "2": { class_type: "SaveImage", inputs: { images: ["1", 0,], }, },
      },),
    );

    await writeFile(
      join(dir, "deadnode.json",),
      JSON.stringify({
        "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "m", }, },
        "2": { class_type: "CLIPLoader", inputs: { clip_name: "c", }, },
        "3": { class_type: "SaveImage", inputs: { images: ["1", 0,], }, },
      },),
    );

    await writeFile(join(dir, "notjson.json",), "{ this is not json",);

    const outcome = await seedWorkflowLibrary(db, dir,);
    expect(outcome.imported,).toEqual(["good",],);

    const reasons = Object.fromEntries(outcome.skipped.map((s,) => [s.id, s.reason,]),);
    expect(reasons.notjson,).toBe("not valid JSON",);
    expect(reasons.deadnode,).toContain("2",);
  });

  it("skips an unreadable file without failing the whole seed", async () => {
    await mkdir(".tmp", { recursive: true, },);
    const dir = await mkdtemp(join(".tmp", "wf-seed-unreadable-",),);
    try {
      await writeFile(
        join(dir, "good-readable.json",),
        JSON.stringify({
          "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "{{model}}", }, },
          "2": { class_type: "SaveImage", inputs: { images: ["1", 0,], }, },
        },),
      );

      await symlink(
        join(dir, "missing-target.json",),
        join(dir, "missing-read.json",),
      );

      const outcome = await seedWorkflowLibrary(db, dir,);
      expect(outcome.imported,).toEqual(["good-readable",],);

      const reasons = Object.fromEntries(outcome.skipped.map((s,) => [s.id, s.reason,]),);
      expect(reasons["missing-read"],).toContain("missing-read.json",);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  it("skips Note-only stubs and video fragments, but keeps annotated image graphs", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wf-seed-stub-",),);
    try {
      await writeFile(
        join(dir, "noteonly.json",),
        JSON.stringify({
          "1": { class_type: "Note", inputs: { text: "PLACEHOLDER", }, },
        },),
      );

      await writeFile(
        join(dir, "t2v.json",),
        JSON.stringify({
          "1": { class_type: "CheckpointLoaderSimple", inputs: { ckpt_name: "m", }, },
          "2": { class_type: "KSampler", inputs: { model: ["1", 0,], }, },
          "3": { class_type: "SaveVideo", inputs: { images: ["2", 0,], }, },
        },),
      );

      await writeFile(
        join(dir, "annotated.json",),
        JSON.stringify({
          "1": { class_type: "CLIPTextEncode", inputs: { text: "{{prompt}}", }, },
          "2": { class_type: "SaveImage", inputs: { images: ["1", 0,], }, },
          "3": { class_type: "Note", inputs: { text: "annotation", }, },
        },),
      );

      const outcome = await seedWorkflowLibrary(db, dir,);
      expect(outcome.imported,).toContain("annotated",);

      const reasons = Object.fromEntries(outcome.skipped.map((s,) => [s.id, s.reason,]),);
      expect(reasons.noteonly,).toContain("output sink",);
      expect(reasons.t2v,).toContain("video",);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  it("rejects video-sink graphs while an image-sink graph still seeds", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wf-seed-sink-",),);
    try {
      const videoSinks = [
        "SaveVideo",
        "VHS_VideoCombine",
        "DaSiWa_EnhancedVideoCombine",
        "DaSiWaH3ClipAssemble",
      ];

      for (const sink of videoSinks) {
        await writeFile(
          join(dir, `${sink}.json`,),
          JSON.stringify({
            "1": { class_type: "LoadImage", inputs: { image: "{{input_image}}", }, },
            "2": { class_type: sink, inputs: { images: ["1", 0,], }, },
          },),
        );
      }

      await writeFile(
        join(dir, "image.json",),
        JSON.stringify({
          "1": { class_type: "CLIPTextEncode", inputs: { text: "{{prompt}}", }, },
          "2": { class_type: "SaveImage", inputs: { images: ["1", 0,], }, },
        },),
      );

      const outcome = await seedWorkflowLibrary(db, dir,);
      expect(outcome.imported,).toEqual(["image",],);
      expect(outcome.skipped,).toEqual(
        videoSinks.toSorted().map((sink,) => ({
          id: sink,
          reason: "video workflow is not an image-edit template",
        })),
      );
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  it("configured defaults name shipped, runnable graphs", async () => {
    const defaults = await Bun.file("configs/workflow-defaults.json",).json() as Record<string, { default: string }>;
    for (const { default: id, } of Object.values(defaults,)) {
      if (!id) { continue; }
      const graph = await Bun.file(join(SHIPPED_DIR, `${id}.json`,),).json() as Record<string, { class_type: string }>;
      const classes = Object.values(graph,).map((node,) => node.class_type);
      expect(classes.some((classType,) => classType !== "Note"),).toBe(true,);
    }
  });

  it("converts a UI-format file at seed time to the API seed payload shape", async () => {
    await mkdir(".tmp", { recursive: true, },);
    const dir = await mkdtemp(join(".tmp", "wf-seed-ui-",),);
    try {
      await writeFile(
        join(dir, "api-image.json",),
        JSON.stringify({
          "1": { class_type: "CLIPTextEncode", inputs: { text: "hello", }, },
          "2": { class_type: "SaveImage", inputs: { images: ["1", 0,], filename_prefix: "out", }, },
        },),
      );

      await writeFile(
        join(dir, "ui-image.json",),
        JSON.stringify({
          nodes: [
            { id: 1, type: "CLIPTextEncode", widgets_values_named: { text: "hello", }, },
            {
              id: 2,
              type: "SaveImage",
              inputs: [{ name: "images", type: "IMAGE", link: 10, },],
              widgets_values_named: { filename_prefix: "out", },
            },
          ],
          links: [[10, 1, 0, 2, 0, "IMAGE",],],
        },),
      );

      const outcome = await seedWorkflowLibrary(db, dir,);
      expect(outcome.imported,).toEqual(expect.arrayContaining(["api-image", "ui-image",],),);

      const apiPayload = JSON.parse((await workflowRowById("api-image",)).payload,) as WorkflowPayload;
      const uiPayload = JSON.parse((await workflowRowById("ui-image",)).payload,) as WorkflowPayload;
      // Converter nodes carry an empty `_meta` annotation the API file
      // lacks; everything else (classes, inputs) must match exactly.
      const uiBody = Object.fromEntries(
        Object.entries(uiPayload.body,).map(([nodeId, node,],) => {
          const { _meta: _ignored, ...rest } = node as typeof node & { _meta?: unknown };
          return [nodeId, rest,];
        },),
      );

      expect(uiBody,).toEqual(apiPayload.body,);
      expect(uiPayload.category,).toBe(apiPayload.category,);
      expect(uiPayload.parameters,).toEqual(apiPayload.parameters,);
      expect(uiPayload.requiredNodes,).toEqual(apiPayload.requiredNodes,);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  it("seeds the UI original before its generated API graph", async () => {
    await mkdir(".tmp", { recursive: true, },);
    const dir = await mkdtemp(join(".tmp", "wf-seed-original-",),);
    try {
      await writeFile(
        join(dir, "demo-v1.json",),
        JSON.stringify({
          "1": { class_type: "CLIPTextEncode", inputs: { text: "from-api", }, },
          "2": { class_type: "SaveImage", inputs: { images: ["1", 0,], filename_prefix: "out", }, },
        },),
      );

      await mkdir(join(dir, "originals",), { recursive: true, },);
      await writeFile(
        join(dir, "originals", "demo-wf.json",),
        JSON.stringify({
          nodes: [
            { id: 1, type: "CLIPTextEncode", widgets_values_named: { text: "from-original", }, },
            {
              id: 2,
              type: "SaveImage",
              inputs: [{ name: "images", type: "IMAGE", link: 10, },],
              widgets_values_named: { filename_prefix: "out", },
            },
          ],
          links: [[10, 1, 0, 2, 0, "IMAGE",],],
        },),
      );

      const outcome = await seedWorkflowLibrary(db, dir,);
      expect(outcome.imported,).toEqual(["demo-v1",],);
      const payload = JSON.parse((await workflowRowById("demo-v1",)).payload,) as WorkflowPayload;
      expect(inputsOf(payload.body as ComfyUIWorkflow, "CLIPTextEncode",).text,).toBe("from-original",);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  it("falls back to the API graph when the UI original is empty", async () => {
    await mkdir(".tmp", { recursive: true, },);
    const dir = await mkdtemp(join(".tmp", "wf-seed-fallback-",),);
    try {
      await writeFile(
        join(dir, "empty-v1.json",),
        JSON.stringify({
          "1": { class_type: "CLIPTextEncode", inputs: { text: "from-api", }, },
          "2": { class_type: "SaveImage", inputs: { images: ["1", 0,], filename_prefix: "out", }, },
        },),
      );

      await mkdir(join(dir, "originals",), { recursive: true, },);
      await writeFile(join(dir, "originals", "empty-wf.json",), JSON.stringify({ nodes: [], links: [], },),);

      const outcome = await seedWorkflowLibrary(db, dir,);
      expect(outcome.imported,).toEqual(["empty-v1",],);
      const payload = JSON.parse((await workflowRowById("empty-v1",)).payload,) as WorkflowPayload;
      expect(inputsOf(payload.body as ComfyUIWorkflow, "CLIPTextEncode",).text,).toBe("from-api",);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  it("seeds a UI video-sink graph and prunes dead auxiliary nodes", async () => {
    await mkdir(".tmp", { recursive: true, },);
    const dir = await mkdtemp(join(".tmp", "wf-seed-ui-video-",),);
    try {
      await writeFile(
        join(dir, "ui-video.json",),
        JSON.stringify({
          nodes: [
            { id: 1, type: "CLIPTextEncode", widgets_values_named: { text: "hello", }, },
            { id: 3, type: "LoadImage", widgets_values_named: { image: "unused.png", }, },
            {
              id: 2,
              type: "SaveVideo",
              inputs: [{ name: "video", type: "VIDEO", link: 10, },],
              widgets_values_named: { filename_prefix: "out", },
            },
          ],
          links: [[10, 1, 0, 2, 0, "VIDEO",],],
        },),
      );

      const outcome = await seedWorkflowLibrary(db, dir,);
      expect(outcome.imported,).toContain("ui-video",);

      const row = await workflowRowById("ui-video",);
      const payload = JSON.parse(row.payload,) as WorkflowPayload;
      expect(Object.values(payload.body,).some((node,) => node.class_type === "SaveVideo"),).toBe(true,);
      expect(Object.values(payload.body,).some((node,) => node.class_type === "LoadImage"),).toBe(false,);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  it("does not let losses on pruned dead nodes gate, but live-node losses still skip", async () => {
    await mkdir(".tmp", { recursive: true, },);
    const dir = await mkdtemp(join(".tmp", "wf-seed-ui-loss-",),);
    try {
      // Unresolved widget only on the dead aux node (id 3): pruned first,
      // so the loss must not block the row.
      await writeFile(
        join(dir, "ui-loss-dead.json",),
        JSON.stringify({
          nodes: [
            { id: 1, type: "CLIPTextEncode", widgets_values_named: { text: "hello", }, },
            { id: 3, type: "LoadImage", widgets_values_named: { image: "unused.png", bogus_widget: "x", }, },
            {
              id: 2,
              type: "SaveImage",
              inputs: [{ name: "images", type: "IMAGE", link: 10, },],
              widgets_values_named: { filename_prefix: "out", },
            },
          ],
          links: [[10, 1, 0, 2, 0, "IMAGE",],],
        },),
      );

      // Same bogus widget on the surviving sink node: still gates.
      await writeFile(
        join(dir, "ui-loss-live.json",),
        JSON.stringify({
          nodes: [
            { id: 1, type: "CLIPTextEncode", widgets_values_named: { text: "hello", }, },
            {
              id: 2,
              type: "SaveImage",
              inputs: [{ name: "images", type: "IMAGE", link: 10, },],
              widgets_values_named: { filename_prefix: "out", bogus_widget: "x", },
            },
          ],
          links: [[10, 1, 0, 2, 0, "IMAGE",],],
        },),
      );

      const outcome = await seedWorkflowLibrary(db, dir,);
      expect(outcome.imported,).toContain("ui-loss-dead",);
      expect(outcome.imported,).not.toContain("ui-loss-live",);

      const payload = JSON.parse((await workflowRowById("ui-loss-dead",)).payload,) as WorkflowPayload;
      expect(Object.values(payload.body,).some((node,) => node.class_type === "LoadImage"),).toBe(false,);

      const reasons = Object.fromEntries(outcome.skipped.map((s,) => [s.id, s.reason,]),);
      expect(reasons["ui-loss-live"],).toContain("unresolved input: 2.bogus_widget",);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  it("seeds a UI audio-sink graph", async () => {
    await mkdir(".tmp", { recursive: true, },);
    const dir = await mkdtemp(join(".tmp", "wf-seed-ui-audio-",),);
    try {
      await writeFile(
        join(dir, "ui-audio.json",),
        JSON.stringify({
          nodes: [
            { id: 1, type: "CLIPTextEncode", widgets_values_named: { text: "hello", }, },
            {
              id: 2,
              type: "SaveAudio",
              inputs: [{ name: "audio", type: "AUDIO", link: 10, },],
              widgets_values_named: { filename_prefix: "out", },
            },
          ],
          links: [[10, 1, 0, 2, 0, "AUDIO",],],
        },),
      );

      const outcome = await seedWorkflowLibrary(db, dir,);
      expect(outcome.imported,).toContain("ui-audio",);

      const payload = JSON.parse((await workflowRowById("ui-audio",)).payload,) as WorkflowPayload;
      expect(Object.values(payload.body,).some((node,) => node.class_type === "SaveAudio"),).toBe(true,);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  it("skips a UI empty-combo workflow by name and inserts no row", async () => {
    await mkdir(".tmp", { recursive: true, },);
    const dir = await mkdtemp(join(".tmp", "wf-seed-ui-empty-combo-",),);
    try {
      await writeFile(
        join(dir, "ui-empty-combo.json",),
        JSON.stringify({
          nodes: [
            {
              id: 1,
              type: "ControlNetLoader",
              widgets_values_named: { control_net_name: "{{control_net_name}}", },
            },
            {
              id: 2,
              type: "SaveImage",
              inputs: [{ name: "images", type: "IMAGE", link: 10, },],
              widgets_values_named: { filename_prefix: "out", },
            },
          ],
          links: [[10, 1, 0, 2, 0, "IMAGE",],],
        },),
      );

      const outcome = await seedWorkflowLibrary(db, dir,);
      expect(outcome.imported,).toEqual([],);

      const reasons = Object.fromEntries(outcome.skipped.map((s,) => [s.id, s.reason,]),);
      expect(reasons["ui-empty-combo"],).toContain("empty-combo",);
      expect(reasons["ui-empty-combo"],).toContain("1.control_net_name (ControlNetLoader)",);

      const row = await db
        .selectFrom("prompt_templates",)
        .select("id",)
        .where("id", "=", "ui-empty-combo",)
        .executeTakeFirst();

      expect(row,).toBeUndefined();
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  it("rejects Note-only UI placeholders and unknown-class UI graphs by name", async () => {
    await mkdir(".tmp", { recursive: true, },);
    const dir = await mkdtemp(join(".tmp", "wf-seed-ui-bad-",),);
    try {
      await writeFile(
        join(dir, "ui-noteonly.json",),
        JSON.stringify({
          nodes: [{ id: 1, type: "Note", widgets_values: ["PLACEHOLDER",], },],
          links: [],
        },),
      );

      await writeFile(
        join(dir, "ui-unknown.json",),
        JSON.stringify({
          nodes: [
            { id: 1, type: "PrimitiveNode", widgets_values_named: {}, },
            {
              id: 2,
              type: "SaveImage",
              inputs: [{ name: "images", type: "IMAGE", link: 10, },],
              widgets_values_named: { filename_prefix: "out", },
            },
          ],
          links: [[10, 1, 0, 2, 0, "IMAGE",],],
        },),
      );

      const outcome = await seedWorkflowLibrary(db, dir,);
      expect(outcome.imported,).toEqual([],);

      const reasons = Object.fromEntries(outcome.skipped.map((s,) => [s.id, s.reason,]),);
      expect(reasons["ui-noteonly"],).toContain("no nodes",);
      expect(reasons["ui-unknown"],).toContain("conversion failed",);
      expect(reasons["ui-unknown"],).toMatch(/PrimitiveNode|unknown-class/,);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  it("seed-converts a shipped UI original by path", async () => {
    await mkdir(".tmp", { recursive: true, },);
    const dir = await mkdtemp(join(".tmp", "wf-seed-ui-original-",),);
    try {
      const original = await Bun.file(join(SHIPPED_DIR, "originals", "minimax-h3-image-t2i-wf.json",),).text();
      await writeFile(join(dir, "ui-t2i-original.json",), original,);

      const outcome = await seedWorkflowLibrary(db, dir,);
      expect(outcome.imported,).toContain("ui-t2i-original",);

      const payload = JSON.parse((await workflowRowById("ui-t2i-original",)).payload,) as WorkflowPayload;
      expect(Object.values(payload.body,).some((node,) => node.class_type === "SaveImage"),).toBe(true,);
      expect(payload.parameters.length,).toBeGreaterThan(0,);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  it("imports nothing when no admin exists to own the rows", async () => {
    const fresh = await createTestDb();
    resetSeedOwnerForTests();
    const outcome = await seedWorkflowLibrary(fresh.db, SHIPPED_DIR,);
    expect(outcome.imported,).toEqual([],);
    expect(outcome.skipped,).toEqual([],);
    await fresh.db.destroy();
    fresh.sqlite.close();
  });
});

describe("seedWorkflowLibrary idempotence", () => {
  let ownDb: Kysely<DB>;
  let ownSqlite: Database;

  beforeEach(async () => {
    const made = await createTestDb();
    ownDb = made.db;
    ownSqlite = made.sqlite;
    await insertUsers(ownDb, `admin-${randomUUID()}`, "Admin", {
      id: `admin-${randomUUID()}`,
      role: "admin",
    },);
  },);

  afterEach(async () => {
    // Unconditional teardown: the DB is destroyed even when an assertion
    // above it fails, and the cached owner id never outlives the case.
    resetSeedOwnerForTests();
    await destroyTestDb({ db: ownDb, sqlite: ownSqlite, },);
  },);

  it("is idempotent - a second run imports nothing new", async () => {
    // The seed caches the owning user id; drop it so THIS case's admin owns
    // the rows instead of a neighbouring case's.
    resetSeedOwnerForTests();

    // Seed explicitly inside the case: the contract is proven against a
    // library this case built itself, not against one a sibling left behind.
    const first = await seedWorkflowLibrary(ownDb, SHIPPED_DIR,);
    expect(first.imported.length,).toBeGreaterThan(0,);

    const outcome = await seedWorkflowLibrary(ownDb, SHIPPED_DIR,);
    expect(outcome.imported,).toEqual([],);
    // The catalog grows as operators add ComfyUI exports; every shipped
    // `.json` is already in the library after the first run.
    // BINDINGS_FILE is config, not a workflow: the seed skips it without a
    // skip record, so it never appears in outcome.skipped.
    const shipped = (await readdir(SHIPPED_DIR,))
      .filter((entry,) => entry.endsWith(".json",) && entry !== BINDINGS_FILE)
      .toSorted();

    const originalIds = new Set(
      (await readdir(join(SHIPPED_DIR, "originals",),))
        .filter((entry,) => entry.endsWith("-wf.json",))
        .map((entry,) => `${entry.slice(0, -"-wf.json".length,)}-v1`),
    );

    const apiOnly = shipped
      .map((entry,) => entry.replace(/\.json$/, "",))
      .filter((id,) => !originalIds.has(id,));

    // Originals-backed ids are covered by the precedence tests; the API-only
    // catalog contract stays exact.
    expect(outcome.skipped.filter((s,) => apiOnly.includes(s.id,)).map((s,) => [s.id, s.reason,]),).toEqual(
      apiOnly.map((id,) => [id, SHIPPED_SKIP_REASONS[id] ?? "already in library",]),
    );
  });
});

describe("seeded workflow parameters", () => {
  it("declares the parameters the seeded graph's body needs", async () => {
    const payload = rowToPayload(await workflowRowById("img2img-v1",),);
    expect(payload,).not.toBeNull();

    const placeholders = [...collectPlaceholders(payload!.body,),].toSorted();
    expect(payload!.parameters.map((parameter,) => parameter.name).toSorted(),).toEqual(placeholders,);
  });

  it("matches the builtin template's parameters - the two cannot drift", async () => {
    for (const id of ["img2img-v1", "txt2img-v1",]) {
      const payload = rowToPayload(await workflowRowById(id,),)!;
      const builtin = builtinTemplates.find((template,) => template.id === baseWorkflowId(id,))!;
      const placeholders = collectPlaceholders(payload.body,);

      // Builtin metadata wins where it is declared. A placeholder it does not
      // declare (the shipped graphs use {{model}} for the checkpoint) gets the
      // plain-string fallback documented in deriveParameters.
      const declared = new Set(builtin.parameters.map((parameter,) => parameter.name),);
      const expected = [
        ...builtin.parameters.filter((parameter,) => placeholders.has(parameter.name,)),
        ...[...placeholders,]
          .filter((name,) => !declared.has(name,))
          .toSorted()
          .map((name,) => {
            const preserved = PRESERVED_LITERAL_DEFAULTS[name];
            return {
              name,
              type: (typeof preserved === "number" ? "number" : "string") as "number" | "string",
              label: name,
              default: preserved ?? "",
            };
          },),
      ];

      expect(payload.parameters,).toEqual(expected,);
    }
  });

  it("builds the seeded img2img workflow instead of throwing on unresolved placeholders", async () => {
    const payload = rowToPayload(await workflowRowById("img2img-v1",),)!;

    const graph = buildWorkflowGraph(payload, { prompt: "a cat", input_image: "cat.png", seed: 1, },);

    expect(inputsOf(graph, "LoadImage",)["image"],).toBe("cat.png",);
    expect(inputsOf(graph, "CLIPTextEncode",)["text"],).toBe("a cat",);
  });

  it("uses a declared default only when the caller omits the parameter", () => {
    const payload: WorkflowPayload = {
      body: {
        "1": { class_type: "ModelAttentionBackend", inputs: { attention: "{{attention}}", }, },
        "2": { class_type: "SaveImage", inputs: { images: ["1", 0,], }, },
      },
      category: "txt2img",
      parameters: [{
        name: "attention",
        type: "string",
        label: "Attention",
        default: "comfy kitchen attention",
      },],
      requiredNodes: [],
    };

    const omitted = buildWorkflowGraph(payload, {},);

    expect(omitted["1"]?.inputs?.attention,).toBe("comfy kitchen attention",);

    const explicit = buildWorkflowGraph(payload, { attention: "custom attention", },);

    expect(explicit["1"]?.inputs?.attention,).toBe("custom attention",);
  });

  it("repairs a row that was seeded before the parameters were derived", async () => {
    const graph = await Bun.file(join(SHIPPED_DIR, "txt2img-v1.json",),).json() as Record<string, unknown>;
    await db
      .updateTable("prompt_templates",)
      .set({ payload: jsonStringifyOr({ body: graph, category: "txt2img", parameters: [], requiredNodes: [], },), },)
      .where("id", "=", "txt2img-v1",)
      .execute();

    const outcome = await seedWorkflowLibrary(db, SHIPPED_DIR,);

    expect(outcome.repaired,).toContain("txt2img-v1",);
    const repaired = rowToPayload(await workflowRowById("txt2img-v1",),)!;
    expect(repaired.parameters.length,).toBeGreaterThan(0,);
  });

  it("leaves a row the operator edited alone", async () => {
    const row = await workflowRowById("txt2img-v1",);
    const payload = rowToPayload(row,)!;
    const edited = { ...payload, parameters: [param("prompt", "string", true,),], };
    await db
      .updateTable("prompt_templates",)
      .set({ payload: jsonStringifyOr(edited,), },)
      .where("id", "=", "txt2img-v1",)
      .execute();

    const outcome = await seedWorkflowLibrary(db, SHIPPED_DIR,);

    expect(outcome.repaired,).not.toContain("txt2img-v1",);
    const kept = rowToPayload(await workflowRowById("txt2img-v1",),)!;
    expect(kept.parameters,).toEqual(edited.parameters,);
  });

  it("refreshes a stale seeded row from the changed disk source, in the same process, without clobbering operator edits", async () => {
    await mkdir(".tmp", { recursive: true, },);
    const dir = await mkdtemp(join(".tmp", "wf-stale-",),);
    const id = "stale-prompt-test";
    const graph = (prompt: string, negative: string,) => ({
      "1": { class_type: "TextEncodeQwenImage21", inputs: { prompt, negative_prompt: negative, }, },
      "2": { class_type: "KSampler", inputs: { positive: ["1", 0,], latent: ["1", 2,], }, },
      "3": { class_type: "VAEDecode", inputs: { samples: ["2", 0,], }, },
      "4": { class_type: "SaveImage", inputs: { images: ["3", 0,], }, },
    });

    const writeGraph = async (prompt: string, negative: string,) => {
      await writeFile(join(dir, `${id}.json`,), JSON.stringify(graph(prompt, negative,),),);
    };

    try {
      // Seed the stale (unbound) API-format graph, as a pre-fix deploy did.
      await writeGraph("", "",);
      const first = await seedWorkflowLibrary(db, dir,);
      expect(first.imported,).toContain(id,);

      // Same process, unchanged file: nothing to refresh.
      const unchanged = await seedWorkflowLibrary(db, dir,);
      expect(unchanged.refreshed,).not.toContain(id,);

      // The deployed fix replaces the file on disk; Seed Now (a second seed
      // call, no restart) re-binds the empty prompt inputs from it.
      await writeGraph("{{prompt}}", "{{negative_prompt}}",);
      const refreshed = await seedWorkflowLibrary(db, dir,);
      expect(refreshed.refreshed,).toContain(id,);
      const row = await db.selectFrom("prompt_templates",).selectAll().where("id", "=", id,).executeTakeFirstOrThrow();
      const payload = rowToPayload(row,)!;
      expect(payload.body["1"]?.inputs?.prompt,).toBe("{{prompt}}",);
      expect(payload.body["1"]?.inputs?.negative_prompt,).toBe("{{negative_prompt}}",);
      expect(payload.parameters.map((parameter,) => parameter.name),).toEqual(
        expect.arrayContaining(["prompt", "negative_prompt",],),
      );

      // An operator edit (custom literal prompt) is never overwritten.
      const editedBody = structuredClone(payload.body,);
      (editedBody["1"]!.inputs as Record<string, unknown>).prompt = "operator custom prompt";
      await db.updateTable("prompt_templates",).set({ payload: jsonStringifyOr({ ...payload, body: editedBody, },), },)
        .where("id", "=", id,).execute();

      const afterEdit = await seedWorkflowLibrary(db, dir,);
      expect(afterEdit.refreshed,).not.toContain(id,);
      const kept = rowToPayload(await workflowRowById(id,),)!;
      expect(kept.body["1"]?.inputs?.prompt,).toBe("operator custom prompt",);
    } finally {
      await db.deleteFrom("prompt_templates",).where("id", "=", id,).execute();
      await rm(dir, { recursive: true, force: true, },);
    }
  });
});

describe("stale batch_size refresh", () => {
  it("re-binds a stored literal batch_size 1 to {{batch_size}} via seed, preserving operator literal 2", async () => {
    const dir = await mkdtemp(join(".tmp", "wf-stale-batch-",),);
    const id = "stale-batch-test";
    const graph = (batch: unknown,) => ({
      "1": { class_type: "EmptyLatentImage", inputs: { width: 512, height: 512, batch_size: batch, }, },
      "2": { class_type: "KSampler", inputs: { latent: ["1", 0,], }, },
      "3": { class_type: "VAEDecode", inputs: { samples: ["2", 0,], }, },
      "4": { class_type: "SaveImage", inputs: { images: ["3", 0,], }, },
    });

    const writeGraph = async (batch: unknown,) => {
      await writeFile(join(dir, `${id}.json`,), JSON.stringify(graph(batch,),),);
    };

    try {
      await writeGraph(1,);
      const first = await seedWorkflowLibrary(db, dir,);
      expect(first.imported,).toContain(id,);
      const unchanged = await seedWorkflowLibrary(db, dir,);
      expect(unchanged.refreshed,).not.toContain(id,);
      await writeGraph("{{batch_size}}",);
      const refreshed = await seedWorkflowLibrary(db, dir,);
      expect(refreshed.refreshed,).toContain(id,);
      const row = await workflowRowById(id,);
      const payload = rowToPayload(row,)!;
      expect(payload.body["1"]?.inputs?.batch_size,).toBe("{{batch_size}}",);
      const batchParam = payload.parameters.find((parameter,) => parameter.name === "batch_size");
      expect(batchParam?.default,).toBe(1,);
      expect(batchParam?.type,).toBe("number",);
      const editedBody = structuredClone(payload.body,);
      (editedBody["1"]!.inputs as Record<string, unknown>).batch_size = 2;
      await db.updateTable("prompt_templates",).set({ payload: jsonStringifyOr({ ...payload, body: editedBody, },), },)
        .where("id", "=", id,).execute();

      const afterEdit = await seedWorkflowLibrary(db, dir,);
      expect(afterEdit.refreshed,).not.toContain(id,);
      const kept = rowToPayload(await workflowRowById(id,),)!;
      expect(kept.body["1"]?.inputs?.batch_size,).toBe(2,);
    } finally {
      await db.deleteFrom("prompt_templates",).where("id", "=", id,).execute();
      await rm(dir, { recursive: true, force: true, },);
    }
  });
});

describe("rowToTemplate", () => {
  it("projects a row into a runnable template", async () => {
    const row = await workflowRowById("txt2img-v1",);
    const template = rowToTemplate(row,);
    expect(template,).toBeDefined();
    expect(template?.id,).toBe("txt2img-v1",);
    expect(typeof template?.build,).toBe("function",);
    // The seed stamps txt2img because a bare graph carries no category.
    expect(template?.category,).toBe("txt2img",);
  });

  it("takes the category from the filename when it names one", async () => {
    // A bare graph carries no category, so the seed infers it from the id.
    // Guessing txt2img unconditionally mislabelled img2img, and
    // SDServerEditProvider.execute dispatches on this value.
    await seedWorkflowLibrary(db, SHIPPED_DIR,);
    const stored = await db
      .selectFrom("prompt_templates",)
      .select(["id", "payload",],)
      .where("modality", "=", "workflow",)
      .execute();

    const img2img = stored.find((r,) => r.id === "img2img-v1");
    const parsed = JSON.parse(img2img?.payload ?? "{}",) as { category?: string };
    expect(parsed.category,).toBe("img2img",);

    const registry = new TemplateRegistry();
    await hydrateWorkflowRegistry(db, registry,);
    expect(registry.get("img2img-v1",)?.category,).toBe("img2img",);
  });

  it("refuses to build a graph with unresolved placeholders", () => {
    // A library row declares no parameters, so a run reaches build() with an
    // empty param map. Substituting "" would submit a blank prompt to ComfyUI
    // and return a blank image; this must fail loudly instead.
    const payload: WorkflowPayload = {
      body: { "1": { class_type: "CLIPTextEncode", inputs: { text: "{{prompt}}", }, }, },
      category: "txt2img",
      parameters: [],
      requiredNodes: [],
    };

    expect(() => buildWorkflowGraph(payload, {},)).toThrow(/unresolved placeholders: prompt/,);
  });

  it("builds when every placeholder is supplied", () => {
    const payload: WorkflowPayload = {
      body: { "1": { class_type: "CLIPTextEncode", inputs: { text: "{{prompt}}", }, }, },
      category: "txt2img",
      parameters: [param("prompt", "string", true,),],
      requiredNodes: [],
    };

    const graph = buildWorkflowGraph(payload, { prompt: "a cat", },);
    expect(graph["1"]?.inputs.text,).toBe("a cat",);
  });

  it("leaves an unfilled optional parameter as an empty string", () => {
    // Only a zero-parameter template is rejected. A declared-but-unfilled
    // optional parameter is legitimate and still collapses to "".
    const payload: WorkflowPayload = {
      body: {
        "1": { class_type: "CLIPTextEncode", inputs: { text: "{{prompt}}", negative: "{{neg}}", }, },
      },
      category: "txt2img",
      parameters: [
        param("prompt", "string", true,),
        param("neg", "string", false,),
      ],
      requiredNodes: [],
    };

    const graph = buildWorkflowGraph(payload, { prompt: "a cat", },);
    expect(graph["1"]?.inputs.negative,).toBe("",);
  });

  it("returns null when the stored payload is no longer a workflow", () => {
    const template = rowToTemplate({
      id: "x",
      name: "x",
      description: null,
      model_family: null,
      payload: "not-a-workflow",
      is_default: "not_default",
      enabled: "enabled",
      lora_slots: null,
      min_vram: null,
    },);

    expect(template,).toBeNull();
  });
});

describe("buildWorkflowGraph", () => {
  /**
   * The shipped txt2img graph with the metadata a real template carries.
   *
   * Seeded rows declare no parameters (that is the Phase 1 gap), and a
   * zero-parameter template with placeholders is deliberately rejected — so the
   * substitution tests have to run against a well-formed payload.
   */
  async function declaredPayload(): Promise<WorkflowPayload> {
    const payload = rowToPayload(await workflowRowById("txt2img-v1",),);
    expect(payload,).not.toBeNull();
    return { ...payload as WorkflowPayload, parameters: [param("width", "number", false,),], };
  }

  it("substitutes params and keeps numbers numeric", async () => {
    const graph = buildWorkflowGraph(await declaredPayload(), {
      width: 1024,
      seed: 7,
    },);

    // width lives on EmptyLatentImage, seed on KSampler, in the shipped graph.
    const latent = inputsOf(graph, "EmptyLatentImage",);
    const sampler = inputsOf(graph, "KSampler",);
    expect(latent.width,).toBe(1024,);
    expect(sampler.seed,).toBe(7,);
    expect(typeof latent.width,).toBe("number",);
  });

  it("defaults batch_size to numeric 1 on the row path; caller value wins", async () => {
    const payload = await declaredPayload();
    payload.parameters = [
      ...payload.parameters,
      { name: "batch_size", type: "number", label: "batch_size", default: 1, },
    ];

    const omitted = buildWorkflowGraph(payload, { width: 1024, },);
    expect(inputsOf(omitted, "EmptyLatentImage",).batch_size,).toBe(1,);
    const supplied = buildWorkflowGraph(payload, { width: 1024, batch_size: 3, },);
    expect(inputsOf(supplied, "EmptyLatentImage",).batch_size,).toBe(3,);
  });

  it("drops a non-primitive param rather than stringifying it", async () => {
    const graph = buildWorkflowGraph(await declaredPayload(), { width: { nested: true, }, },);
    expect(inputsOf(graph, "EmptyLatentImage",).width,).not.toBe("[object Object]",);
  });
});

describe("probe checklist fields", () => {
  it("reads back sane defaults on a seeded row", async () => {
    const row = await workflowRowById("txt2img-v1",);
    expect(row.probe_status,).toBe("unprobed",);
    expect(row.params_reviewed,).toBe(0,);
    expect(row.license,).toBeNull();
  });

  it("round-trips checklist updates", async () => {
    const row = await workflowRowById("txt2img-v1",);
    await db
      .updateTable("prompt_templates",)
      .set({ probe_status: "passing", params_reviewed: 1, license: "CC-BY-4.0", },)
      .where("id", "=", row.id,)
      .execute();

    try {
      const stored = await workflowRowById("txt2img-v1",);
      expect(stored.probe_status,).toBe("passing",);
      expect(stored.params_reviewed,).toBe(1,);
      expect(stored.license,).toBe("CC-BY-4.0",);
    } finally {
      await db
        .updateTable("prompt_templates",)
        .set({ probe_status: "unprobed", params_reviewed: 0, license: null, },)
        .where("id", "=", row.id,)
        .execute();
    }
  });
});

describe("hydrateWorkflowRegistry", () => {
  it("registers enabled library rows", async () => {
    const registry = new TemplateRegistry();
    const count = await hydrateWorkflowRegistry(db, registry,);
    expect(count,).toBeGreaterThan(0,);
    expect(registry.listAll().map((t,) => t.id),).toContain("txt2img-v1",);
  });

  it("memoizes so repeated callers share one hydration", async () => {
    resetWorkflowRegistryForTests();
    invalidateWorkflowRegistry();
    const registry = new TemplateRegistry();
    const first = await ensureWorkflowRegistry(db, registry,);
    const second = await ensureWorkflowRegistry(db, registry,);
    expect(second,).toBe(first,);
  });

  it("re-reads the library after invalidation", async () => {
    const registry = new TemplateRegistry();
    await ensureWorkflowRegistry(db, registry,);
    invalidateWorkflowRegistry();
    const reread = await ensureWorkflowRegistry(db, registry,);
    expect(reread,).toBeGreaterThan(0,);
  });

  it("does not register a disabled row", async () => {
    const row = await workflowRowById("txt2img-v1",);
    await db
      .updateTable("prompt_templates",)
      .set({ enabled: "disabled", },)
      .where("id", "=", row.id,)
      .execute();

    try {
      const registry = new TemplateRegistry();
      await hydrateWorkflowRegistry(db, registry,);
      expect(registry.listAll().map((t,) => t.id),).not.toContain(row.id,);
    } finally {
      await db
        .updateTable("prompt_templates",)
        .set({ enabled: "enabled", },)
        .where("id", "=", row.id,)
        .execute();
    }
  });
});
