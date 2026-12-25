// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Unit tests for the sandbox file reader (companion of files.test.ts): text
 * content is returned capped and flagged, traversal/absolute/escaping-symlink
 * paths are refused exactly like the listing, binaries and directories are
 * refused, and the end-to-end resolver carries the same no-run/no-sandbox
 * contract. Fixtures live under the repo's gitignored .tmp/ like every
 * sibling route test.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, } from "node:fs";
import { join, resolve, } from "node:path";
import type { HarnessRunRecord, } from "../../harness/types";
import { setTurnWorktreeListerForTests, } from "../../integrations/harness/repo-access/principal-scope";
import { ErrorCode, HttpStatus, type HttpStatusCode, } from "../http-utils";
import {
  fileReadErrorCode,
  fileReadErrorStatus,
  harnessRunFile,
  MAX_READ_BYTES,
  readSandboxFile,
  type SandboxFileReadError,
} from "./file-read";

const TMP_ROOT = ".tmp/harness-file-read";
const BRANCH = "file-read-fixture";

let fixture = "";

/** One file, one nested file, a binary, and one symlink escaping the root. */
function makeSandbox(): string {
  const parent = mkdtempSync(resolve(TMP_ROOT,) + "-",);
  const root = join(parent, "tree", BRANCH,);
  mkdirSync(join(root, "sub",), { recursive: true, },);
  writeFileSync(join(root, "a.txt",), "hello",);
  writeFileSync(join(root, "sub", "inner.txt",), "inner text",);
  writeFileSync(join(root, "blob.bin",), Buffer.from([0x4c, 0x00, 0x4f, 0x52, 0x41,],),);
  writeFileSync(join(parent, "outside.txt",), "secret",);
  symlinkSync(join(parent, "outside.txt",), join(root, "escape.txt",),);
  return parent;
}

beforeEach(() => {
  mkdirSync(TMP_ROOT, { recursive: true, },);
  fixture = makeSandbox();
  const worktree = join(fixture, "tree", BRANCH,);
  setTurnWorktreeListerForTests(() => `worktree ${worktree}\nbranch refs/heads/${BRANCH}\n\n`, fixture,);
},);

afterEach(() => {
  rmSync(fixture, { recursive: true, force: true, },);
  setTurnWorktreeListerForTests(null, fixture,);
},);

describe("readSandboxFile", () => {
  const root = (): string => join(fixture, "tree", BRANCH,);

  it("returns text content with its repo-relative path", async () => {
    expect(await readSandboxFile(root(), "a.txt",),).toEqual({
      path: "a.txt",
      text: "hello",
      truncated: false,
    },);

    expect(await readSandboxFile(root(), "sub/inner.txt",),).toEqual({
      path: "sub/inner.txt",
      text: "inner text",
      truncated: false,
    },);
  });

  it("refuses traversal, absolute paths, and escaping symlinks like the listing", async () => {
    for (const rel of ["..", "/etc", "a.txt/../../outside.txt", "escape.txt", "sub/../../outside.txt",]) {
      expect(await readSandboxFile(root(), rel,),).toEqual({ kind: "escape", },);
    }
  });

  it("refuses binaries instead of dumping them", async () => {
    expect(await readSandboxFile(root(), "blob.bin",),).toEqual({ kind: "binary", },);
  });

  it("refuses directories", async () => {
    expect(await readSandboxFile(root(), "sub",),).toEqual({ kind: "is-dir", },);
    expect(await readSandboxFile(root(), "",),).toEqual({ kind: "is-dir", },);
  });

  it("reports a missing file as not-found", async () => {
    expect(await readSandboxFile(root(), "ghost.txt",),).toEqual({ kind: "not-found", },);
    expect(await readSandboxFile(root(), "a.txt/nope",),).toEqual({ kind: "not-found", },);
  });

  it("caps an oversized file and flags the truncation", async () => {
    const big = join(root(), "big.txt",);
    writeFileSync(big, "x".repeat(MAX_READ_BYTES + 10,),);

    const out = await readSandboxFile(root(), "big.txt",);
    expect(out,).toMatchObject({ path: "big.txt", truncated: true, },);
    expect((out as { text: string }).text.length,).toBe(MAX_READ_BYTES,);
  });

  it("flags nothing truncated at exactly the cap", async () => {
    const exact = join(root(), "exact.txt",);
    writeFileSync(exact, "x".repeat(MAX_READ_BYTES,),);
    expect(await readSandboxFile(root(), "exact.txt",),).toMatchObject({ truncated: false, },);
  });

  it("retries a Windows-style input as separators", async () => {
    mkdirSync(join(root(), "win",), { recursive: true, },);
    writeFileSync(join(root(), "win", "leaf.txt",), "win text",);

    expect(await readSandboxFile(root(), "win\\leaf.txt",),).toMatchObject({
      path: "win\\leaf.txt",
      text: "win text",
    },);
  });
});

