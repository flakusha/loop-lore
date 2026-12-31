// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import fs from "node:fs";
import { tmpdir, } from "node:os";
import { dirname, join, } from "node:path";
import {
  claimScratch,
  classifyScratchCandidate,
  listScratch,
  pruneScratch,
  releaseScratch,
  type ScratchResult,
} from "./scratch";

const DAY = 24 * 60 * 60 * 1000;

let root = "";
const extraDirs: string[] = [];

beforeEach(() => {
  root = fs.mkdtempSync(join(tmpdir(), "lolo-scratch-",),);
},);

afterEach(() => {
  for (const dir of extraDirs.splice(0,)) {
    fs.rmSync(dir, { recursive: true, force: true, },);
  }

  fs.rmSync(root, { recursive: true, force: true, },);
},);

function write(rel: string, content = "x",): string {
  const target = join(root, rel,);
  fs.mkdirSync(dirname(target,), { recursive: true, },);
  fs.writeFileSync(target, content,);
  return target;
}

function outsideDir(prefix: string,): string {
  const dir = fs.mkdtempSync(join(tmpdir(), prefix,),);
  extraDirs.push(dir,);
  return dir;
}

function backdate(target: string, date: Date,): void {
  const st = fs.lstatSync(target,);
  if (st.isSymbolicLink()) { return; }
  if (st.isDirectory()) {
    for (const child of fs.readdirSync(target,)) { backdate(join(target, child,), date,); }
  }

  fs.utimesSync(target, date, date,);
}

function fresh(target: string, date: Date,): void {
  const st = fs.lstatSync(target,);
  if (st.isSymbolicLink()) { return; }
  if (st.isDirectory()) {
    for (const child of fs.readdirSync(target,)) { fresh(join(target, child,), date,); }
  }

  fs.utimesSync(target, date, date,);
}

function expectOk<T,>(result: ScratchResult<T>,): T {
  expect(result.ok,).toBe(true,);
  if (!result.ok) { throw new Error(result.error,); }
  return result.data;
}

function buildMainFixture() {
  const outside = outsideDir("lolo-scratch-outside-",);
  const outsideFile = join(outside, "target.txt",);
  fs.writeFileSync(outsideFile, "secret-target",);

  write(".tmp/research/note.md", "research note",);
  write(".tmp/intercom/NOTES.md", "see .tmp/run-cited for evidence",);
  write(".tmp/source/repo/file.txt", "source",);
  write(".tmp/git-holder/.git/config", "[core]",);
  fs.mkdirSync(join(root, "tree", "active-wt",), { recursive: true, },);
  write(".tmp/active-wt/scratch.txt", "active",);
  write(".tmp/intercom/LANE-active.md", "lane scratch: jscpd-active\n",);
  write(".tmp/jscpd-active/data.txt", "lane",);

  write(".tmp/report-target-789.json", "{}",);
  fs.symlinkSync("report-target-789.json", join(root, ".tmp", "check-report.json",),);
  write(".tmp/scratch-recent/file.txt", "fresh",);
  write(".tmp/run-cited/log.txt", "evidence",);
  fs.symlinkSync(outside, join(root, ".tmp", "linked-outside",),);
  write(".tmp/review-targets/file.txt", "x",);
  fs.symlinkSync(outsideFile, join(root, ".tmp", "review-targets", "nested-link",),);

  write(".tmp/tokens/session.token", "tok",);
  write(".tmp/ll-session-token-abc/session.token", "tok",);
  write(".tmp/review-cache/.env", "SECRET=1",);
  write(".tmp/native-toolchain/tool.bin", "bin",);

  write(".tmp/dockersim/app.txt", "sim",);
  write(".tmp/gate-tmp/tmp.txt", "tmp",);
  write(".tmp/loose-probe.ts", "console.log(1)",);

  const old = new Date(Date.now() - 30 * DAY,);
  backdate(join(root, ".tmp",), old,);
  const recent = new Date();
  fresh(join(root, ".tmp", "intercom", "LANE-active.md",), recent,);
  fresh(join(root, ".tmp", "scratch-recent",), recent,);

  return { outside, outsideFile, };
}

