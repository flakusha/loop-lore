// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import fs from "node:fs";
import { dirname, join, } from "node:path";
import {
  collectActiveNames,
  collectCheckReportTargets,
  collectCitationTokens,
  inspectEntry,
  isWithinRoot,
  lstatOrNull,
  safeDelete,
} from "./scratch-inspect";
import { readManifest, resolveRoot, } from "./scratch-manifest";
import {
  DEFAULT_RECENT_MS,
  DEFAULT_SCRATCH_TTL_MS,
  isPreservedTopLevelName,
  isSecretName,
  isValidRunId,
  matchesSafeScratchName,
} from "./scratch-types";

const SCRATCH_PARENT = join(process.cwd(), ".tmp",);
let root = "";
let outside = "";

beforeEach(() => {
  fs.mkdirSync(SCRATCH_PARENT, { recursive: true, },);
  root = fs.mkdtempSync(join(SCRATCH_PARENT, "scratch-internals-",),);
  outside = fs.mkdtempSync(join(SCRATCH_PARENT, "scratch-internals-out-",),);
},);

afterEach(() => {
  if (root !== "") { fs.rmSync(root, { recursive: true, force: true, },); }
  if (outside !== "") { fs.rmSync(outside, { recursive: true, force: true, },); }
},);

function write(rel: string, content = "x",): string {
  const target = join(root, rel,);
  fs.mkdirSync(dirname(target,), { recursive: true, },);
  fs.writeFileSync(target, content,);
  return target;
}

describe("scratch name policy", () => {
  test("constants and validators match the documented manifest policy", () => {
    expect(DEFAULT_SCRATCH_TTL_MS,).toBe(24 * 60 * 60 * 1000,);
    expect(DEFAULT_RECENT_MS,).toBe(7 * 24 * 60 * 60 * 1000,);
    expect(isValidRunId("run-one",),).toBe(true,);
    expect(isValidRunId("a.b_c",),).toBe(true,);
    expect(isValidRunId("../escape",),).toBe(false,);
    expect(isValidRunId("a/b",),).toBe(false,);
    expect(isValidRunId("x..y",),).toBe(false,);
    expect(isValidRunId("",),).toBe(false,);
    expect(isSecretName(".env",),).toBe(true,);
    expect(isSecretName("session.token",),).toBe(true,);
    expect(isSecretName("api-key.json",),).toBe(true,);
    expect(isSecretName("my_tokens.txt",),).toBe(true,);
    expect(isSecretName("notes.md",),).toBe(false,);
    expect(matchesSafeScratchName("scratch-old", "directory",),).toBe(true,);
    expect(matchesSafeScratchName("src", "directory",),).toBe(false,);
    expect(matchesSafeScratchName("probe.ts", "file",),).toBe(true,);
    expect(matchesSafeScratchName("probe.exe", "file",),).toBe(false,);
    expect(matchesSafeScratchName("scratch-old", "symlink",),).toBe(false,);
    expect(matchesSafeScratchName("run-one", "run",),).toBe(false,);
    expect(isPreservedTopLevelName("research",),).toBe(true,);
    expect(isPreservedTopLevelName("startup-doctor-1",),).toBe(true,);
    expect(isPreservedTopLevelName("check-report.json",),).toBe(true,);
    expect(isPreservedTopLevelName("other",),).toBe(false,);
  });
});

describe("scratch manifest helpers", () => {
  test("resolveRoot resolves an explicit repo root and rejects missing roots", () => {
    const resolved = resolveRoot(root,);
    expect(resolved.ok,).toBe(true,);
    if (resolved.ok) { expect(resolved.data,).toBe(fs.realpathSync(root,),); }
    expect(resolveRoot(join(root, "missing",),).ok,).toBe(false,);
  });

  test("readManifest accepts a valid manifest and rejects missing or malformed files", () => {
    const runDir = join(root, ".tmp", "runs", "run-a",);
    fs.mkdirSync(runDir, { recursive: true, },);
    fs.writeFileSync(
      join(runDir, "manifest.json",),
      JSON.stringify({
        schemaVersion: 1,
        runId: "run-a",
        repoRoot: root,
        worktree: root,
        purpose: "build",
        createdAt: "2026-01-01T00:00:00.000Z",
        ttlMs: 60_000,
        expiresAt: "2026-01-01T00:01:00.000Z",
        keep: false,
        status: "active",
        entries: [],
      },),
      "utf8",
    );

    const loaded = readManifest(runDir,);
    expect(loaded.ok,).toBe(true,);
    if (loaded.ok) { expect(loaded.data.runId,).toBe("run-a",); }
    expect(readManifest(join(root, "missing",),).ok,).toBe(false,);
    fs.writeFileSync(join(runDir, "manifest.json",), "{bad", "utf8",);
    expect(readManifest(runDir,).ok,).toBe(false,);
  });
});

