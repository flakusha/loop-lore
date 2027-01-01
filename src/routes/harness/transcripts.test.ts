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
import { harnessTranscriptSearchRoutes, } from "./transcripts-search";

let fixture: TestDb;
let root: string;

function tmpDir(): string {
  const base = join(process.cwd(), ".tmp",);
  mkdirSync(base, { recursive: true, },);
  return mkdtempSync(join(base, "tx-route-",),);
}

function writeJsonl(path: string, records: unknown[],): void {
  writeFileSync(path, records.map((r,) => typeof r === "string" ? r : JSON.stringify(r,)).join("\n",) + "\n",);
}

function writeOmpFixture(): { parent: string; child: string; changes: string } {
  const parent = join(root, "parent.jsonl",);
  const child = join(root, "children", "child-review.jsonl",);
  mkdirSync(join(root, "children",), { recursive: true, },);
  writeJsonl(parent, [
    { type: "session", id: "parent-session", cwd: "/home/alice/workspace", timestamp: "2026-12-31T00:00:00Z", },
    {
      type: "message",
      id: "p1",
      message: {
        role: "user",
        content: [{ type: "text", text: "parentneedle Bearer abcdefghijklmnopqrstuvwxyz /home/alice/a", },],
      },
    },
    {
      type: "message",
      id: "p2",
      message: { role: "assistant", content: [{ type: "text", text: "parentneedle reply", },], },
    },
  ],);

  writeJsonl(child, [
    {
      type: "session",
      id: "child-session",
      parentSession: "/home/alice/.omp/sessions/parent.jsonl",
      parentSessionId: "parent-session",
      forkTrigger: "task",
      timestamp: "2026-12-31T00:05:00Z",
    },
    {
      type: "message",
      id: "c1",
      message: { role: "assistant", content: [{ type: "text", text: "childneedle reply", },], },
    },
  ],);

  const changes = join(root, "changes.jsonl",);
  writeJsonl(changes, [{ type: "change", },],);
  writeJsonl(join(root, "__advisor.jsonl",), [{ type: "advisor", },],);
  writeJsonl(join(root, "broken.jsonl",), ["{bad",],);
  writeFileSync(join(root, "summary.md",), "# summary\n",);
  mkdirSync(join(root, "blobs",), { recursive: true, },);
  writeFileSync(join(root, "blobs", "a.bin",), "blob",);
  mkdirSync(join(root, "local",), { recursive: true, },);
  writeFileSync(join(root, "local", "run.log",), "log\n",);
  return { parent, child, changes, };
}