describe("scratch manifest lifecycle", () => {
  test("claim/list/release round-trips the manifest", () => {
    const now = new Date("2026-01-02T03:04:05.000Z",);
    const claimed = expectOk(
      claimScratch({
        repoRoot: root,
        runId: "run-one",
        purpose: "build",
        owner: "alice",
        ttlMs: 60_000,
        keep: true,
        now,
      },),
    );

    const expectedRoot = fs.realpathSync(root,);
    expect(claimed.path,).toBe(join(expectedRoot, ".tmp", "runs", "run-one",),);
    expect(fs.existsSync(claimed.manifestPath,),).toBe(true,);
    expect(claimed.manifest,).toMatchObject({
      schemaVersion: 1,
      runId: "run-one",
      repoRoot: expectedRoot,
      worktree: expectedRoot,
      owner: "alice",
      purpose: "build",
      createdAt: now.toISOString(),
      ttlMs: 60_000,
      expiresAt: new Date(now.getTime() + 60_000,).toISOString(),
      keep: true,
      status: "active",
      entries: [],
    },);

    const generated = expectOk(claimScratch({ repoRoot: root, now, },),);
    expect(generated.runId.length,).toBeGreaterThan(0,);
    expect(fs.existsSync(generated.path,),).toBe(true,);

    let listed = expectOk(listScratch({ repoRoot: root, now: new Date(now.getTime() + 1000,), },),);
    const one = listed.find((run,) => run.runId === "run-one");
    expect(one?.status,).toBe("active",);
    expect(one?.expired,).toBe(false,);
    expect(one?.keep,).toBe(true,);

    expect(claimScratch({ repoRoot: root, runId: "run-one", },).ok,).toBe(false,);

    const released = expectOk(
      releaseScratch({ repoRoot: root, runId: "run-one", now: new Date(now.getTime() + 2000,), },),
    );

    expect(released.manifest.status,).toBe("released",);
    expect(released.manifest.releasedAt,).toBe(new Date(now.getTime() + 2000,).toISOString(),);
    expect(released.manifest.keep,).toBe(true,);

    listed = expectOk(listScratch({ repoRoot: root, now: new Date(now.getTime() + 3_000_000,), },),);
    const releasedSummary = listed.find((run,) => run.runId === "run-one");
    expect(releasedSummary?.status,).toBe("released",);
    expect(releasedSummary?.expired,).toBe(true,);
  });

  test("claim rejects traversal ids and symlink escapes", () => {
    const outside = outsideDir("lolo-scratch-escape-",);
    for (const bad of ["../escape", "a/b", "..", ".", "x..y", "/abs",]) {
      expect(claimScratch({ repoRoot: root, runId: bad, },).ok,).toBe(false,);
    }

    expect(fs.existsSync(join(root, "escape",),),).toBe(false,);

    const symTmpRepo = outsideDir("lolo-scratch-symtmp-",);
    fs.symlinkSync(outside, join(symTmpRepo, ".tmp",),);
    expect(claimScratch({ repoRoot: symTmpRepo, runId: "ok", },).ok,).toBe(false,);
    expect(fs.existsSync(join(outside, "runs", "ok",),),).toBe(false,);

    const symRunsRepo = outsideDir("lolo-scratch-symruns-",);
    fs.mkdirSync(join(symRunsRepo, ".tmp",), { recursive: true, },);
    fs.symlinkSync(outside, join(symRunsRepo, ".tmp", "runs",),);
    expect(claimScratch({ repoRoot: symRunsRepo, runId: "ok", },).ok,).toBe(false,);
    expect(fs.existsSync(join(outside, "ok",),),).toBe(false,);

    fs.mkdirSync(join(root, ".tmp", "runs",), { recursive: true, },);
    fs.symlinkSync(outside, join(root, ".tmp", "runs", "linked",),);
    expect(claimScratch({ repoRoot: root, runId: "linked", },).ok,).toBe(false,);
    expect(fs.existsSync(join(outside, "manifest.json",),),).toBe(false,);
  });
});

