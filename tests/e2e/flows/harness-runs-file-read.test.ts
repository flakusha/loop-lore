// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * E2E: Harness runs filters + sandbox single-file read over HTTP.
 *
 * Drives the admin-gated `/api/v1/harness/runs` listing and the
 * `/api/v1/harness/runs/:runId/file` reader against a REAL test server:
 *   - the runs listing filters by `?model`, `?profile`, `?result` (AND
 *     semantics), excludes `profile: null` internal runs from profile
 *     filters, and denies non-admin callers;
 *   - the single-file read serves real sandbox content capped at 64 KiB,
 *     refuses binaries/directories/traversal/escaping symlinks with 400,
 *     missing files / runs / sandboxes with 404, and non-admins with 403.
 *
 * The sandbox follows the `files.test.ts` contract exactly: the run's
 * worktree ref must resolve via the worktree lister to a directory under the
 * canonical `<repoRoot>/tree/`, so the fixture lives in the gitignored
 * `tree/` of THIS worktree (never in `.tmp/`), wired through
 * `setTurnWorktreeListerForTests`. The exec log is parked in an OS temp dir
 * (deliberate isolation: the test server must never see a real worktree log).
 * `afterAll` removes both — no fixture dir is ever left behind.
 */

import { appendExecLog, resetExecLogCounters, resetExecLogPath, setExecLogPath, } from "@/harness/exec-log";
import type { HarnessRunRecord, } from "@/harness/types";
import { setTurnWorktreeListerForTests, } from "@/integrations/harness/repo-access/principal-scope";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, resolve, } from "node:path";
import { type ApiClient, createClient, } from "../helpers/client";
import { SEED, seedUsers, } from "../helpers/seed";
import { createTestServer, type TestServer, } from "../helpers/server";

const RUNS = "/api/v1/harness/runs";

/** Branch ref the fixture sandbox answers for (single segment, no separators). */
const BRANCH = "hrread-e2e";

/** A minimal valid record; tests stamp the varying fields on top. */
function record(runId: string, overrides: Partial<HarnessRunRecord>,): HarnessRunRecord {
  return {
    runId,
    ts: "2026-12-14T00:00:00Z",
    runMs: 10,
    task: "chat",
    taskType: "chat",
    model: "claude-x",
    tools: [],
    toolCount: 0,
    pattern: "none",
    patternDetail: "",
    result: "ok",
    error: null,
    toolingGap: null,
    costUsd: null,
    tokensIn: 0,
    tokensOut: 0,
    branch: overrides.worktreeRef ?? null,
    pid: 1,
    gitSha: null,
    msg: null,
    turnId: null,
    profile: null,
    worktreeRef: null,
    ...overrides,
  };
}

