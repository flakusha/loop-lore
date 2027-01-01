// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Route tests for the sandbox file-tree endpoint (approach C,
 * epic-browser-editor-support): the admin guard denies it like every harness
 * endpoint, traversal/absolute paths are refused, and a symlink that escapes
 * the sandbox is skipped from listings instead of leaked. Fixtures follow the
 * `.tmp/` contract documented in `index.test.ts`.
 */
import { afterEach, beforeEach, describe, expect, it, mock, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, } from "node:fs";
import { join, resolve, } from "node:path";
import type { DB, } from "../../db/schema";
import { setExecLogPath, } from "../../harness/exec-log";
import * as realQuery from "../../harness/query";
import type { HarnessRunRecord, } from "../../harness/types";
import { setTurnWorktreeListerForTests, } from "../../integrations/harness/repo-access/principal-scope";
import { harnessRunFiles, } from "./files";
import { harnessRoutes, } from "./index";

const TMP_ROOT = ".tmp/harness-files-routes";

/** Branch name (no separators — the sandbox-root guard rejects them). */
const BRANCH = "files-fixture";

const RECORD: HarnessRunRecord = {
  runId: "run-1",
  ts: "2026-10-03T12:00:00Z",
  runMs: 900,
  task: "generate",
  taskType: "chat",
  model: "gpt-test",
  tools: ["read",],
  toolCount: 1,
  pattern: "agent.edit",
  patternDetail: "",
  result: "ok",
  error: null,
  toolingGap: null,
  costUsd: 0.01,
  tokensIn: 200,
  tokensOut: 100,
  branch: BRANCH,
  pid: 99,
  gitSha: "deadbee",
  msg: null,
  turnId: null,
};

let sandboxRoot = "";

function app(role: string | null,): Elysia {
  const built = new Elysia({},)
    .derive(() => ({ userId: "u1", userRole: role, }))
    // The files endpoints never touch the database; the handle is injected
    // only because the settings write route shares the plugin.
    .use(harnessRoutes({ database: {} as Kysely<DB>, },),);

  return built as unknown as Elysia;
}

function get(role: string | null, path: string,): Promise<Response> {
  return app(role,).handle(new Request(`http://localhost${path}`,),);
}

/**
 * The REAL query module as a plain value snapshot, taken before any
 * `mock.module` call: bun rewrites the captured namespace too, so restoring
 * the bare namespace later would hand later files the stub.
 */
const REAL_QUERY: Record<string, unknown> = { ...realQuery, };

function withRun(record: HarnessRunRecord | null,): void {
  mock.module("../../harness/query", () => ({
    ...REAL_QUERY,
    getRun: () => Promise.resolve(record,),
  }),);
}

/** Build the on-disk sandbox: one file, one dir, one escaping symlink. */
function makeSandbox(): string {
  const fixture = mkdtempSync(resolve(TMP_ROOT,) + "-",);
  const root = join(fixture, "tree", BRANCH,);
  mkdirSync(join(root, "sub",), { recursive: true, },);
  writeFileSync(join(root, "a.txt",), "hello",);
  writeFileSync(join(root, "sub", "inner.txt",), "x",);
  writeFileSync(join(fixture, "outside.txt",), "secret",);
  symlinkSync(join(fixture, "outside.txt",), join(root, "escape.txt",),);
  return fixture;
}

beforeEach(() => {
  mkdirSync(TMP_ROOT, { recursive: true, },);
  sandboxRoot = makeSandbox();
  const worktree = join(sandboxRoot, "tree", BRANCH,);
  setTurnWorktreeListerForTests(() => `worktree ${worktree}\nbranch refs/heads/${BRANCH}\n\n`, sandboxRoot,);
},);

afterEach(() => {
  rmSync(sandboxRoot, { recursive: true, force: true, },);
  setTurnWorktreeListerForTests(null, sandboxRoot,);
  setExecLogPath(null,);
  // `mock.module` is permanent and process-global: a stub left installed would
  // poison every later file of a non-isolated run — this exact leak let this
  // file's getRun stub flow into index.test.ts's import-time snapshot. Give
  // the process its real reader back.
  mock.module("../../harness/query", () => REAL_QUERY,);
},);

describe("GET /harness/runs/:runId/files", () => {
  it("denies a non-admin and an unauthenticated request", async () => {
    withRun(RECORD,);
    const path = `/api/v1/harness/runs/run-1/files`;
    expect((await get("user", path,)).status,).toBe(403,);
    expect((await get(null, path,)).status,).toBe(403,);
  });

  it("404s an unknown run", async () => {
    withRun(null,);
    const res = await get("admin", "/api/v1/harness/runs/nope/files",);
    expect(res.status,).toBe(404,);
  });

  /**
   * The route resolves the sandbox against the server cwd (the repo root),
   * which no test may write to; the read-only listing behaviors below run
   * through the same `harnessRunFiles` body against a fixture root.
   */
  it("404s a missing subdirectory", async () => {
    withRun(RECORD,);
    const res = await get("admin", "/api/v1/harness/runs/run-1/files?path=ghost",);
    expect(res.status,).toBe(404,);
  });
});