describe("pure prune classifier", () => {
  test("separates safe, needs-review and preserve facts", () => {
    expect(classifyScratchCandidate({ name: "dockersim", kind: "directory", },).classification,).toBe(
      "safe",
    );

    expect(
      classifyScratchCandidate({ name: "tokens", kind: "directory", hasSecret: true, },).classification,
    ).toBe("needs-review",);

    expect(
      classifyScratchCandidate({
        name: "research",
        kind: "directory",
        preservedName: "preserved path",
      },).classification,
    ).toBe("preserve",);

    expect(
      classifyScratchCandidate({ name: "link", kind: "symlink", hasSymlink: true, },).classification,
    ).toBe("preserve",);

    expect(
      classifyScratchCandidate({
        name: "runs/active",
        kind: "run",
        run: { hasManifest: true, status: "active", keep: false, expired: true, },
      },).classification,
    ).toBe("preserve",);

    expect(
      classifyScratchCandidate({
        name: "runs/kept",
        kind: "run",
        run: { hasManifest: true, status: "released", keep: true, expired: true, },
      },).classification,
    ).toBe("preserve",);

    expect(
      classifyScratchCandidate({
        name: "runs/ttl",
        kind: "run",
        run: { hasManifest: true, status: "released", keep: false, expired: false, },
      },).classification,
    ).toBe("preserve",);

    expect(
      classifyScratchCandidate({
        name: "runs/expired",
        kind: "run",
        run: { hasManifest: true, status: "released", keep: false, expired: true, },
      },).classification,
    ).toBe("safe",);

    expect(
      classifyScratchCandidate({
        name: "runs/orphan",
        kind: "run",
        run: { hasManifest: false, },
      },).classification,
    ).toBe("needs-review",);
  });
});

