// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * pendingWorkflows: files with no library row yet, listed in scan order.
 * The existing-row fixture pins that rows already in prompt_templates are
 * excluded via the single batched IN lookup (not one query per file).
 */
import { afterAll, beforeEach, describe, expect, it, } from "bun:test";
import { mkdtemp, rm, writeFile, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { createTestDb, destroyTestDb, } from "../../test-utils/create-test-db";
import type { TestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { pendingWorkflows, } from "./folder";

/** Minimal valid graph: a loader feeding a terminal SaveImage sink. */
const GRAPH = {
  "1": { inputs: { text: "{{prompt}}", }, class_type: "CLIPTextEncode", },
  "2": { inputs: { clip: ["1", 0,], filename_prefix: "x", }, class_type: "SaveImage", },
};

describe("pendingWorkflows", () => {
  let fixture: TestDb;
  let dir: string;
  let ownerId: string;

  beforeEach(async () => {
    fixture = await createTestDb();
    // owner_id parent for the seeded library rows.
    ownerId = await insertUsers(fixture.db, "pending-owner", "Pending Owner",);
    dir = await mkdtemp(join(tmpdir(), "wf-pending-",),);
  },);

  afterAll(async () => {
    await rm(dir, { recursive: true, force: true, },);
    await destroyTestDb(fixture,);
  },);

  /** Seed a library row so `id.json` in the scan dir already exists. */
  async function seedLibraryRow(id: string,): Promise<void> {
    await fixture.db.insertInto("prompt_templates",).values({
      id,
      owner_id: ownerId,
      name: id,
      modality: "workflow",
      payload: JSON.stringify(GRAPH,),
    } as never,).execute();
  }

  it("skips files whose id already has a library row and keeps scan order", async () => {
    await seedLibraryRow("seeded-alpha",);
    await writeFile(join(dir, "seeded-alpha.json",), JSON.stringify(GRAPH,),);
    await writeFile(join(dir, "beta-api.json",), JSON.stringify(GRAPH,),);
    await writeFile(join(dir, "gamma-broken.json",), "{ not json",);

    const pending = await pendingWorkflows(fixture.db, [dir,],);

    expect(pending,).toEqual([
      { id: "beta-api", file: "beta-api.json", dir, format: "api", },
      { id: "gamma-broken", file: "gamma-broken.json", dir, format: "invalid", },
    ],);
  });

  it("returns nothing when no files exist", async () => {
    expect(await pendingWorkflows(fixture.db, [dir, "/definitely/missing",],),).toEqual([],);
  });
});