describe("Harness runs filters + sandbox file read E2E", () => {
  let server: TestServer;
  let admin: ApiClient;
  let user: ApiClient;
  let logDir = "";
  let sandboxParent = "";
  let sandboxRoot = "";

  beforeAll(async () => {
    server = await createTestServer({ auth: { required: true, }, },);
    await seedUsers(server.db,);
    admin = createClient(server.url,);
    user = createClient(server.url,);
    await admin.loginAs(SEED.admin.username, SEED.admin.password,);
    await user.loginAs(SEED.user.username, SEED.user.password,);

    // Exec log fixture: the runs/file endpoints read every record from here.
    logDir = mkdtempSync(join(tmpdir(), "hr-read-e2e-",),);
    setExecLogPath(join(logDir, "executions.jsonl",),);

    // Sandbox fixture: confined under the canonical <repoRoot>/tree/ like a
    // real giwt worktree (tree/* is gitignored — nothing tracked is touched).
    mkdirSync(resolve("tree",), { recursive: true, },);
    sandboxParent = mkdtempSync(join(resolve("tree",), "hr-read-e2e-",),);
    sandboxRoot = join(sandboxParent, "tree", BRANCH,);
    mkdirSync(join(sandboxRoot, "nested",), { recursive: true, },);
    writeFileSync(join(sandboxRoot, "nested", "readme.txt",), "sandbox hello",);
    writeFileSync(join(sandboxRoot, "exact.bin",), Buffer.alloc(65536, 0x61,),);
    writeFileSync(join(sandboxRoot, "oversize.bin",), Buffer.alloc(65536 + 100, 0x62,),);
    writeFileSync(join(sandboxRoot, "blob.bin",), Buffer.from([0x4c, 0x00, 0x4f, 0x52,],),);
    writeFileSync(join(sandboxParent, "outside.txt",), "secret",);
    symlinkSync(join(sandboxParent, "outside.txt",), join(sandboxRoot, "escape.txt",),);
    setTurnWorktreeListerForTests(
      () => `worktree ${sandboxRoot}\nbranch refs/heads/${BRANCH}\n\n`,
      process.cwd(),
    );

    // The records the filters and file reads query (real JSONL via the writer).
    appendExecLog(record("run-omp-ok", { model: "gpt-5", profile: "omp", worktreeRef: BRANCH, },),);
    appendExecLog(record("run-other", { model: "gpt-5", profile: "other", },),);
    appendExecLog(record("run-omp-err", { model: "gpt-5", profile: "omp", result: "error", },),);
    appendExecLog(record("run-internal", { model: "claude-x", profile: null, },),);
    appendExecLog(record("run-file", { model: "claude-x", worktreeRef: BRANCH, },),);
    appendExecLog(record("run-nosbx", { model: "claude-x", profile: null, },),);
  },);

  afterAll(async () => {
    setTurnWorktreeListerForTests(null, process.cwd(),);
    setExecLogPath(null,);
    resetExecLogCounters();
    if (logDir !== "") { rmSync(logDir, { recursive: true, force: true, },); }
    if (sandboxParent !== "") { rmSync(sandboxParent, { recursive: true, force: true, },); }
    await server.close();
  },);

  test("runs filters: model, profile, result AND together", async () => {
    const byModel = await admin.get<{ items: { runId: string }[] }>(`${RUNS}?model=gpt-5`,);
    expect(byModel.status,).toBe(200,);
    expect(byModel.data!.items.map((r,) => r.runId).sort(),).toEqual([
      "run-omp-err",
      "run-omp-ok",
      "run-other",
    ],);

    // A profile filter excludes `profile: null` internal runs exactly.
    const byProfile = await admin.get<{ items: { runId: string }[] }>(`${RUNS}?profile=omp`,);
    expect(byProfile.data!.items.map((r,) => r.runId).sort(),).toEqual([
      "run-omp-err",
      "run-omp-ok",
    ],);

    const combined = await admin.get<{ items: { runId: string }[] }>(
      `${RUNS}?model=gpt-5&profile=omp&result=error`,
    );

    expect(combined.data!.items.map((r,) => r.runId),).toEqual(["run-omp-err",],);

    const unknown = await admin.get<{ items: { runId: string }[] }>(`${RUNS}?profile=nope`,);
    expect(unknown.status,).toBe(200,);
    expect(unknown.data!.items,).toEqual([],);
  });

  test("runs listing denies a non-admin caller", async () => {
    expect((await user.get(RUNS,)).status,).toBe(403,);
    expect((await user.get(`${RUNS}?model=gpt-5`,)).status,).toBe(403,);
  });

  test("file read: normal UTF-8 file inside the sandbox", async () => {
    const res = await admin.get<{ path: string; text: string; truncated: boolean }>(
      `${RUNS}/run-file/file?path=nested/readme.txt`,
    );

    expect(res.status,).toBe(200,);
    expect(res.data!,).toMatchObject({ path: "nested/readme.txt", text: "sandbox hello", truncated: false, },);
  });

  test("file read: exactly 64 KiB is not truncated, one byte over is", async () => {
    const exact = await admin.get<{ path: string; text: string; truncated: boolean }>(
      `${RUNS}/run-file/file?path=exact.bin`,
    );

    expect(exact.status,).toBe(200,);
    expect(exact.data!.truncated,).toBe(false,);
    expect(exact.data!.text.length,).toBe(65536,);

    const oversize = await admin.get<{ path: string; text: string; truncated: boolean }>(
      `${RUNS}/run-file/file?path=oversize.bin`,
    );

    expect(oversize.status,).toBe(200,);
    expect(oversize.data!.truncated,).toBe(true,);
    expect(oversize.data!.text.length,).toBe(65536,);
  });

  test("file read: binary, directory, traversal, and escaping symlink are 400", async () => {
    const blob = await admin.get(`${RUNS}/run-file/file?path=blob.bin`,);
    expect(blob.status,).toBe(400,);

    const dir = await admin.get(`${RUNS}/run-file/file?path=nested`,);
    expect(dir.status,).toBe(400,);

    const traversal = await admin.get(`${RUNS}/run-file/file?path=../outside.txt`,);
    expect(traversal.status,).toBe(400,);

    const symlink = await admin.get(`${RUNS}/run-file/file?path=escape.txt`,);
    expect(symlink.status,).toBe(400,);
  });

  test("file read: missing file, missing sandbox, and unknown run are 404", async () => {
    expect((await admin.get(`${RUNS}/run-file/file?path=ghost.txt`,)).status,).toBe(404,);
    expect((await admin.get(`${RUNS}/run-nosbx/file?path=nested/readme.txt`,)).status,).toBe(404,);
    expect((await admin.get(`${RUNS}/ghost-run/file?path=nested/readme.txt`,)).status,).toBe(404,);
  });

  test("file read: missing path fails request validation", async () => {
    expect((await admin.get(`${RUNS}/run-file/file`,)).status,).toBe(422,);
    expect((await admin.get(`${RUNS}/run-file/file?path=`,)).status,).toBe(422,);
  });

  test("file read denies a non-admin caller", async () => {
    expect((await user.get(`${RUNS}/run-file/file?path=nested/readme.txt`,)).status,).toBe(403,);
  });
});
