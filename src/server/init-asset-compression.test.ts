// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// src/server/init-asset-compression.test.ts — Boot-time asset pipeline:
// auto-build of the frontend bundle, copy of src/public + src/views into
// dist/public, pre-compression, and content-hash injection. The source
// resolves every path from its own location (src/server/), so the tests
// redirect those roots to temp fixtures via a node:fs mock and stub the
// build/compress/hash-injection boundaries.

import { afterEach, beforeEach, expect, mock, test, } from "bun:test";
import { EventEmitter, } from "node:events";
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { HASHED_ASSET_PATTERN as REAL_HASH_PATTERN, } from "../content/hash-injection";
import type { Logger, } from "../logger/types";
import { describeOrSkip, ISOLATED, } from "../test-utils/isolate-only";

// Paths the source resolves from src/server/.
const DIST_PUBLIC = join(import.meta.dir, "..", "..", "dist", "public",);
const SRC_PUBLIC = join(import.meta.dir, "..", "..", "src", "public",);
const SRC_VIEWS = join(import.meta.dir, "..", "..", "src", "views",);
const DOCS = join(import.meta.dir, "..", "..", "docs", ".vitepress", "dist",);

interface Fixtures {
  distPublic: string;
  srcPublic: string;
  srcViews: string;
  docs: string;
}

function getFixtures(): Fixtures {
  const fx = (globalThis as { __iapFixtures?: Fixtures }).__iapFixtures;
  if (!fx) { throw new Error("fixtures not initialized — suite must run under --isolate",); }
  return fx;
}

function redirectWithFixtures(p: unknown, fx: Fixtures,): string {
  const s = String(p,);
  const map = [
    [DIST_PUBLIC, fx.distPublic,],
    [SRC_PUBLIC, fx.srcPublic,],
    [SRC_VIEWS, fx.srcViews,],
    [DOCS, fx.docs,],
  ] as const;

  for (const [real, fixture,] of map) {
    if (s === real || s.startsWith(`${real}/`,)) { return fixture + s.slice(real.length,); }
  }

  return s;
}

function copyFixtureTree(src: string, dest: string,): void {
  if (!existsSync(src,)) { return; }
  for (const entry of readdirSync(src, { withFileTypes: true, },)) {
    const from = join(src, entry.name,);
    const to = join(dest, entry.name,);
    if (entry.isDirectory()) {
      copyFixtureTree(from, to,);
    } else if (entry.isFile()) {
      mkdirSync(join(to, "..",), { recursive: true, },);
      copyFileSync(from, to,);
    }
  }
}

// Call logs captured by the module mocks below; reset per test.
const spawnSyncCalls: unknown[][] = [];
const copyDirectoryCalls: [string, string,][] = [];
const compressAssetsCalls: [string, string,][] = [];
const injectContentHashesCalls: string[] = [];
/** Unified ordering of copy/inject/compress boundary calls ("copy"|"inject"|"compress"). */
const boundaryCallOrder: string[] = [];