describe("harnessRunFile", () => {
  /** A run whose worktreeRef points at the fixture sandbox (or nowhere). */
  function run(worktreeRef: string | null,): HarnessRunRecord {
    return {
      runId: "run-1",
      ts: "2026-12-14T00:00:00Z",
      runMs: 10,
      task: "chat",
      taskType: "chat",
      model: "gpt-test",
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
      branch: worktreeRef ?? "dev",
      pid: 1,
      gitSha: null,
      msg: null,
      turnId: null,
      profile: null,
      worktreeRef,
    };
  }

  /** Resolve one file through the full run-lookup + sandbox-root path. */
  function read(relPath: string, record: HarnessRunRecord,): Promise<unknown> {
    return harnessRunFile({
      runId: record.runId,
      relPath,
      repoRoot: fixture,
      getRun: (runId,) => Promise.resolve(runId === record.runId ? record : null,),
    },);
  }

  it("reports a run the log does not know as no-run", async () => {
    expect(
      await harnessRunFile({
        runId: "ghost",
        relPath: "a.txt",
        repoRoot: fixture,
        getRun: () => Promise.resolve(null,),
      },),
    ).toEqual({ kind: "no-run", },);
  });

  it("reports a run whose worktree resolves to nothing as no-sandbox", async () => {
    // A boot-branch run carries no worktreeRef, and the lister stub only knows
    // the fixture branch — so both resolution paths refuse.
    expect(await read("a.txt", run(null,),),).toEqual({ kind: "no-sandbox", },);
    expect(await read("a.txt", run("ghost-branch",),),).toEqual({ kind: "no-sandbox", },);
  });

  it("reads a real file inside the resolved sandbox end to end", async () => {
    expect(await read("sub/inner.txt", run(BRANCH,),),).toEqual({
      path: "sub/inner.txt",
      text: "inner text",
      truncated: false,
    },);
  });

  it("refuses a traversal escape from the run's sandbox", async () => {
    expect(await read("../outside.txt", run(BRANCH,),),).toEqual({ kind: "escape", },);
  });
});

describe("fileReadErrorStatus / fileReadErrorCode", () => {
  const cases: Array<[SandboxFileReadError, HttpStatusCode, ErrorCode,]> = [
    [{ kind: "escape", }, HttpStatus.BadRequest, ErrorCode.BadRequest,],
    [{ kind: "is-dir", }, HttpStatus.BadRequest, ErrorCode.BadRequest,],
    [{ kind: "binary", }, HttpStatus.BadRequest, ErrorCode.BadRequest,],
    [{ kind: "no-run", }, HttpStatus.NotFound, ErrorCode.NotFound,],
    [{ kind: "no-sandbox", }, HttpStatus.NotFound, ErrorCode.NotFound,],
    [{ kind: "not-found", }, HttpStatus.NotFound, ErrorCode.NotFound,],
    [{ kind: "io", message: "boom", }, HttpStatus.InternalServerError, ErrorCode.ServerError,],
  ];

  it("maps every refusal kind to its documented status and code", () => {
    for (const [refusal, status, code,] of cases) {
      expect(fileReadErrorStatus(refusal,),).toBe(status,);
      expect(fileReadErrorCode(refusal,),).toBe(code,);
    }
  });
});
