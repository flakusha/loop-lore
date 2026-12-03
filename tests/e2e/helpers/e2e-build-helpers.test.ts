// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import {
  closeSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { hashDocsSources, } from "./browser-docs-build";
import { hashFrontendSources, } from "./browser-frontend-build";
import { acquireBuildLock, BuildLockTimeoutError, } from "./build-lock";

let root = "";
let lockFd: number | null = null;

afterEach(() => {
  if (lockFd !== null) {
    closeSync(lockFd,);
    lockFd = null;
  }

  if (root) { rmSync(root, { recursive: true, force: true, },); }
},);

function freshRoot(): string {
  root = mkdtempSync(join(tmpdir(), "e2e-build-helpers-",),);
  return root;
}

describe("build lock deadline", () => {
  test("throws a named error with the owner pid when a live owner holds the lock", () => {
    const lockPath = join(freshRoot(), ".build-e2e.lock",);
    writeFileSync(lockPath, `${process.pid}\n`,);

    let caught: unknown;
    try {
      acquireBuildLock(lockPath, () => false, 150,);
    } catch (error) {
      caught = error;
    }

    expect(caught,).toBeInstanceOf(BuildLockTimeoutError,);
    expect((caught as BuildLockTimeoutError).ownerPid,).toBe(process.pid,);
    expect((caught as Error).message,).toContain(`pid ${process.pid}`,);
  });

  test("takes over a lock whose owner pid is gone", () => {
    const lockPath = join(freshRoot(), ".build-e2e.lock",);
    writeFileSync(lockPath, "99999999\n",);

    lockFd = acquireBuildLock(lockPath, () => false, 1000,);

    expect(lockFd,).toBeGreaterThan(0,);
    expect(readFileSync(lockPath, "utf8",),).toBe(`${process.pid}\n`,);
  });

  test("returns null without waiting when the build is already ready", () => {
    const lockPath = join(freshRoot(), ".build-e2e.lock",);
    writeFileSync(lockPath, `${process.pid}\n`,);

    expect(acquireBuildLock(lockPath, () => true, 0,),).toBeNull();
  });
});

describe("frontend source hash", () => {
  test("ignores mtime churn but changes with source content", () => {
    const frontend = join(freshRoot(), "src", "frontend",);
    mkdirSync(frontend, { recursive: true, },);
    const file = join(frontend, "chat.ts",);
    writeFileSync(file, "export const a = 1;\n",);

    const before = hashFrontendSources(root,);
    const touched = new Date(Date.now() + 60_000,);
    utimesSync(file, touched, touched,);
    expect(hashFrontendSources(root,),).toBe(before,);

    writeFileSync(file, "export const a = 2;\n",);
    expect(hashFrontendSources(root,),).not.toBe(before,);
  });
});

describe("docs source hash", () => {
  test("changes with src/routes content and stays content-addressed", () => {
    const routes = join(freshRoot(), "src", "routes", "v1",);
    mkdirSync(routes, { recursive: true, },);
    const file = join(routes, "index.ts",);
    writeFileSync(file, "export const a = 1;\n",);

    const before = hashDocsSources(root,);
    const touched = new Date(Date.now() + 60_000,);
    utimesSync(file, touched, touched,);
    expect(hashDocsSources(root,),).toBe(before,);

    writeFileSync(file, "export const a = 2;\n",);
    const after = hashDocsSources(root,);
    expect(after,).not.toBe(before,);
    expect(hashDocsSources(root,),).toBe(after,);

    writeFileSync(file, "export const a = 1;\n",);
    expect(hashDocsSources(root,),).toBe(before,);
  });

  test("ignores generated and skipped doc outputs", () => {
    const docs = join(freshRoot(), "docs",);
    mkdirSync(join(docs, "reference",), { recursive: true, },);
    const openapi = join(docs, "reference", "openapi.json",);
    const dist = join(docs, ".vitepress", "dist",);
    mkdirSync(dist, { recursive: true, },);
    writeFileSync(openapi, "{}\n",);
    writeFileSync(join(dist, "index.html",), "stale",);

    const before = hashDocsSources(root,);
    writeFileSync(openapi, '{"changed":true}\n',);
    writeFileSync(join(dist, "index.html",), "fresh",);
    expect(hashDocsSources(root,),).toBe(before,);
  });
});
