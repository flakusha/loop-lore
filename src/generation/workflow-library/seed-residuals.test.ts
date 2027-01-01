// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Seed residuals (P4P5 review L5 + M1(b)-lite verification):
 *
 * - L5: the seed probes the FINAL parameter set (`parametersForSpec`
 *   output), not only the derived set. A full seed-level spec test is
 *   blocked by `loadWorkflowBindings` rejecting UI-format graphs beside
 *   a spec (config validation requires an API-valid graph), so L5 is
 *   pinned at the exact composition `seed.ts` runs after the probe:
 *   `parametersForSpec` -> `comboErrors` over the final set.
 * - M1(b)-lite: no defaults-membership gating (operator policy,
 *   deferred). Instead the round-2 warn fires when a converted
 *   video/audio row lands under the txt2img category fallback —
 *   asserted here via the recording transport, plus the stored row
 *   keeps the fallback category.
 *
 * RESOURCE CONTRACT: the L5 case is pure (in-memory graph/spec). The M1
 * case owns a per-test in-memory DB plus a `mkdtemp` dir under `.tmp/`
 * removed in `finally`; the seed owner cache is reset on both sides so
 * it neither inherits nor leaks an owner id.
 */
import { Database, } from "bun:sqlite";
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { Kysely, } from "kysely";
import { randomUUID, } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile, } from "node:fs/promises";
import { join, } from "node:path";
import type { DB, } from "../../db/schema";
import type { TemplateParameter, } from "../../image-edit/types";
import { createLogger, getLogger, setGlobalLogger, } from "../../logger";
import type { LogEntry, Transport, } from "../../logger/types";
import { createTestDb, destroyTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import type { ApiGraph, ObjectInfoSnapshot, } from "../comfyui-converter/types";
import { comboErrors, } from "../comfyui-params/probe";
import { parametersForSpec, } from "./binding-config";
import type { WorkflowBindingSpec, } from "./bindings";
import { resetSeedOwnerForTests, seedWorkflowLibrary, } from "./seed";

/** Entries captured by the recording transport (registered once below). */
let captured: LogEntry[] = [];

setGlobalLogger(createLogger({ level: "warn", console: false, },),);
const captureTransport: Transport = {
  name: "seed-residuals-capture",
  write: (entry: LogEntry,) => {
    captured.push(entry,);
    return Promise.resolve();
  },
  flush: () => Promise.resolve(),
};

getLogger().addTransport(captureTransport,);

describe("seed L5: final parameter set combo membership", () => {
  it("a spec-declared select outside its combo options is named by comboErrors over the final set", () => {
    const graph: ApiGraph = {
      "1": { class_type: "ControlNetLoader", inputs: { control_net_name: "{{control_net_name}}", }, },
      "2": { class_type: "SaveImage", inputs: { images: ["1", 0,], }, },
    };

    const snapshot: ObjectInfoSnapshot = {
      ControlNetLoader: {
        input: { required: { control_net_name: [["model.safetensors",],], }, },
        input_order: { required: ["control_net_name",], },
      },
      SaveImage: {
        input: { required: { images: ["IMAGE",], }, },
        input_order: { required: ["images",], },
      },
    };

    const bindings = [{ nodeId: "1", inputName: "control_net_name", parameterName: "control_net_name", },];

    const derived: TemplateParameter[] = [{
      name: "control_net_name",
      type: "string",
      label: "control_net_name",
      default: "model.safetensors",
    },];

    // Derived-only check is clean (the old L5 bypass)...
    expect(comboErrors({ graph, snapshot, bindings, parameters: derived, },),).toEqual([],);

    // ...but the spec-declared final set carries an out-of-options default.
    const spec: WorkflowBindingSpec = {
      parameters: [{
        name: "control_net_name",
        type: "select",
        label: "control_net_name",
        default: "missing.safetensors",
        options: [{ label: "model.safetensors", value: "model.safetensors", },],
      },],
      bindings: [{
        kind: "scalar",
        parameter: "control_net_name",
        target: { node: "1", input: "control_net_name", },
      },],
    };

    const finalParameters = parametersForSpec(spec, derived, "augment",);
    const errors = comboErrors({ graph, snapshot, bindings, parameters: finalParameters, },);
    expect(errors,).toEqual([
      'combo-not-in-options: 1.control_net_name (ControlNetLoader) "missing.safetensors"',
    ],);
  });
});

describe("seed M1(b)-lite: converted video warn-log fires", () => {
  let ownDb: Kysely<DB>;
  let ownSqlite: Database;

  beforeEach(async () => {
    // Fresh root logger per test: sibling suites (or the preload guard)
    // may swap the global logger between files, which would drop the
    // module-load capture transport. Re-installing here is deterministic.
    setGlobalLogger(createLogger({ level: "warn", console: false, },),);
    getLogger().addTransport(captureTransport,);
    captured = [];
    const made = await createTestDb();
    ownDb = made.db;
    ownSqlite = made.sqlite;
    await insertUsers(ownDb, `admin-${randomUUID()}`, "Admin", {
      id: `admin-${randomUUID()}`,
      role: "admin",
    },);

    // Seed caches the owner id module-level: a sibling suite may have
    // cached an owner that does not exist in this fresh DB (FK failure).
    resetSeedOwnerForTests();
  },);

  afterEach(async () => {
    resetSeedOwnerForTests();
    await destroyTestDb({ db: ownDb, sqlite: ownSqlite, },);
  },);

  it("warns when a converted video row takes the txt2img fallback (no defaults gating)", async () => {
    await mkdir(".tmp", { recursive: true, },);
    const dir = await mkdtemp(join(".tmp", "wf-seed-m1-",),);
    try {
      await writeFile(
        join(dir, "my-h3-video.json",),
        JSON.stringify({
          nodes: [
            { id: 1, type: "CLIPTextEncode", widgets_values_named: { text: "hello", }, },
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

      await getLogger().flush();
      captured = [];
      const outcome = await seedWorkflowLibrary(ownDb, dir,);
      await getLogger().flush();

      expect(outcome.imported,).toContain("my-h3-video",);
      const warns = captured.filter((entry,) =>
        entry.message === "converted non-image workflow seeded under txt2img category fallback"
      );

      expect(warns,).toHaveLength(1,);
      expect(warns[0]?.meta,).toMatchObject({ id: "my-h3-video", outputKind: "video", category: "txt2img", },);

      const row = await ownDb
        .selectFrom("prompt_templates",)
        .select("payload",)
        .where("id", "=", "my-h3-video",)
        .executeTakeFirstOrThrow();

      const payload = JSON.parse(row.payload,) as { category?: string };
      expect(payload.category,).toBe("txt2img",);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });
});
