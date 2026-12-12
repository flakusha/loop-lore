// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { spawn, } from "node:child_process";
import { existsSync, readdirSync, statSync, } from "node:fs";
import { join, } from "node:path";
import { compressAssets, copyDirectory, } from "../content/compress";
import { HASHED_ASSET_PATTERN, injectContentHashes, } from "../content/hash-injection";
import type { Logger, } from "../logger/types";
import { resolveAssetRoots, } from "./asset-roots";

/**
 * The build emits `alpine-init-<hash>.js`, never `app.js`. A legacy unhashed
 * build still counts so existing installs do not rebuild on every boot.
 * @param publicDir - resolved public output dir
 * @returns true when a usable bundle is present
 */
export function frontendBundlePresent(publicDir: string,): boolean {
  try {
    if (existsSync(join(publicDir, "app.js",),)) { return true; }
    return readdirSync(publicDir,).some((file,) => file.endsWith(".js",) && HASHED_ASSET_PATTERN.test(file,));
  } catch {
    return false;
  }
}

/**
 * Async build: a sync spawn would block the listener while probes wait.
 * @param repoRoot - checkout to run the build script in
 * @param baseDir - per-instance output dir forwarded to the build script
 * @returns the build exit code
 */
async function buildFrontend(repoRoot: string, baseDir: string,): Promise<number> {
  return new Promise<number>((resolve,) => {
    const child = spawn("bun", ["run", "build:frontend",], {
      cwd: repoRoot,
      stdio: ["ignore", "inherit", "inherit",],
      env: { ...process.env, LOOP_LORE_ASSET_OUTPUT_DIR: baseDir, },
    },);

    child.once("error", () => resolve(1,),);
    child.once("close", (code,) => resolve(code ?? 1,),);
  },);
}

/**
 * Recursively collect POSIX-style relative paths for every regular file under
 * `dir` (e.g. `img/app-icon-192.png`), matching `copyDirectory` traversal.
 * @param dir - root directory to enumerate
 * @returns relative file paths inside `dir`
 */
function collectFilesRecursive(dir: string,): string[] {
  const files: string[] = [];
  if (!existsSync(dir,)) { return files; }

  /**
   * @param current - current directory on disk
   * @param prefix - accumulated POSIX relative prefix
   */
  function walk(current: string, prefix: string,): void {
    for (const entry of readdirSync(current, { withFileTypes: true, },)) {
      const rel = prefix ? `${prefix}/${entry.name}` : entry.name;
      if (entry.isDirectory()) {
        walk(join(current, entry.name,), rel,);
      } else if (entry.isFile()) {
        files.push(rel,);
      }
    }
  }

  walk(dir, "",);
  return files;
}

/**
 * Ensure the frontend bundle exists (auto-build if missing), copy source
 * public/views into the instance output dir, pre-compress static assets, and
 * inject content-hash references into HTML for immutable-cache support.
 * @param logger
 * @returns {Promise<void>}
 */
export async function initAssetCompression(logger: Logger,): Promise<void> {
  const roots = resolveAssetRoots();
  const destinationPublicDirectory = roots.publicDir;

  // ── Auto-build frontend JS if missing ────────────────────
  if (!frontendBundlePresent(destinationPublicDirectory,)) {
    logger.info({ message: "Frontend JS not built — auto-building...", },);
    const status = await buildFrontend(roots.repoRoot, roots.baseDir,);

    if (status === 0) {
      logger.info({ message: "Frontend build complete", },);
    } else {
      logger.error({ message: "Frontend build failed — some features unavailable", },);
    }
  }

  const sourcePublicDirectory = join(roots.repoRoot, "src", "public",);
  const sourceViewsDirectory = join(roots.repoRoot, "src", "views",);

  // Helper: check if source is newer than destination
  /**
   * @param srcDir - source directory path
   * @param destDir - destination directory path
   * @returns `true` when the destination is missing, any source file is missing
   * from the destination, or any source file has a newer mtime than its
   * destination counterpart.
   */
  function needsCompression(srcDir: string, destDir: string,): boolean {
    if (!existsSync(destDir,)) { return true; }
    const srcFiles = collectFilesRecursive(srcDir,);
    for (const f of srcFiles) {
      const srcPath = join(srcDir, f,);
      const destPath = join(destDir, f,);
      if (!existsSync(destPath,)) { return true; }
      const srcStat = statSync(srcPath,);
      const destStat = statSync(destPath,);
      if (srcStat.mtimeMs > destStat.mtimeMs) { return true; }
    }

    return false;
  }

  // ── Detect stale copies, then refresh them (order matters) ──
  // needsCompression must run BEFORE copyDirectory: copyFileSync does not
  // preserve source mtimes, so a post-copy comparison always sees a fresh
  // destination and never triggers compression.
  const compressionJobs: { label: string; src: string; dest: string }[] = [];
  if (existsSync(sourcePublicDirectory,)) {
    if (needsCompression(sourcePublicDirectory, destinationPublicDirectory,)) {
      copyDirectory(sourcePublicDirectory, destinationPublicDirectory,);
      compressionJobs.push({ label: "public", src: sourcePublicDirectory, dest: destinationPublicDirectory, },);
    }
  }

  if (existsSync(sourceViewsDirectory,)) {
    if (needsCompression(sourceViewsDirectory, destinationPublicDirectory,)) {
      copyDirectory(sourceViewsDirectory, destinationPublicDirectory,);
      compressionJobs.push({ label: "views", src: sourceViewsDirectory, dest: destinationPublicDirectory, },);
    }
  }

  if (existsSync(roots.sourceDocsDir,)) {
    if (roots.docsDir !== roots.sourceDocsDir) {
      copyDirectory(roots.sourceDocsDir, roots.docsDir,);
    }

    compressionJobs.push({ label: "docs", src: roots.sourceDocsDir, dest: roots.docsDir, },);
  }

  // Inject content-hashed filenames into HTML (enables immutable cache for hashed assets)
  // BEFORE compressing: sidecars (.gz/.br/.zst) must embed the hashed references, matching
  // the build-script order (src/build/compress.ts: inject → compress). Runs after
  // copyDirectory so newly-copied HTML templates also get hashed references.
  const hashResult = injectContentHashes(destinationPublicDirectory,);
  if (hashResult.replaced > 0) {
    logger.info({
      message: "Hash-injected references",
      replaced: hashResult.replaced,
      skipped: hashResult.skipped,
    },);
  }

  // ── Pre-compress static assets (parallel, graceful on failure) ──
  if (compressionJobs.length > 0) {
    const promises: Promise<void>[] = [];
    for (const job of compressionJobs) {
      promises.push(
        (async () => {
          const result = await compressAssets(job.src, job.dest,);
          if (result.total > 0) {
            logger.info({
              message: `Compressed ${job.label}`,
              total: result.total,
              bytes: result.originalBytes,
              gz: result.compressedBytes.gz,
              zst: result.compressedBytes.zst,
              br: result.compressedBytes.br,
            },);
          }
        })(),
      );
    }

    const results = await Promise.allSettled(promises,);
    for (const r of results) {
      if (r.status === "rejected") {
        logger.warn({ message: "Asset compression failed", error: String(r.reason,), },);
      }
    }
  }
}
