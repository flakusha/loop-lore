// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Export-SSE barrel tests — mounts exportSseRoutes behind the same
 * derive-auth harness as dice.test.ts and verifies the wiring.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createJobJournal, getJobJournal, INTERRUPTED_BY_RESTART, setJobJournal, } from "../../services/job-journal";
import { createTestDb, destroyTestDb, } from "../../test-utils/create-test-db";
import { exportSseRoutes, } from "./index";
import { restoreExportJob, } from "./job-recovery";

let db: Kysely<DB>;

beforeAll(async () => {
  ({ db, } = await createTestDb());
},);

afterAll(async () => {
  await db.destroy();
},);

/**
 * @param userId optional authenticated user
 */
function makeApp(userId?: string,) {
  const app = new Elysia({ name: "test-export-sse-barrel", },);
  if (userId) {
    app.derive(() => ({ userId, userRole: "user", }));
  }

  return app.use(exportSseRoutes({ database: db, },),);
}

describe("exportSseRoutes barrel", () => {
  test("assembles an Elysia instance", () => {
    expect(makeApp("u1",),).toBeInstanceOf(Elysia,);
  });

  test("registers the start, download, and status surfaces", () => {
    const paths = makeApp("u1",).routes.map((r,) => r.path);
    expect(paths.some((p,) => p.includes("/api/export/progress",)),).toBe(true,);
    expect(paths.some((p,) => p.includes("/api/export/status",)),).toBe(true,);
    expect(paths.some((p,) => p.includes("/api/export/download",)),).toBe(true,);
  });

  test("status lookup for an unknown job returns 404 through the barrel", async () => {
    const res = await makeApp("u1",).handle(
      new Request("http://localhost/api/export/status/job-missing",),
    );

    expect(res.status,).toBe(404,);
  });
});

// ── Restart proof: export status polls back as failed ─────────

describe("GET /api/export/status/:jobId after a restart", () => {
  test("a journaled in-flight export polls as failed after boot restore", async () => {
    const fixture = await createTestDb();
    const jobId = `ex-route-${crypto.randomUUID()}`;
    setJobJournal(createJobJournal(fixture.db,),);
    try {
      const record = {
        id: jobId,
        userId: "user-restart-export",
        status: "processing",
        progress: 3,
        total: 10,
        currentStep: "Exporting chats...",
        createdAt: new Date().toISOString(),
      };

      // Journal the in-flight job the way the live store does — the job is
      // NOT in this process's Map (post-restart state).
      getJobJournal()!.put({
        id: record.id,
        kind: "export_sse",
        ownerId: record.userId,
        status: record.status,
        payload: record,
      },);

      await getJobJournal()!.flush();
      const app = makeApp(record.userId,);

      // Old behaviour: before the restore the poll 404s.
      const before = await app.handle(new Request(`http://localhost/api/export/status/${jobId}`,),);
      expect(before.status,).toBe(404,);

      restoreExportJob(record,);

      const res = await app.handle(new Request(`http://localhost/api/export/status/${jobId}`,),);
      expect(res.status,).toBe(200,);
      const body = await res.json() as {
        status: string;
        error?: string;
        createdAt: string;
        completedAt?: string;
      };

      expect(body.status,).toBe("failed",);
      expect(body.error,).toBe(INTERRUPTED_BY_RESTART,);
      expect(Number.isNaN(Date.parse(body.createdAt,),),).toBe(false,);
      expect(Number.isNaN(Date.parse(body.completedAt ?? "",),),).toBe(false,);
    } finally {
      setJobJournal(undefined,);
      await destroyTestDb(fixture,);
    }
  });
});
