// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the boot reconciliation of journaled background jobs.
 *
 * Resource contract: every test owns a per-test in-memory DB via
 * `createTestDb()` in `beforeEach` + `destroyTestDb(fixture)` in
 * `afterEach`; rows are seeded with unique ids directly into
 * `background_jobs`; the stub logger and restore hooks are per test — no
 * ordering dependence, no module-global mutation.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import type { Logger, } from "../logger";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import {
  type JournaledJobRow,
  reconcileJournaledJobs,
  type RestoreOutcome,
} from "./job-journal-recovery";

function makeLogger(): Logger {
  const stub = {
    trace: () => {},
    debug: () => {},
    info: () => {},
    warn: () => {},
    error: () => {},
    fatal: () => {},
    child: () => stub,
    addTransport: () => {},
    setBindings: () => {},
    setLevel: () => {},
    flush: async () => {},
  };

  return stub;
}

async function seedRow(
  db: Kysely<DB>,
  id: string,
  overrides: Partial<{ kind: string; payload: string; owner_slug: string | null; created_at: string }> = {},
): Promise<void> {
  await db.insertInto("background_jobs",).values({
    id,
    kind: overrides.kind ?? "video",
    owner_id: "user-1",
    owner_slug: overrides.owner_slug ?? "boot-instance",
    status: "pending",
    payload: overrides.payload ?? "{}",
    created_at: overrides.created_at ?? "2026-11-27T00:00:00.000Z",
    updated_at: "2026-11-27T00:00:00.000Z",
  },).execute();
}

describe("reconcileJournaledJobs", () => {
  let fixture: TestDb;
  let db: Kysely<DB>;

  beforeEach(async () => {
    fixture = await createTestDb();
    db = fixture.db;
  },);

  afterEach(async () => {
    await destroyTestDb(fixture,);
  },);

  const reconcile = (restore: Parameters<typeof reconcileJournaledJobs>[0]["restore"] = {},) =>
    reconcileJournaledJobs({ database: db, logger: makeLogger(), instanceSlug: "boot-instance", restore, },);

  test("counts each outcome and deletes the non-resumed rows", async () => {
    await seedRow(db, "row-resume",);
    await seedRow(db, "row-fail", { created_at: "2026-11-27T00:00:01.000Z", },);
    await seedRow(db, "row-bad", { payload: "{not json", created_at: "2026-11-27T00:00:02.000Z", },);
    // An unknown kind cannot be seeded: the migration CHECK-constrains the
    // kind column, so the unknown-kind branch is only reachable on a legacy
    // table — covered below by the no-hook case.

    const restore = {
      video: (job: JournaledJobRow,): RestoreOutcome => job.id === "row-resume" ? "resumed" : "interrupted",
    };

    const summary = await reconcile(restore,);
    expect(summary,).toEqual({ resumed: 1, interrupted: 1, invalid: 1, },);

    const left = await db.selectFrom("background_jobs",).selectAll().execute();
    expect(left.map((row,) => row.id),).toEqual(["row-resume",],);
  });

  test("a kind with no restore hook is invalid", async () => {
    await seedRow(db, "row-no-hook", { kind: "matting", },);
    const summary = await reconcile({},);
    expect(summary,).toEqual({ resumed: 0, interrupted: 0, invalid: 1, },);
    expect(await db.selectFrom("background_jobs",).selectAll().execute(),).toEqual([],);
  });

  test("a restore function's throw propagates", async () => {
    await seedRow(db, "row-throw",);
    const failure = new Error("restore exploded",);
    await expect(reconcile({
      video: () => {
        throw failure;
      },
    },),).rejects.toBe(failure,);
  });
});