if (ISOLATED) {
  mock.module("node:fs", () => {
    const actual = require("node:fs",);
    const fx: Fixtures = {
      distPublic: mkdtempSync(join(tmpdir(), "ll-iap-dist-",),),
      // Source-dir fixtures are NOT created — existsSync() on them returns
      // false until a test writes a file (which creates the dir).
      srcPublic: join(tmpdir(), `ll-iap-pub-${Math.random().toString(36,).slice(2, 10,)}`,),
      srcViews: join(tmpdir(), `ll-iap-views-${Math.random().toString(36,).slice(2, 10,)}`,),
      docs: join(tmpdir(), `ll-iap-docs-${Math.random().toString(36,).slice(2, 10,)}`,),
    };

    (globalThis as { __iapFixtures?: Fixtures }).__iapFixtures = fx;

    return {
      ...actual,
      existsSync: (p: unknown,) => actual.existsSync(redirectWithFixtures(p, fx,),),
      statSync: (p: unknown,) => actual.statSync(redirectWithFixtures(p, fx,),),
      lstatSync: (p: unknown,) => actual.lstatSync(redirectWithFixtures(p, fx,),),
      readdirSync: (p: unknown, ...args: unknown[]) => actual.readdirSync(redirectWithFixtures(p, fx,), ...args,),
      readFileSync: (p: unknown, ...args: unknown[]) => actual.readFileSync(redirectWithFixtures(p, fx,), ...args,),
      writeFileSync: (p: unknown, ...args: unknown[]) => actual.writeFileSync(redirectWithFixtures(p, fx,), ...args,),
      unlinkSync: (p: unknown,) => actual.unlinkSync(redirectWithFixtures(p, fx,),),
      realpathSync: (p: unknown,) => actual.realpathSync(redirectWithFixtures(p, fx,),),
    };
  },);

  mock.module("node:child_process", () => ({
    spawn: (...args: unknown[]) => {
      spawnSyncCalls.push(args,);
      const child = new EventEmitter();
      setImmediate(() => child.emit("close", 0,));
      return child;
    },
  }),);

  mock.module("../content/compress", () => ({
    compressAssets: async (src: string, dest: string,) => {
      compressAssetsCalls.push([src, dest,],);
      boundaryCallOrder.push("compress",);
      return { total: 0, originalBytes: 0, compressedBytes: { gz: 0, zst: 0, br: 0, }, };
    },
    copyDirectory: (src: string, dest: string,) => {
      copyDirectoryCalls.push([src, dest,],);
      boundaryCallOrder.push("copy",);
      const fx = getFixtures();
      copyFixtureTree(redirectWithFixtures(src, fx,), redirectWithFixtures(dest, fx,),);
    },
  }),);

  mock.module("../content/hash-injection", () => ({
    HASHED_ASSET_PATTERN: REAL_HASH_PATTERN,
    injectContentHashes: (dir: string,) => {
      injectContentHashesCalls.push(dir,);
      boundaryCallOrder.push("inject",);
      return { replaced: 0, skipped: 0, };
    },
  }),);
}

const { initAssetCompression, } = await import("./init-asset-compression");

// ── Fakes ────────────────────────────────────────────────────

interface LogCall {
  level: string;
  message: unknown;
}

function makeLogger(): { logger: Logger; calls: LogCall[] } {
  const calls: LogCall[] = [];
  const rec = (level: string,) => (message: unknown,): void => {
    calls.push({ level, message, },);
  };

  const logger = {
    trace: rec("trace",),
    debug: rec("debug",),
    info: rec("info",),
    warn: rec("warn",),
    error: rec("error",),
    fatal: rec("fatal",),
    child: () => logger,
    addTransport: () => {},
    setBindings: () => {},
    flush: async () => {},
  };

  return { logger: logger as unknown as Logger, calls, };
}

function resetFixtures(): void {
  const fx = getFixtures();
  // Only distPublic is a real fixture dir; the source-dir paths are left
  // non-existent so existsSync() returns false until a test creates them.
  rmSync(fx.distPublic, { recursive: true, force: true, },);
  mkdirSync(fx.distPublic, { recursive: true, },);
  for (const dir of [fx.srcPublic, fx.srcViews, fx.docs,]) {
    rmSync(dir, { recursive: true, force: true, },);
  }
}

beforeEach(() => {
  resetFixtures();
  spawnSyncCalls.length = 0;
  copyDirectoryCalls.length = 0;
  compressAssetsCalls.length = 0;
  injectContentHashesCalls.length = 0;
  boundaryCallOrder.length = 0;
},);

afterEach(() => {
  const fx = getFixtures();
  for (const dir of [fx.distPublic, fx.srcPublic, fx.srcViews, fx.docs,]) {
    rmSync(dir, { recursive: true, force: true, },);
  }
},);

function writeFixture(root: string, rel: string, content: string,): void {
  const full = join(root, rel,);
  mkdirSync(join(full, "..",), { recursive: true, },);
  writeFileSync(full, content,);
}

// ── Tests ────────────────────────────────────────────────────

