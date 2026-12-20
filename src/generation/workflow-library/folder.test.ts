// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Folder-pointer resolution and folder seeding: env > system_config >
 * shipped default, missing folders fall back without throwing, and a
 * UI-format file in the operator folder converts + seeds like a shipped
 * file (same fixture shape as seed-hydrate.test.ts).
 */
import { Database, } from "bun:sqlite";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, } from "bun:test";
import { Kysely, } from "kysely";
import { existsSync, } from "node:fs";
import { mkdtemp, rm, writeFile, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, resolve, } from "node:path";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { resetWorkflowLoaderForTests, } from "../workflow-loader/loader";
import {
  DEFAULT_WORKFLOWS_DIR,
  resolveConfiguredWorkflowsDir,
  resolveWorkflowDirs,
  validateWorkflowsDir,
  WORKFLOWS_DIR_ENV,
  WORKFLOWS_DIR_KEY,
} from "./folder";
import { resetSeedOwnerForTests, seedWorkflowLibrary, } from "./seed";

let db: Kysely<DB>;
let sqlite: Database;
const savedEnv = process.env[WORKFLOWS_DIR_ENV];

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

beforeEach(async () => {
  delete process.env[WORKFLOWS_DIR_ENV];
  await db.deleteFrom("system_config",).execute();
  await db.deleteFrom("prompt_templates",).execute();
  resetSeedOwnerForTests();
},);

afterEach(async () => {
  if (savedEnv === undefined) { delete process.env[WORKFLOWS_DIR_ENV]; }
  else { process.env[WORKFLOWS_DIR_ENV] = savedEnv; }

  resetWorkflowLoaderForTests();
},);

/** Point the pointer at a folder through the system_config row. */
async function setRow(dir: string,) {
  await db.insertInto("system_config",).values({ key: WORKFLOWS_DIR_KEY, value: dir, },).execute();
}

describe("resolveConfiguredWorkflowsDir", () => {
  it("is null when neither env nor the row is set", async () => {
    expect(await resolveConfiguredWorkflowsDir(db, {},),).toBeNull();
  });

  it("reads the system_config row", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wf-folder-",),);
    try {
      await setRow(dir,);
      expect(await resolveConfiguredWorkflowsDir(db, {},),).toEqual({ dir: resolve(dir,), source: "system_config", },);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  it("env wins over the system_config row", async () => {
    await setRow("/somewhere/from-db",);
    expect(await resolveConfiguredWorkflowsDir(db, { [WORKFLOWS_DIR_ENV]: "/somewhere/from-env", },),)
      .toEqual({ dir: resolve("/somewhere/from-env",), source: "env", },);
  });
});

describe("resolveWorkflowDirs", () => {
  it("falls back to the shipped corpus when unset", async () => {
    expect(await resolveWorkflowDirs(db, { env: {}, },),).toEqual([resolve(DEFAULT_WORKFLOWS_DIR,),],);
  });

  it("puts a usable operator folder first, shipped corpus second", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wf-folder-",),);
    try {
      await setRow(dir,);
      expect(await resolveWorkflowDirs(db, { env: {}, },),)
        .toEqual([resolve(dir,), resolve(DEFAULT_WORKFLOWS_DIR,),],);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  it("drops a missing operator folder instead of throwing (boot invariant)", async () => {
    await setRow(join(tmpdir(), "wf-folder-gone-", String(Date.now(),),),);
    expect(await resolveWorkflowDirs(db, { env: {}, },),).toEqual([resolve(DEFAULT_WORKFLOWS_DIR,),],);
  });

  it("anchors the shipped corpus to the repo, independent of cwd", async () => {
    const prev = process.cwd();
    const foreign = await mkdtemp(join(tmpdir(), "wf-cwd-",),);
    process.chdir(foreign,);
    try {
      const dirs = await resolveWorkflowDirs(db, { env: {}, },);
      expect(dirs,).toEqual([DEFAULT_WORKFLOWS_DIR,],);
      expect(existsSync(join(DEFAULT_WORKFLOWS_DIR, "sdxl-v1.json",),),).toBe(true,);
    } finally {
      process.chdir(prev,);
      await rm(foreign, { recursive: true, force: true, },);
    }
  });

  it("an explicit directory is the only scan dir", async () => {
    expect(await resolveWorkflowDirs(db, { explicit: "/tmp/only-this", },),).toEqual(["/tmp/only-this",],);
  });
});

describe("validateWorkflowsDir", () => {
  it("accepts an existing directory", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wf-folder-",),);
    try {
      expect(await validateWorkflowsDir(dir,),).toEqual({ ok: true, dir: resolve(dir,), },);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });

  it("rejects empty, NUL, root, missing, and file paths", async () => {
    expect((await validateWorkflowsDir("",)).ok,).toBe(false,);
    expect((await validateWorkflowsDir("  ",)).ok,).toBe(false,);
    expect((await validateWorkflowsDir("/tmp/a\0b",)).ok,).toBe(false,);
    expect((await validateWorkflowsDir("/",)).ok,).toBe(false,);
    expect((await validateWorkflowsDir(join(tmpdir(), "wf-nope-", String(Date.now(),),),)).ok,).toBe(false,);
    const file = join(tmpdir(), `wf-file-${String(Date.now(),)}.json`,);
    await writeFile(file, "{}",);
    try {
      expect((await validateWorkflowsDir(file,)).ok,).toBe(false,);
    } finally {
      await rm(file, { force: true, },);
    }
  });
});

describe("seed from the operator folder", () => {
  it("converts a UI-format file and seeds it alongside the shipped corpus", async () => {
    const dir = await mkdtemp(join(tmpdir(), "wf-folder-ui-",),);
    try {
      await writeFile(
        join(dir, "folder-ui-image.json",),
        JSON.stringify({
          nodes: [
            { id: 1, type: "CLIPTextEncode", widgets_values_named: { text: "{{prompt}}", }, },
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

      await setRow(dir,);

      const outcome = await seedWorkflowLibrary(db,);
      expect(outcome.imported,).toContain("folder-ui-image",);

      const row = await db.selectFrom("prompt_templates",).selectAll()
        .where("id", "=", "folder-ui-image",).executeTakeFirst();

      expect(row?.modality,).toBe("workflow",);
      const payload = JSON.parse(String(row?.payload,),) as {
        body: Record<string, unknown>;
        parameters: { name: string }[];
      };

      expect(Object.keys(payload.body,).length,).toBeGreaterThan(0,);
      expect(payload.parameters.map((p,) => p.name),).toContain("prompt",);
    } finally {
      await rm(dir, { recursive: true, force: true, },);
    }
  });
});