describe("prune janitor", () => {
  test("dry-run is the default and classifies preserve/needs-review/safe entries", () => {
    const fixture = buildMainFixture();
    const result = expectOk(
      pruneScratch({ repoRoot: root, now: new Date(), recentMs: 7 * DAY, },),
    );

    expect(result.dryRun,).toBe(true,);
    expect(result.applied,).toBe(false,);
    expect(result.deleted,).toEqual([],);
    expect(result.errors,).toEqual([],);

    const entries = new Map(result.entries.map((entry,) => [entry.name, entry,]),);
    expect(entries.get("dockersim",),).toMatchObject({
      classification: "safe",
      reason: "known scratch pattern",
    },);

    expect(entries.get("gate-tmp",)?.classification,).toBe("safe",);
    expect(entries.get("loose-probe.ts",)?.classification,).toBe("safe",);
    expect(entries.get("research",)?.classification,).toBe("preserve",);
    expect(entries.get("intercom",)?.classification,).toBe("preserve",);
    expect(entries.get("source",)?.classification,).toBe("preserve",);
    expect(entries.get("git-holder",)?.classification,).toBe("preserve",);
    expect(entries.get("active-wt",)?.classification,).toBe("preserve",);
    expect(entries.get("jscpd-active",)?.classification,).toBe("preserve",);
    expect(entries.get("check-report.json",)?.classification,).toBe("preserve",);
    expect(entries.get("report-target-789.json",)?.classification,).toBe("preserve",);
    expect(entries.get("scratch-recent",)?.classification,).toBe("preserve",);
    expect(entries.get("run-cited",)?.classification,).toBe("preserve",);
    expect(entries.get("linked-outside",)?.classification,).toBe("preserve",);
    expect(entries.get("review-targets",)?.classification,).toBe("preserve",);
    expect(entries.get("tokens",)?.classification,).toBe("needs-review",);
    expect(entries.get("ll-session-token-abc",)?.classification,).toBe("needs-review",);
    expect(entries.get("review-cache",)?.classification,).toBe("needs-review",);
    expect(entries.get("native-toolchain",)?.classification,).toBe("needs-review",);
    expect(result.summary.safe.count,).toBe(3,);
    expect(result.summary.safe.files,).toBe(3,);

    expect(fs.existsSync(join(root, ".tmp", "dockersim",),),).toBe(true,);
    expect(fs.existsSync(join(root, ".tmp", "gate-tmp",),),).toBe(true,);
    expect(fs.existsSync(join(root, ".tmp", "loose-probe.ts",),),).toBe(true,);
    expect(fs.readFileSync(fixture.outsideFile, "utf8",),).toBe("secret-target",);
  });

  test("--yes deletes only safe candidates and a second prune is a no-op", () => {
    const fixture = buildMainFixture();
    const first = expectOk(
      pruneScratch({ repoRoot: root, yes: true, now: new Date(), recentMs: 7 * DAY, },),
    );

    expect(first.dryRun,).toBe(false,);
    expect(first.applied,).toBe(true,);
    expect(first.errors,).toEqual([],);
    expect(first.deleted.sort(),).toEqual(["dockersim", "gate-tmp", "loose-probe.ts",].sort(),);

    expect(fs.existsSync(join(root, ".tmp", "dockersim",),),).toBe(false,);
    expect(fs.existsSync(join(root, ".tmp", "gate-tmp",),),).toBe(false,);
    expect(fs.existsSync(join(root, ".tmp", "loose-probe.ts",),),).toBe(false,);

    for (
      const kept of [
        "research",
        "intercom",
        "source",
        "git-holder",
        "active-wt",
        "jscpd-active",
        "report-target-789.json",
        "scratch-recent",
        "run-cited",
        "linked-outside",
        "review-targets",
        "tokens",
        "ll-session-token-abc",
        "review-cache",
        "native-toolchain",
      ]
    ) {
      expect(fs.existsSync(join(root, ".tmp", kept,),),).toBe(true,);
    }

    expect(fs.lstatSync(join(root, ".tmp", "check-report.json",),).isSymbolicLink(),).toBe(true,);
    expect(fs.lstatSync(join(root, ".tmp", "linked-outside",),).isSymbolicLink(),).toBe(true,);
    expect(fs.lstatSync(join(root, ".tmp", "review-targets", "nested-link",),).isSymbolicLink(),)
      .toBe(true,);

    expect(fs.readFileSync(fixture.outsideFile, "utf8",),).toBe("secret-target",);

    const second = expectOk(
      pruneScratch({ repoRoot: root, yes: true, now: new Date(), recentMs: 7 * DAY, },),
    );

    expect(second.summary.safe.count,).toBe(0,);
    expect(second.deleted,).toEqual([],);
    expect(second.errors,).toEqual([],);
  });

  test("refuses active/keep/ttl/recent runs and deletes only released expired runs", () => {
    const now = new Date("2026-06-01T00:00:00.000Z",);
    const old = new Date("2026-05-01T00:00:00.000Z",);
    const outside = outsideDir("lolo-scratch-runs-",);

    expectOk(claimScratch({ repoRoot: root, runId: "active-expired", now: old, ttlMs: 1000, },),);
    expectOk(claimScratch({ repoRoot: root, runId: "kept", now: old, ttlMs: 1000, keep: true, },),);
    expectOk(releaseScratch({ repoRoot: root, runId: "kept", now: old, },),);
    expectOk(claimScratch({ repoRoot: root, runId: "released-expired", now: old, ttlMs: 1000, },),);
    expectOk(releaseScratch({ repoRoot: root, runId: "released-expired", now: old, },),);
    expectOk(
      claimScratch({
        repoRoot: root,
        runId: "ttl-active",
        now: new Date(now.getTime() - 1000,),
        ttlMs: 60_000,
      },),
    );

    expectOk(
      releaseScratch({
        repoRoot: root,
        runId: "ttl-active",
        now: new Date(now.getTime() - 500,),
      },),
    );

    expectOk(claimScratch({ repoRoot: root, runId: "recent-expired", now: old, ttlMs: 1000, },),);
    expectOk(releaseScratch({ repoRoot: root, runId: "recent-expired", now: old, },),);
    const recentTime = new Date(now.getTime() - 1000,);
    fs.utimesSync(
      join(root, ".tmp", "runs", "recent-expired", "manifest.json",),
      recentTime,
      recentTime,
    );

    fs.utimesSync(join(root, ".tmp", "runs", "recent-expired",), recentTime, recentTime,);

    expectOk(claimScratch({ repoRoot: root, runId: "secret-run", now: old, ttlMs: 1000, },),);
    expectOk(releaseScratch({ repoRoot: root, runId: "secret-run", now: old, },),);
    fs.writeFileSync(join(root, ".tmp", "runs", "secret-run", ".env",), "SECRET=1",);

    fs.mkdirSync(join(root, ".tmp", "runs", "orphan",), { recursive: true, },);
    fs.writeFileSync(join(root, ".tmp", "runs", "orphan", "file.txt",), "x",);
    fs.symlinkSync(outside, join(root, ".tmp", "runs", "symlink-run",),);

    for (const runId of ["active-expired", "kept", "released-expired", "ttl-active", "secret-run", "orphan",]) {
      backdate(join(root, ".tmp", "runs", runId,), old,);
    }

    fs.utimesSync(join(root, ".tmp", "runs",), old, old,);
    fs.utimesSync(join(root, ".tmp",), old, old,);

    const result = expectOk(pruneScratch({ repoRoot: root, yes: true, now, recentMs: 7 * DAY, },),);
    const entries = new Map(result.entries.map((entry,) => [entry.name, entry,]),);
    expect(entries.get("runs/active-expired",)?.classification,).toBe("preserve",);
    expect(entries.get("runs/active-expired",)?.reason,).toBe("active run",);
    expect(entries.get("runs/kept",)?.classification,).toBe("preserve",);
    expect(entries.get("runs/kept",)?.reason,).toBe("keep marker",);
    expect(entries.get("runs/released-expired",)?.classification,).toBe("safe",);
    expect(entries.get("runs/ttl-active",)?.classification,).toBe("preserve",);
    expect(entries.get("runs/ttl-active",)?.reason,).toBe("ttl active",);
    expect(entries.get("runs/recent-expired",)?.classification,).toBe("preserve",);
    expect(entries.get("runs/recent-expired",)?.reason,).toBe("recent mtime",);
    expect(entries.get("runs/secret-run",)?.classification,).toBe("needs-review",);
    expect(entries.get("runs/secret-run",)?.reason,).toBe("secret-bearing",);
    expect(entries.get("runs/orphan",)?.classification,).toBe("needs-review",);
    expect(entries.get("runs/symlink-run",)?.classification,).toBe("preserve",);
    expect(result.deleted,).toEqual(["runs/released-expired",],);
    expect(result.errors,).toEqual([],);

    expect(fs.existsSync(join(root, ".tmp", "runs", "released-expired",),),).toBe(false,);
    for (const runId of ["active-expired", "kept", "ttl-active", "recent-expired", "secret-run",]) {
      expect(fs.existsSync(join(root, ".tmp", "runs", runId, "manifest.json",),),).toBe(true,);
    }

    expect(fs.existsSync(join(root, ".tmp", "runs", "orphan", "file.txt",),),).toBe(true,);
    expect(fs.lstatSync(join(root, ".tmp", "runs", "symlink-run",),).isSymbolicLink(),).toBe(true,);
    expect(fs.existsSync(outside,),).toBe(true,);
  });

  test("prune and list refuse a symlinked .tmp root", () => {
    const outside = outsideDir("lolo-scratch-rootlink-",);
    const repo = outsideDir("lolo-scratch-repolink-",);
    fs.writeFileSync(join(outside, "keep.txt",), "keep",);
    fs.symlinkSync(outside, join(repo, ".tmp",),);

    expect(pruneScratch({ repoRoot: repo, yes: true, },).ok,).toBe(false,);
    expect(listScratch({ repoRoot: repo, },).ok,).toBe(false,);
    expect(fs.readFileSync(join(outside, "keep.txt",), "utf8",),).toBe("keep",);
  });
});