describeOrSkip("initAssetCompression", () => {
  test("auto-builds when the real hashed bundle is missing", async () => {
    const { logger, calls, } = makeLogger();
    await initAssetCompression(logger,);
    expect(spawnSyncCalls,).toHaveLength(1,);
    expect(spawnSyncCalls[0]?.[0],).toBe("bun",);
    expect(spawnSyncCalls[0]?.[1],).toEqual(["run", "build:frontend",],);
    expect(calls.some((c,) => JSON.stringify(c.message,).includes("Frontend build complete",)),).toBe(true,);
  });

  test("skips the auto-build when the hashed bundle already exists", async () => {
    const fx = getFixtures();
    writeFixture(fx.distPublic, "alpine-init-a1b2c3d4.js", "bundle",);
    const { logger, calls, } = makeLogger();
    await initAssetCompression(logger,);
    expect(spawnSyncCalls,).toHaveLength(0,);
    expect(calls.some((c,) => JSON.stringify(c.message,).includes("Frontend JS not built",)),).toBe(false,);
  });

  test("copies source directories into the destination", async () => {
    const fx = getFixtures();
    writeFixture(fx.distPublic, "app.js", "bundle",);
    writeFixture(fx.srcPublic, "style.css", "body{}",);
    const { logger, } = makeLogger();
    await initAssetCompression(logger,);
    expect(copyDirectoryCalls.some(([src, dest,],) => src === SRC_PUBLIC && dest === DIST_PUBLIC),).toBe(true,);
  });

  test("compresses assets when source files are present", async () => {
    const fx = getFixtures();
    writeFixture(fx.distPublic, "app.js", "bundle",);
    writeFixture(fx.srcPublic, "style.css", "body{}",);
    const { logger, } = makeLogger();
    await initAssetCompression(logger,);
    expect(compressAssetsCalls.some(([src, dest,],) => src === SRC_PUBLIC && dest === DIST_PUBLIC),).toBe(true,);
  });

  test("runs hash injection over the destination directory", async () => {
    const fx = getFixtures();
    writeFixture(fx.distPublic, "app.js", "bundle",);
    const { logger, } = makeLogger();
    await initAssetCompression(logger,);
    expect(injectContentHashesCalls,).toContain(DIST_PUBLIC,);
  });

  test("does nothing when no source directories exist", async () => {
    const fx = getFixtures();
    writeFixture(fx.distPublic, "app.js", "bundle",);
    const { logger, } = makeLogger();
    await initAssetCompression(logger,);
    expect(copyDirectoryCalls,).toHaveLength(0,);
    expect(compressAssetsCalls,).toHaveLength(0,);
  });

  test("evaluates staleness before copying, skipping an up-to-date destination", async () => {
    const fx = getFixtures();
    writeFixture(fx.distPublic, "app.js", "bundle",);
    writeFixture(fx.srcPublic, "style.css", "body{}",);
    // Simulate a completed prior copy: destination at least as new as source.
    writeFixture(fx.distPublic, "style.css", "body{}",);
    const { logger, } = makeLogger();
    await initAssetCompression(logger,);
    // copyFileSync drops source mtimes, so the check must run pre-copy;
    // a post-copy check would always see a fresh destination.
    expect(copyDirectoryCalls,).toHaveLength(0,);
    expect(compressAssetsCalls,).toHaveLength(0,);
  });

  test("hash-injects before compressing so sidecars embed hashed references", async () => {
    const fx = getFixtures();
    writeFixture(fx.distPublic, "app.js", "bundle",);
    writeFixture(fx.srcPublic, "style.css", "body{}",);
    const { logger, } = makeLogger();
    await initAssetCompression(logger,);
    expect(injectContentHashesCalls,).toContain(DIST_PUBLIC,);
    expect(compressAssetsCalls.some(([src, dest,],) => src === SRC_PUBLIC && dest === DIST_PUBLIC),).toBe(true,);
    // Build-script order: copy → inject → compress (sidecars embed hashed refs).
    expect(boundaryCallOrder.indexOf("inject",),).toBeGreaterThan(boundaryCallOrder.indexOf("copy",),);
    expect(boundaryCallOrder.indexOf("compress",),).toBeGreaterThan(boundaryCallOrder.indexOf("inject",),);
  });

  test("routes mutable output to the explicit per-instance dir", async () => {
    const fx = getFixtures();
    const outputDir = join(
      import.meta.dir,
      "..",
      "..",
      ".tmp",
      `ll-iap-output-${Math.random().toString(36,).slice(2, 10,)}`,
    );

    const saved = process.env.LOOP_LORE_ASSET_OUTPUT_DIR;
    process.env.LOOP_LORE_ASSET_OUTPUT_DIR = outputDir;
    try {
      writeFixture(fx.distPublic, "app.js", "bundle",);
      writeFixture(fx.srcPublic, "style.css", "body{}",);
      const { logger, } = makeLogger();
      await initAssetCompression(logger,);
      expect(injectContentHashesCalls,).toContain(join(outputDir, "public",),);
      const options = spawnSyncCalls[0]?.[2] as { cwd?: string; env?: Record<string, string> };
      expect(options?.cwd,).toBe(join(import.meta.dir, "..", "..",),);
      expect(options?.env?.LOOP_LORE_ASSET_OUTPUT_DIR,).toBe(outputDir,);
    } finally {
      if (saved === undefined) { delete process.env.LOOP_LORE_ASSET_OUTPUT_DIR; }
      else { process.env.LOOP_LORE_ASSET_OUTPUT_DIR = saved; }

      rmSync(outputDir, { recursive: true, force: true, },);
    }
  });

  test("re-copies when only a deeply nested source file changes after initial sync", async () => {
    const fx = getFixtures();
    writeFixture(fx.distPublic, "app.js", "bundle",);
    writeFixture(fx.srcPublic, "style.css", "body{}",);
    writeFixture(fx.srcPublic, "css/components/card.css", ".card{color:red}",);
    const { logger, } = makeLogger();
    await initAssetCompression(logger,);

    const destNested = join(fx.distPublic, "css", "components", "card.css",);
    expect(readFileSync(destNested, "utf8",),).toBe(".card{color:red}",);

    // Pin top-level and destination mtimes so only the nested source is newer.
    const baselineSec = 1_700_000_000;
    const newerSec = baselineSec + 10;
    utimesSync(join(fx.srcPublic, "style.css",), baselineSec, baselineSec,);
    utimesSync(join(fx.distPublic, "style.css",), baselineSec, baselineSec,);
    utimesSync(destNested, baselineSec, baselineSec,);

    copyDirectoryCalls.length = 0;
    compressAssetsCalls.length = 0;

    writeFixture(fx.srcPublic, "css/components/card.css", ".card{color:blue}",);
    utimesSync(join(fx.srcPublic, "css", "components", "card.css",), newerSec, newerSec,);

    await initAssetCompression(logger,);

    expect(copyDirectoryCalls,).toEqual([[SRC_PUBLIC, DIST_PUBLIC,],],);
    expect(compressAssetsCalls,).toEqual([[SRC_PUBLIC, DIST_PUBLIC,],],);
    expect(readFileSync(destNested, "utf8",),).toBe(".card{color:blue}",);
  });

  test("does not re-copy a flat, in-sync tree", async () => {
    const fx = getFixtures();
    writeFixture(fx.distPublic, "app.js", "bundle",);
    writeFixture(fx.srcPublic, "style.css", "body{color:black}",);
    writeFixture(fx.srcPublic, "robots.txt", "User-agent: *",);
    // Seed matching destination files with sentinel bodies and equal mtimes;
    // any unexpected re-copy would both invoke the spies and overwrite them.
    writeFixture(fx.distPublic, "style.css", "sentinel-css",);
    writeFixture(fx.distPublic, "robots.txt", "sentinel-robots",);
    const syncedSec = 1_700_000_000;
    utimesSync(join(fx.srcPublic, "style.css",), syncedSec, syncedSec,);
    utimesSync(join(fx.srcPublic, "robots.txt",), syncedSec, syncedSec,);
    utimesSync(join(fx.distPublic, "style.css",), syncedSec, syncedSec,);
    utimesSync(join(fx.distPublic, "robots.txt",), syncedSec, syncedSec,);

    const { logger, } = makeLogger();
    await initAssetCompression(logger,);

    expect(copyDirectoryCalls,).toHaveLength(0,);
    expect(compressAssetsCalls,).toHaveLength(0,);
    expect(readFileSync(join(fx.distPublic, "style.css",), "utf8",),).toBe("sentinel-css",);
    expect(readFileSync(join(fx.distPublic, "robots.txt",), "utf8",),).toBe("sentinel-robots",);
  });

  test("prunes a source-deleted file and its sidecars on the next boot", async () => {
    const fx = getFixtures();
    writeFixture(fx.distPublic, "app.js", "bundle",);
    writeFixture(fx.srcPublic, "style.css", "body{}",);
    const { logger, calls, } = makeLogger();
    await initAssetCompression(logger,);
    expect(existsSync(join(fx.distPublic, "style.css",),),).toBe(true,);

    // Simulate compression sidecars from boot 1.
    writeFixture(fx.distPublic, "style.css.gz", "gz",);
    writeFixture(fx.distPublic, "style.css.br", "br",);
    writeFixture(fx.distPublic, "style.css.zst", "zst",);

    // File removed from source before boot 2.
    rmSync(join(fx.srcPublic, "style.css",),);
    await initAssetCompression(logger,);

    expect(existsSync(join(fx.distPublic, "style.css",),),).toBe(false,);
    expect(existsSync(join(fx.distPublic, "style.css.gz",),),).toBe(false,);
    expect(existsSync(join(fx.distPublic, "style.css.br",),),).toBe(false,);
    expect(existsSync(join(fx.distPublic, "style.css.zst",),),).toBe(false,);
    expect(calls.some((c,) => JSON.stringify(c.message,).includes("Pruned assets removed from source",)),).toBe(true,);
  });

  test("keeps output files that were never copied by this step", async () => {
    const fx = getFixtures();
    writeFixture(fx.distPublic, "app.js", "bundle",);
    writeFixture(fx.srcPublic, "style.css", "body{}",);
    const { logger, } = makeLogger();
    await initAssetCompression(logger,);

    // Bundle artefact: never in any source tree, never in the manifest.
    writeFixture(fx.distPublic, "alpine-init-deadbeef.js", "bundle-v2",);
    rmSync(join(fx.srcPublic, "style.css",),);
    await initAssetCompression(logger,);

    expect(existsSync(join(fx.distPublic, "alpine-init-deadbeef.js",),),).toBe(true,);
    expect(readFileSync(join(fx.distPublic, "alpine-init-deadbeef.js",), "utf8",),).toBe("bundle-v2",);
  });

  test("first boot without a manifest prunes nothing but writes one", async () => {
    const fx = getFixtures();
    // Orphan file pre-dating any manifest (old instance dir).
    writeFixture(fx.distPublic, "orphan.css", "stale{}",);
    writeFixture(fx.srcPublic, "kept.css", "fresh{}",);
    const { logger, } = makeLogger();
    await initAssetCompression(logger,);

    expect(existsSync(join(fx.distPublic, "orphan.css",),),).toBe(true,);
    const manifestPath = join(fx.distPublic, ".asset-copy-manifest.json",);
    expect(existsSync(manifestPath,),).toBe(true,);
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8",),) as Record<string, string[]>;
    expect(manifest.public,).toEqual(["kept.css",],);
    expect(manifest.views,).toEqual([],);
  });

  test("ignores manifest entries crafted to escape the output dir", async () => {
    const fx = getFixtures();
    const escaped = join(fx.distPublic, "..", "escaped.txt",);
    writeFileSync(escaped, "precious",);
    // Symlink inside the output dir pointing outside must not be followed.
    symlinkSync(escaped, join(fx.distPublic, "link.css",),);
    const manifestPath = join(fx.distPublic, ".asset-copy-manifest.json",);
    writeFileSync(
      manifestPath,
      JSON.stringify({
        public: ["../escaped.txt", "link.css", "/etc/passwd", "../../x.txt",],
      },),
    );

    writeFixture(fx.srcPublic, "style.css", "body{}",);
    const { logger, } = makeLogger();
    await initAssetCompression(logger,);

    expect(readFileSync(escaped, "utf8",),).toBe("precious",);
    expect(existsSync(join(fx.distPublic, "link.css",),),).toBe(true,);
    // The manifest is rewritten with the real current source inventory.
    const manifest = JSON.parse(readFileSync(manifestPath, "utf8",),) as Record<string, string[]>;
    expect(manifest.public,).toEqual(["style.css",],);
  });
},);
