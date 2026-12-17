// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { Elysia, } from "elysia";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import {
  initHarnessTranscriptsSettings,
  resetHarnessTranscriptsSettings,
} from "../../integrations/harness/admin-settings";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { harnessTranscriptRoutes, } from "./transcripts";

let fixture: TestDb;
let root: string;

function tmpDir(): string {
  const base = join(process.cwd(), ".tmp",);
  mkdirSync(base, { recursive: true, },);
  return mkdtempSync(join(base, "tx-route-",),);
}

function app(db: TestDb["db"], role = "admin",) {
  return new Elysia()
    .derive(() => ({ userId: "admin-1", userRole: role, }))
    .use(harnessTranscriptRoutes({ database: db, }, "/api/v1",),);
}

beforeEach(async () => {
  fixture = await createTestDb();
  root = tmpDir();
  resetHarnessTranscriptsSettings();
},);

afterEach(async () => {
  resetHarnessTranscriptsSettings();
  rmSync(root, { recursive: true, force: true, },);
  await destroyTestDb(fixture,);
},);

describe("harness transcript routes", () => {
  it("returns 503 when disabled", async () => {
    initHarnessTranscriptsSettings({
      enabled: false,
      maxBytes: 1024 * 1024,
      maxTurns: 200,
      redaction: { mode: "strict", redactSecrets: true, redactAbsoluteHomePaths: true, },
      sources: [],
    },);

    const res = await app(fixture.db,).handle(new Request("http://local/api/v1/harness/transcripts/sources",),);
    expect(res.status,).toBe(503,);
  });

  it("denies non-admin role", async () => {
    initHarnessTranscriptsSettings({
      enabled: true,
      maxBytes: 1024 * 1024,
      maxTurns: 200,
      redaction: { mode: "strict", redactSecrets: true, redactAbsoluteHomePaths: true, },
      sources: [],
    },);

    const res = await app(fixture.db, "user",).handle(new Request("http://local/api/v1/harness/transcripts/sources",),);
    expect(res.status,).toBe(403,);
  });

  it("preview does not write DB rows", async () => {
    const file = join(root, "s.jsonl",);
    writeFileSync(
      file,
      JSON.stringify({
        type: "message",
        id: "m1",
        timestamp: "t1",
        message: { role: "assistant", content: [{ type: "text", text: "hi", },], },
      },) + "\n",
    );

    initHarnessTranscriptsSettings({
      enabled: true,
      maxBytes: 1024 * 1024,
      maxTurns: 200,
      redaction: { mode: "strict", redactSecrets: true, redactAbsoluteHomePaths: true, },
      sources: [{ kind: "omp", enabled: true, roots: [root,], },],
    },);

    const res = await app(fixture.db,).handle(
      new Request("http://local/api/v1/harness/transcripts/preview", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ source: "omp", locator: file, },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { preview: { turns: unknown[] } };
    expect(body.preview.turns.length,).toBe(1,);
    const rows = await fixture.db.selectFrom("harness_external_transcripts",).selectAll().execute();
    expect(rows.length,).toBe(0,);
  });

  it("import is idempotent by source+locatorHash+contentSha256", async () => {
    const file = join(root, "s.jsonl",);
    writeFileSync(
      file,
      JSON.stringify({
        type: "message",
        id: "m1",
        timestamp: "t1",
        message: { role: "assistant", content: [{ type: "text", text: "hi", },], },
      },) + "\n",
    );

    initHarnessTranscriptsSettings({
      enabled: true,
      maxBytes: 1024 * 1024,
      maxTurns: 200,
      redaction: { mode: "strict", redactSecrets: true, redactAbsoluteHomePaths: true, },
      sources: [{ kind: "omp", enabled: true, roots: [root,], },],
    },);

    const req = () =>
      new Request("http://local/api/v1/harness/transcripts/import", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ source: "omp", locator: file, },),
      },);

    const r1 = await app(fixture.db,).handle(req(),);
    const r2 = await app(fixture.db,).handle(req(),);
    expect(r1.status,).toBe(201,);
    expect(r2.status,).toBe(200,);
    const b2 = await r2.json() as { deduped: boolean };
    expect(b2.deduped,).toBe(true,);
    const rows = await fixture.db.selectFrom("harness_external_transcripts",).selectAll().execute();
    expect(rows.length,).toBe(1,);
  });
});