describe("harnessRunFiles (unit)", () => {
  /**
   * The route resolves the sandbox against the server cwd (the repo root),
   * which no test may write to — these unit calls exercise the same
   * `harnessRunFiles` body against a fixture root instead.
   */
  function files(relPath: string,): Promise<unknown> {
    return harnessRunFiles({
      runId: "run-1",
      relPath,
      repoRoot: sandboxRoot,
      getRun: () => Promise.resolve(RECORD,),
    },);
  }

  it("lists the sandbox root read-only, dirs first, skipping escapes", async () => {
    const out = await files("",) as {
      root: string;
      path: string;
      entries: Array<{ name: string; type: string; size: number }>;
      truncated: boolean;
    };

    expect(out.root,).toEndWith(`tree/${BRANCH}`,);
    expect(out.path,).toBe("",);
    const names = out.entries.map((e,) => e.name);
    expect(names,).toEqual(["sub", "a.txt",],);
    expect(out.entries[0]?.type,).toBe("dir",);
    expect(out.entries[1]?.size,).toBe(5,);
    expect(names,).not.toContain("escape.txt",);
    expect(out.truncated,).toBe(false,);
  });

  it("caps a large listing at 512 entries and flags truncation", async () => {
    const root = join(sandboxRoot, "tree", BRANCH,);
    const big = join(root, "big",);
    mkdirSync(big, { recursive: true, },);
    const total = 700;
    for (let i = 0; i < total; i++) {
      writeFileSync(join(big, `f${String(i,).padStart(4, "0",)}.txt`,), "x",);
    }

    const started = performance.now();
    const out = await files("big",) as {
      path: string;
      entries: Array<{ name: string; type: string }>;
      truncated: boolean;
    };

    const elapsedMs = performance.now() - started;

    expect(out.path,).toBe("big",);
    expect(out.truncated,).toBe(true,);
    expect(out.entries.length,).toBe(512,);
    expect(out.entries.every((e,) => e.type === "file"),).toBe(true,);
    const names = out.entries.map((e,) => e.name);
    expect(names[0],).toBe("f0000.txt",);
    expect(names[511],).toBe("f0511.txt",);
    expect(names,).toEqual([...names,].sort((a, b,) => a.localeCompare(b,)),);
    expect(names,).not.toContain("f0512.txt",);
    // A full walk would stat every entry; the cap keeps this bounded.
    expect(elapsedMs,).toBeLessThan(5000,);
  });

  it("lists a subdirectory", async () => {
    const out = await files("sub",) as { path: string; entries: Array<{ name: string }> };
    expect(out.path,).toBe("sub",);
    expect(out.entries.map((e,) => e.name),).toEqual(["inner.txt",],);
  });

  it("retries a Windows-style input as separators only when no literal path exists", async () => {
    const root = join(sandboxRoot, "tree", BRANCH,);
    mkdirSync(join(root, "win", "dir",), { recursive: true, },);
    writeFileSync(join(root, "win", "dir", "leaf.txt",), "y",);
    // A real directory whose NAME contains a backslash: the literal lookup
    // must win over the separator retry.
    mkdirSync(join(root, "we\\ird",), { recursive: true, },);
    writeFileSync(join(root, "we\\ird", "literal.txt",), "z",);

    const win = await files("win\\dir",) as { path: string; entries: Array<{ name: string }> };
    expect(win.path,).toBe("win\\dir",);
    expect(win.entries.map((e,) => e.name),).toEqual(["leaf.txt",],);

    const literal = await files("we\\ird",) as { entries: Array<{ name: string }> };
    expect(literal.entries.map((e,) => e.name),).toEqual(["literal.txt",],);
  });

  it("rejects `..` traversal and absolute paths", async () => {
    for (const rel of ["..", "/etc", "a.txt/../../..", "sub/../../outside.txt",]) {
      expect(await files(rel,),).toEqual({ kind: "escape", },);
    }
  });

  it("reports a missing subdirectory", async () => {
    expect(await files("ghost",),).toEqual({ kind: "not-found", },);
  });

  it("refuses a run without a branch or a missing worktree", async () => {
    const none = await harnessRunFiles({
      runId: "run-1",
      relPath: "",
      repoRoot: sandboxRoot,
      getRun: () => Promise.resolve({ ...RECORD, branch: null, },),
    },);

    expect(none,).toEqual({ kind: "no-sandbox", },);

    const gone = await harnessRunFiles({
      runId: "run-1",
      relPath: "",
      repoRoot: sandboxRoot,
      getRun: () => Promise.resolve({ ...RECORD, branch: "ghost-branch", },),
    },);

    expect(gone,).toEqual({ kind: "no-sandbox", },);
  });

  it("refuses a branch that escapes the tree/ directory", async () => {
    const out = await harnessRunFiles({
      runId: "run-1",
      relPath: "",
      repoRoot: sandboxRoot,
      getRun: () => Promise.resolve({ ...RECORD, branch: "..", },),
    },);

    expect(out,).toEqual({ kind: "no-sandbox", },);
  });

  it("resolves the sandbox root from a validated worktreeRef", async () => {
    const out = await harnessRunFiles({
      runId: "run-1",
      relPath: "",
      repoRoot: sandboxRoot,
      getRun: () =>
        Promise.resolve({
          ...RECORD,
          branch: "boot-branch",
          worktreeRef: BRANCH,
        },),
    },);

    expect(out,).toMatchObject({ root: `tree/${BRANCH}`, path: "", },);
  });

  it("refuses invalid, traversal, and unlisted worktree refs", async () => {
    for (const ref of ["../outside", "/etc", "tree/x", "ghost-branch", "..",]) {
      const out = await harnessRunFiles({
        runId: "run-1",
        relPath: "",
        repoRoot: sandboxRoot,
        getRun: () => Promise.resolve({ ...RECORD, worktreeRef: ref, },),
      },);

      expect(out,).toEqual({ kind: "no-sandbox", },);
    }
  });

  it("resolves the sandbox relative to the given repo root", async () => {
    const ok = await harnessRunFiles({
      runId: "run-1",
      relPath: "",
      repoRoot: resolve(sandboxRoot,),
      getRun: () => Promise.resolve(RECORD,),
    },);

    expect(ok,).toMatchObject({ root: `tree/${BRANCH}`, path: "", },);
  });
});