describe("scratch filesystem inspection", () => {
  test("lstatOrNull and isWithinRoot distinguish files, missing paths and containment", () => {
    const file = write("file.txt", "abc",);
    expect(lstatOrNull(file,)?.isFile(),).toBe(true,);
    expect(lstatOrNull(join(root, "missing",),),).toBeNull();
    expect(isWithinRoot(root, root,),).toBe(true,);
    expect(isWithinRoot(root, join(root, "tree", "a",),),).toBe(true,);
    expect(isWithinRoot(root, join(outside, "a",),),).toBe(false,);
    expect(isWithinRoot(root, `${root}-other`,),).toBe(false,);
  });

  test("inspectEntry aggregates bytes, files, symlinks, secrets and git checkouts", () => {
    const outsideFile = join(outside, "target.txt",);
    fs.writeFileSync(outsideFile, "secret",);
    const entry = join(root, "entry",);
    fs.mkdirSync(join(entry, ".git",), { recursive: true, },);
    fs.writeFileSync(join(entry, ".git", "config",), "[core]",);
    fs.writeFileSync(join(entry, "a.txt",), "hello",);
    fs.writeFileSync(join(entry, ".env",), "SECRET=1",);
    fs.symlinkSync(outsideFile, join(entry, "link",),);

    const stats = inspectEntry(entry, "entry",);
    expect(stats.files,).toBe(3,);
    expect(stats.symlinks,).toBe(1,);
    expect(stats.bytes,).toBeGreaterThan(0,);
    expect(stats.hasGitCheckout,).toBe(true,);
    expect(stats.hasSecret,).toBe(true,);
    expect(stats.maxMtimeMs,).toBeGreaterThan(0,);
    const missing = inspectEntry(join(root, "missing",), "missing",);
    expect(missing.files,).toBe(0,);
    expect(missing.bytes,).toBe(0,);
  });

  test("collectCitationTokens gathers tokens from intercom and research markdown", () => {
    write(".tmp/intercom/notes.md", "evidence run-abc",);
    write(".tmp/research/other.txt", "doc-token",);
    write(".tmp/research/ignored.bin", "binary-token",);
    const tokens = collectCitationTokens(join(root, ".tmp",),);
    expect(tokens.has("run-abc",),).toBe(true,);
    expect(tokens.has("doc-token",),).toBe(true,);
    expect(tokens.has("binary-token",),).toBe(false,);
  });

  test("collectActiveNames includes worktrees and recent LANE notes only", () => {
    fs.mkdirSync(join(root, "tree", "active-wt",), { recursive: true, },);
    write(".tmp/intercom/LANE-active.md", "lane scratch: lane-token",);
    const oldLane = write(".tmp/intercom/LANE-old.md", "old-token",);
    const old = new Date(Date.now() - 48 * 60 * 60 * 1000,);
    fs.utimesSync(oldLane, old, old,);

    const names = collectActiveNames(root, join(root, ".tmp",), Date.now(), 24 * 60 * 60 * 1000,);
    expect(names.has("active-wt",),).toBe(true,);
    expect(names.has("lane-token",),).toBe(true,);
    expect(names.has("old-token",),).toBe(false,);
  });

  test("collectCheckReportTargets follows symlink targets only within tmpRoot", () => {
    const tmpRoot = join(root, ".tmp",);
    fs.mkdirSync(tmpRoot, { recursive: true, },);
    fs.writeFileSync(join(tmpRoot, "check-report-999.json",), "{}",);
    fs.symlinkSync("check-report-999.json", join(tmpRoot, "check-report.json",),);
    const targets = collectCheckReportTargets(tmpRoot,);
    expect(targets.has("check-report.json",),).toBe(true,);
    expect(targets.has("check-report-999.json",),).toBe(true,);
  });

  test("safeDelete removes confined trees and refuses symlinks or outside targets", () => {
    const confined = join(root, "confined",);
    const target = join(confined, "old",);
    fs.mkdirSync(target, { recursive: true, },);
    fs.writeFileSync(join(target, "a.txt",), "x",);
    const errors: string[] = [];
    expect(safeDelete(target, confined, errors,),).toBe(true,);
    expect(errors,).toEqual([],);
    expect(fs.existsSync(target,),).toBe(false,);

    const outsideFile = join(outside, "target.txt",);
    fs.writeFileSync(outsideFile, "x",);
    const link = join(confined, "link",);
    fs.symlinkSync(outsideFile, link,);
    expect(safeDelete(link, confined, errors,),).toBe(false,);
    expect(errors.at(-1,),).toContain("refusing to delete symlink",);

    const escape = join(outside, "escape",);
    fs.mkdirSync(escape, { recursive: true, },);
    const escapeErrors: string[] = [];
    expect(safeDelete(escape, confined, escapeErrors,),).toBe(false,);
    expect(escapeErrors[0],).toContain("refusing deletion outside scratch root",);
    expect(fs.existsSync(escape,),).toBe(true,);
  });
});
