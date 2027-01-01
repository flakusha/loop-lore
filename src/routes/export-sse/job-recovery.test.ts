// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the export-SSE journal write-through and boot restore.
 *
 * Resource contract: every test owns a per-test in-memory DB via
 * `createTestDb()` in `beforeEach` + `destroyTestDb(fixture)` in `afterEach`;
 * the module-level job journal is wired to that DB in `beforeEach` and
 * unwired in `afterEach`; unique job ids — the process-global export Map is
 * exercised through unique ids only.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createJobJournal, getJobJournal, INTERRUPTED_BY_RESTART, setJobJournal, } from "../../services/job-journal";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { isExportJobRecord, restoreExportJob, } from "./job-recovery";
import { jobs, releaseExportJob, settleExportJob, storeExportJob, } from "./jobs";
import type { ExportJob, } from "./types";

function job(id: string, overrides: Partial<ExportJob> = {},): ExportJob {
  return {
    id,
    userId: "user-1",
    status: "processing",
    progress: 3,
    total: 10,
    currentStep: "Exporting chats...",
    createdAt: new Date(),
    ...overrides,
  };
}

async function row(db: Kysely<DB>, id: string,): Promise<Record<string, unknown> | undefined> {
  const rows = await db.selectFrom("background_jobs",).selectAll().where("id", "=", id,).execute();
  return rows[0];
}

describe("export_sse journal", () => {
  let fixture: TestDb;

  beforeEach(async () => {
    fixture = await createTestDb();
    setJobJournal(createJobJournal(fixture.db,),);
  },);

  afterEach(async () => {
    setJobJournal(undefined,);
    await destroyTestDb(fixture,);
  },);

  test("storeExportJob journals kind=export_sse with ISO dates, never zipBuffer", async () => {
    storeExportJob(job("ej-1", { zipBuffer: Buffer.from("zip",), },),);
    await getJobJournal()!.flush();
    const r = await row(fixture.db, "ej-1",);
    expect(r?.kind,).toBe("export_sse",);
    const payload = JSON.parse(String(r?.payload,),) as Record<string, unknown>;
    expect(payload.status,).toBe("processing",);
    expect(typeof payload.createdAt,).toBe("string",);
    expect("zipBuffer" in payload,).toBe(false,);
    expect(jobs.get("ej-1",),).toBeDefined();
  });

  test("releaseExportJob drops the row directly", async () => {
    storeExportJob(job("ej-4",),);
    releaseExportJob("ej-4",);
    await getJobJournal()!.flush();
    expect(await row(fixture.db, "ej-4",),).toBeUndefined();
  });

  test("settleExportJob releases the row after completion", async () => {
    const j = job("ej-2",);
    storeExportJob(j,);
    j.status = "completed";
    j.completedAt = new Date();
    settleExportJob(j,);
    await getJobJournal()!.flush();
    expect(await row(fixture.db, "ej-2",),).toBeUndefined();
  });

  test("settleExportJob releases the row after failure and stamps completedAt", async () => {
    const j = job("ej-3",);
    storeExportJob(j,);
    j.status = "failed";
    expect(j.completedAt,).toBeUndefined();
    settleExportJob(j,);
    expect(j.completedAt,).toBeDefined();
    await getJobJournal()!.flush();
    expect(await row(fixture.db, "ej-3",),).toBeUndefined();
  });
});

describe("restoreExportJob", () => {
  let fixture: TestDb;

  beforeEach(async () => {
    fixture = await createTestDb();
    setJobJournal(createJobJournal(fixture.db,),);
  },);

  afterEach(async () => {
    setJobJournal(undefined,);
    await destroyTestDb(fixture,);
  },);

  test("an in-flight record comes back failed, readable in the Map, row deleted", async () => {
    const restored = restoreExportJob({
      id: "er-1",
      userId: "user-1",
      status: "processing",
      progress: 3,
      total: 10,
      currentStep: "Exporting chats...",
      createdAt: new Date().toISOString(),
    },);

    await getJobJournal()!.flush();

    expect(restored.status,).toBe("failed",);
    expect(restored.error,).toBe(INTERRUPTED_BY_RESTART,);
    expect(restored.completedAt,).toBeDefined();
    expect(jobs.get("er-1",)?.status,).toBe("failed",);
    expect(await row(fixture.db, "er-1",),).toBeUndefined();
  });

  test("the guard rejects malformed payloads", () => {
    expect(isExportJobRecord(null,),).toBe(false,);
    expect(isExportJobRecord({},),).toBe(false,);
    expect(isExportJobRecord({ status: "processing", },),).toBe(false,);
    const ok: unknown = {
      id: "x",
      userId: "u",
      status: "queued",
      progress: 0,
      total: 0,
      currentStep: "s",
      createdAt: new Date().toISOString(),
    };

    expect(isExportJobRecord(ok,),).toBe(true,);
  });
});
