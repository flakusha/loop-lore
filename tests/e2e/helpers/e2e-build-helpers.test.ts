// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import {
  closeSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, } from "node:os";
import { dirname, join, relative, } from "node:path";
import { hashDocsSources, ROUTE_SOURCE_FILES, } from "./browser-docs-build";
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

/** Directory names that never hold source. */
const SKIP_DIRS = new Set(["node_modules", "dist", "build", "coverage", "target",],);
/** A module that imports the `Elysia` symbol (not just `t` from the same package). */
const ELYSIA_IMPORT = /import\s+\{[^}]*\bElysia\b[^}]*\}\s*from\s+["']elysia["']/;
/** An HTTP verb call — a route registration. */
const ROUTE_CALL = /\.(get|post|put|patch|delete|options|head|all)\s*\(/;
/** A fresh Elysia app — a route factory. */
const ELYSIA_APP = /new\s+Elysia\s*\(/;

/**
 * Route-carrying modules outside `src/routes`, found by scanning the source
 * tree: a file that imports the `Elysia` symbol and registers a route.
 *
 * This is the guard side of `ROUTE_SOURCE_FILES` and deliberately does not
 * share its list — a shared list would let a missing entry hide itself.
 */
function discoverRouteModules(repoRoot: string,): string[] {
  const found: string[] = [];
  const walk = (dir: string,): void => {
    for (const entry of readdirSync(dir, { withFileTypes: true, },)) {
      if (SKIP_DIRS.has(entry.name,)) { continue; }
      const path = join(dir, entry.name,);
      if (entry.isDirectory()) {
        walk(path,);
        continue;
      }

      if (!/\.(ts|tsx|mts|js|mjs)$/.test(entry.name,)) { continue; }
      const rel = relative(repoRoot, path,);
      if (rel.startsWith("src/routes/",)) { continue; }
      if (/\.(test|spec)\.[cm]?ts$/.test(rel,)) { continue; }
      const source = readFileSync(path, "utf8",);
      if (!ELYSIA_IMPORT.test(source,)) { continue; }
      if (!ROUTE_CALL.test(source,) && !ELYSIA_APP.test(source,)) { continue; }
      found.push(rel,);
    }
  };

  for (const dir of ["src", "packages",]) { walk(join(repoRoot, dir,),); }
  return found.sort();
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

  test("changes with a route-carrying module outside src/routes", () => {
    const file = join(freshRoot(), "src", "generation", "controller.ts",);
    mkdirSync(dirname(file,), { recursive: true, },);
    writeFileSync(file, "export const a = 1;\n",);

    const before = hashDocsSources(root,);
    writeFileSync(file, "export const a = 2;\n",);
    expect(hashDocsSources(root,),).not.toBe(before,);
  });

  test("ignores modules outside the route surface", () => {
    const file = join(freshRoot(), "src", "generation", "providers", "http-shared.ts",);
    mkdirSync(dirname(file,), { recursive: true, },);
    writeFileSync(file, "export const a = 1;\n",);

    const before = hashDocsSources(root,);
    writeFileSync(file, "export const a = 2;\n",);
    expect(hashDocsSources(root,),).toBe(before,);
  });

  test("lists only route modules that exist in the repo", () => {
    const repoRoot = join(import.meta.dir, "..", "..", "..",);
    for (const entry of ROUTE_SOURCE_FILES) {
      expect(existsSync(join(repoRoot, entry,),),).toBe(true,);
    }
  });

  test("wires every listed route module into the hash", () => {
    const base = freshRoot();
    for (const entry of ROUTE_SOURCE_FILES) {
      const file = join(base, ...entry.split("/",),);
      mkdirSync(dirname(file,), { recursive: true, },);
      writeFileSync(file, "export const a = 1;\n",);

      const before = hashDocsSources(base,);
      writeFileSync(file, "export const a = 2;\n",);
      expect(hashDocsSources(base,),).not.toBe(before,);
    }
  });

  test("covers every route-carrying module outside src/routes", () => {
    const repoRoot = join(import.meta.dir, "..", "..", "..",);
    const discovered = discoverRouteModules(repoRoot,);
    expect(discovered.length,).toBeGreaterThan(0,);
    for (const entry of discovered) {
      expect(ROUTE_SOURCE_FILES,).toContain(entry,);
    }
  });

  test("changes with the plugin registration module", () => {
    const file = join(freshRoot(), "src", "app", "register-plugins.ts",);
    mkdirSync(dirname(file,), { recursive: true, },);
    writeFileSync(file, "export const a = 1;\n",);

    const before = hashDocsSources(root,);
    writeFileSync(file, "export const a = 2;\n",);
    expect(hashDocsSources(root,),).not.toBe(before,);
  });
});