function enableOmp(rootDir: string,): void {
  initHarnessTranscriptsSettings({
    enabled: true,
    maxBytes: 1024 * 1024,
    maxTurns: 200,
    redaction: { mode: "strict", redactSecrets: true, redactAbsoluteHomePaths: true, },
    sources: [{ kind: "omp", enabled: true, roots: [rootDir,], },],
  },);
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

  it("lists OMP lineage and sidecar counts and rejects sidecar previews", async () => {
    const files = writeOmpFixture();
    enableOmp(root,);
    const list = await app(fixture.db,).handle(
      new Request("http://local/api/v1/harness/transcripts/sessions?source=omp&limit=5",),
    );

    expect(list.status,).toBe(200,);
    const body = await list.json() as {
      sessions: Array<
        { sessionId: string; label: string; parentSession?: string; parentSessionId?: string; forkTrigger?: string }
      >;
      sidecars: Array<{ kind: string; reason: string; count: number }>;
      sidecarCount: number;
      scanned: number;
    };

    expect(body.sessions.map((s,) => s.sessionId).sort(),).toEqual(["child-session", "parent-session",],);
    const child = body.sessions.find((s,) => s.sessionId === "child-session");
    expect(child,).toMatchObject({ label: "child-review", parentSessionId: "parent-session", forkTrigger: "task", },);
    expect(child?.parentSession,).toContain("REDACTED",);
    expect(child?.parentSession,).not.toContain("alice",);
    expect(body.sidecarCount,).toBe(6,);
    const kinds = body.sidecars.map((s,) => s.kind);
    expect(kinds,).toContain("changes_journal",);
    expect(kinds,).toContain("advisor_sidecar",);
    expect(kinds,).toContain("blobs_directory",);
    expect(kinds,).toContain("log_file",);
    expect(kinds,).toContain("markdown_summary",);
    expect(kinds,).toContain("malformed_jsonl",);
    expect(body.scanned,).toBeGreaterThan(0,);

    const sidecarPreview = await app(fixture.db,).handle(
      new Request("http://local/api/v1/harness/transcripts/preview", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ source: "omp", locator: files.changes, },),
      },),
    );

    expect(sidecarPreview.status,).toBe(400,);
  });

  it("searches and exports sources/imported rows with auth and validation", async () => {
    const files = writeOmpFixture();
    enableOmp(root,);
    const post = (route: string, body: unknown,) =>
      app(fixture.db,).handle(
        new Request(`http://local/api/v1/harness/transcripts/${route}`, {
          method: "POST",
          headers: { "content-type": "application/json", },
          body: JSON.stringify(body,),
        },),
      );

    const found = await post("search", { query: "parentneedle", source: "omp", },);
    expect(found.status,).toBe(200,);
    const foundBody = await found.json() as {
      search: {
        scope: string;
        total: number;
        results: Array<{ excerpt: string; source: string; locatorHash: string }>;
      };
    };

    expect(foundBody.search.scope,).toBe("sources",);
    expect(foundBody.search.total,).toBeGreaterThanOrEqual(2,);
    for (const hit of foundBody.search.results) {
      expect(hit.excerpt,).toContain("parentneedle",);
      expect(hit.excerpt,).not.toContain("abcdefghijklmnopqrstuvwxyz",);
      expect(hit.excerpt,).not.toContain("alice",);
      expect(hit.source,).toBe("omp",);
    }

    const childOnly = await post("search", { query: "childneedle", source: "omp", },);
    expect(childOnly.status,).toBe(200,);
    const childBody = await childOnly.json() as { search: { results: Array<Record<string, unknown>> } };
    expect(childBody.search.results[0],).toMatchObject({ sessionId: "child-session", forkTrigger: "task", },);
    expect(childBody.search.results[0]?.parentSession,).toContain("REDACTED",);

    expect((await post("search", { query: "parentneedle", source: "omp", sessionId: "child-session", },)).status,)
      .toBe(200,);

    expect((await post("search", { query: "", source: "omp", },)).status,).toBe(400,);
    expect((await post("search", { source: "omp", },)).status,).toBe(422,);
    expect((await post("search", { query: "x", source: "nope", },)).status,).toBe(400,);
    expect((await post("search", { query: "x", scope: "nope", },)).status,).toBe(400,);

    const imported = await post("import", { source: "omp", locator: files.parent, },);
    expect(imported.status,).toBe(201,);
    const importedSearch = await post("search", { scope: "imported", query: "parentneedle", },);
    expect(importedSearch.status,).toBe(200,);
    const importedBody = await importedSearch.json() as {
      search: { scope: string; total: number; results: Array<{ scope: string }> };
    };

    expect(importedBody.search.scope,).toBe("imported",);
    expect(importedBody.search.total,).toBeGreaterThanOrEqual(2,);
    expect(importedBody.search.results.every((r,) => r.scope === "imported"),).toBe(true,);

    const noLeak = await post("search", { scope: "imported", query: "parentneedle", source: "opencode", },);
    expect(noLeak.status,).toBe(200,);
    const noLeakBody = await noLeak.json() as { search: { total: number } };
    expect(noLeakBody.search.total,).toBe(0,);

    const all = await post("search", { scope: "all", query: "parentneedle", source: "omp", },);
    expect(all.status,).toBe(200,);
    const allBody = await all.json() as { search: { scope: string; results: Array<{ scope: string }>; total: number } };
    expect(allBody.search.scope,).toBe("all",);
    expect(new Set(allBody.search.results.map((r,) => r.scope),),).toEqual(new Set(["sources", "imported",],),);

    const jsonl = await post("export", {
      source: "omp",
      sessionId: "parent-session",
      format: "jsonl",
      includeChildren: true,
    },);

    expect(jsonl.status,).toBe(200,);
    const jsonlBody = await jsonl.json() as {
      export: {
        format: string;
        content: string;
        lineage: { rootSessionId: string; children: Array<{ sessionId: string }> };
        sessions: Array<{ sessionId: string }>;
      };
    };

    expect(jsonlBody.export.format,).toBe("jsonl",);
    expect(jsonlBody.export.lineage.rootSessionId,).toBe("parent-session",);
    expect(jsonlBody.export.lineage.children.map((c,) => c.sessionId),).toEqual(["child-session",],);
    expect(jsonlBody.export.sessions.length,).toBe(2,);
    expect(jsonlBody.export.content,).toContain("child-session",);
    expect(jsonlBody.export.content,).not.toContain("abcdefghijklmnopqrstuvwxyz",);
    expect(jsonlBody.export.content,).not.toContain("alice",);

    const md = await post("export", {
      source: "omp",
      locator: files.child,
      format: "markdown",
      includeChildren: true,
    },);

    expect(md.status,).toBe(200,);
    const mdBody = await md.json() as {
      export: { format: string; content: string; sessions: Array<{ sessionId: string }> };
    };

    expect(mdBody.export.format,).toBe("markdown",);
    expect(mdBody.export.content,).toContain("# Transcript export",);
    expect(mdBody.export.content,).toContain("## Session parent",);
    expect(mdBody.export.content,).toContain("## Session child-review",);
    expect(mdBody.export.sessions.length,).toBe(2,);

    expect((await post("export", { source: "nope", locator: files.parent, },)).status,).toBe(400,);
    expect((await post("export", { source: "omp", },)).status,).toBe(400,);
    expect((await post("export", { source: "omp", locator: files.parent, format: "xml", },)).status,).toBe(400,);
    expect((await post("export", { source: "omp", locator: "/etc/hostname", },)).status,).toBe(400,);
    expect((await post("export", { source: "omp", locator: files.changes, },)).status,).toBe(400,);
  });

  it("returns 503 for search/export when disabled and 403 for non-admin", async () => {
    const files = writeOmpFixture();
    initHarnessTranscriptsSettings({
      enabled: false,
      maxBytes: 1024 * 1024,
      maxTurns: 200,
      redaction: { mode: "strict", redactSecrets: true, redactAbsoluteHomePaths: true, },
      sources: [],
    },);

    const disabledPost = (route: string, body: unknown,) =>
      app(fixture.db,).handle(
        new Request(`http://local/api/v1/harness/transcripts/${route}`, {
          method: "POST",
          headers: { "content-type": "application/json", },
          body: JSON.stringify(body,),
        },),
      );

    expect((await disabledPost("search", { query: "x", },)).status,).toBe(503,);
    expect((await disabledPost("export", { source: "omp", locator: files.parent, },)).status,).toBe(503,);

    enableOmp(root,);
    const userPost = (route: string, body: unknown,) =>
      app(fixture.db, "user",).handle(
        new Request(`http://local/api/v1/harness/transcripts/${route}`, {
          method: "POST",
          headers: { "content-type": "application/json", },
          body: JSON.stringify(body,),
        },),
      );

    expect((await userPost("search", { query: "x", },)).status,).toBe(403,);
    expect((await userPost("export", { source: "omp", locator: files.parent, },)).status,).toBe(403,);
  });

  it("harnessTranscriptSearchRoutes mounts the same guarded search/export plugin", async () => {
    initHarnessTranscriptsSettings({
      enabled: false,
      maxBytes: 1024 * 1024,
      maxTurns: 200,
      redaction: { mode: "strict", redactSecrets: true, redactAbsoluteHomePaths: true, },
      sources: [],
    },);

    const searchApp = new Elysia()
      .derive(() => ({ userId: "admin-1", userRole: "admin", }))
      .use(harnessTranscriptSearchRoutes({ database: fixture.db, }, "/api/v1",),);

    const res = await searchApp.handle(
      new Request("http://local/api/v1/harness/transcripts/search", {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ query: "x", },),
      },),
    );

    expect(res.status,).toBe(503,);
  });
});
