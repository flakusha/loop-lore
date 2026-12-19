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

  it("lists sources and sessions and rejects bad sources", async () => {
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

    const src = await app(fixture.db,).handle(new Request("http://local/api/v1/harness/transcripts/sources",),);
    expect(src.status,).toBe(200,);
    const srcBody = await src.json() as { sources: Array<{ kind: string; available: boolean }> };
    expect(srcBody.sources[0]?.kind,).toBe("omp",);
    expect(srcBody.sources[0]?.available,).toBe(true,);

    const badSource = await app(fixture.db,).handle(
      new Request("http://local/api/v1/harness/transcripts/sessions?source=nope",),
    );

    expect(badSource.status,).toBe(400,);

    const list = await app(fixture.db,).handle(
      new Request("http://local/api/v1/harness/transcripts/sessions?source=omp&limit=5",),
    );

    expect(list.status,).toBe(200,);
    const listBody = await list.json() as { sessions: Array<{ sessionId: string }> };
    expect(listBody.sessions.length,).toBe(1,);
  });

  it("rejects bad preview and import payloads and reads imports by id", async () => {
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

    const post = (route: string, body: unknown,) =>
      app(fixture.db,).handle(
        new Request(`http://local/api/v1/harness/transcripts/${route}`, {
          method: "POST",
          headers: { "content-type": "application/json", },
          body: JSON.stringify(body,),
        },),
      );

    expect((await post("preview", { source: "nope", locator: file, },)).status,).toBe(400,);
    expect((await post("import", { source: "nope", locator: file, },)).status,).toBe(400,);
    // A locator outside the configured roots throws inside the handler catch.
    expect((await post("preview", { source: "omp", locator: "/etc/hostname", },)).status,).toBe(400,);
    expect((await post("import", { source: "omp", locator: "/etc/hostname", },)).status,).toBe(400,);

    const imported = await post("import", { source: "omp", locator: file, },);
    expect(imported.status,).toBe(201,);
    const importedBody = await imported.json() as { imported: { id: string } };

    const got = await app(fixture.db,).handle(
      new Request(`http://local/api/v1/harness/transcripts/imports/${importedBody.imported.id}`,),
    );

    expect(got.status,).toBe(200,);

    const missing = await app(fixture.db,).handle(
      new Request("http://local/api/v1/harness/transcripts/imports/does-not-exist",),
    );

    expect(missing.status,).toBe(404,);
  });
});
