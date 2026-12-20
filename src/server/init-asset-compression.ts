// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
// size-allow: 320

import { spawn, } from "node:child_process";
import {
  existsSync,
  lstatSync,
  readdirSync,
  readFileSync,
  realpathSync,
  statSync,
  unlinkSync,
  writeFileSync,
} from "node:fs";
import { join, resolve, } from "node:path";
import { compressAssets, copyDirectory, } from "../content/compress";
import { HASHED_ASSET_PATTERN, injectContentHashes, } from "../content/hash-injection";
import type { Logger, } from "../logger/types";
import { jsonParseOr, safeJsonStringify, } from "../utils";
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

// ── Stale-copy pruning (decision D4-A) ──────────────────────

/**
 * Manifest file recording, per source root, the relative paths this copy
 * step placed into the output dir on the last boot. Lives inside the
 * output dir; the static server denies dotfile path segments, so it
 * cannot be served.
 */
export const ASSET_COPY_MANIFEST_NAME = ".asset-copy-manifest.json";

/** Pre-compressed sidecar suffixes written by `compressFile`. */
const SIDECAR_EXTS = [".gz", ".br", ".zst",] as const;

/**
 * Read the previous copy manifest. Any malformed content is treated as
 * "no manifest": nothing is pruned and a fresh one is written.
 * @param publicDir - per-instance output dir
 * @returns parsed manifest object, or `null` when absent/corrupt
 */
function readCopyManifest(publicDir: string,): Record<string, unknown> | null {
  const manifestPath = join(publicDir, ASSET_COPY_MANIFEST_NAME,);
  if (!existsSync(manifestPath,)) { return null; }
  try {
    const parsed = jsonParseOr<unknown>(readFileSync(manifestPath, "utf8",), null,);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed,)) { return null; }
    return parsed as Record<string, unknown>;
  } catch {
    return null;
  }
}

/**
 * @param publicDir - per-instance output dir
 * @param manifest - per-root sorted relative path lists
 */
function writeCopyManifest(publicDir: string, manifest: Record<string, string[]>,): void {
  const serialized = safeJsonStringify(manifest, 2,);
  // Manifest values are plain string arrays; serialization cannot fail in
  // practice, and a skipped write simply means nothing is pruned next boot.
  if (!serialized.ok) { return; }
  writeFileSync(join(publicDir, ASSET_COPY_MANIFEST_NAME,), `${serialized.value}\n`,);
}

/**
 * @param dir - containment boundary
 * @param candidate - absolute path to test
 * @returns `true` when `candidate` is `dir` or lies underneath it
 */
function isInsideDir(dir: string, candidate: string,): boolean {
  const dirAbs = resolve(dir,);
  return candidate === dirAbs || candidate.startsWith(`${dirAbs}/`,);
}

/**
 * Resolve a manifest entry to an absolute path, rejecting crafted entries
 * (`..`, absolute paths) that escape the output dir.
 * @param publicDir - per-instance output dir
 * @param rel - manifest entry
 * @returns absolute path inside `publicDir`, or `null` when unsafe
 */
function safeManifestTarget(publicDir: string, rel: unknown,): string | null {
  if (typeof rel !== "string" || rel.length === 0) { return null; }
  const abs = resolve(publicDir, rel,);
  if (!isInsideDir(publicDir, abs,)) { return null; }
  return abs;
}

/**
 * Unlink a regular file only: never directories, never symlinks (so a
 * symlinked entry cannot make us follow out of the output dir), and never
 * anything whose resolved path leaves the output dir.
 * @param logger
 * @param path - absolute candidate path
 * @param dirReal - resolved output dir
 * @returns `true` when the file was unlinked
 */
function tryUnlinkRegularWithin(logger: Logger, path: string, dirReal: string,): boolean {
  try {
    const st = lstatSync(path,);
    if (st.isSymbolicLink() || !st.isFile()) { return false; }
    if (!isInsideDir(dirReal, realpathSync(path,),)) { return false; }
    unlinkSync(path,);
    return true;
  } catch (error) {
    const code = (error as { code?: unknown }).code;
    if (code !== "ENOENT") {
      logger.warn({ message: "Failed to prune stale asset", path, error: String(error,), },);
    }

    return false;
  }
}

/**
 * Delete output files that were copied by a previous boot but no longer
 * exist in any source tree, plus their compression sidecars. Entries that
 * the other copy root (views/public share one output dir) still owns are
 * kept; entries that were never copied by this step (bundle artefacts,
 * docs) are untouched because they are absent from the manifest.
 * @param logger
 * @param publicDir - per-instance output dir
 * @param previous - manifest read at boot
 * @param current - current per-root relative source file lists
 */
function pruneRemovedAssets(
  logger: Logger,
  publicDir: string,
  previous: Record<string, unknown>,
  current: Map<string, string[]>,
): void {
  const keep = new Set<string>();
  for (const rels of current.values()) {
    for (const rel of rels) { keep.add(rel,); }
  }

  let dirReal: string;
  try {
    dirReal = realpathSync(publicDir,);
  } catch {
    return;
  }

  let removed = 0;
  const deleted = new Set<string>();
  for (const entries of Object.values(previous,)) {
    if (!Array.isArray(entries,)) { continue; }
    for (const rel of entries) {
      if (keep.has(rel,)) { continue; }
      const abs = safeManifestTarget(publicDir, rel,);
      if (abs === null || deleted.has(abs,)) { continue; }
      if (tryUnlinkRegularWithin(logger, abs, dirReal,)) {
        deleted.add(abs,);
        removed++;
      }

      for (const ext of SIDECAR_EXTS) {
        tryUnlinkRegularWithin(logger, `${abs}${ext}`, dirReal,);
      }
    }
  }

  if (removed > 0) {
    logger.info({ message: "Pruned assets removed from source", removed, },);
  }
}

/**
 * Ensure the frontend bundle exists (auto-build if missing), copy source
 * public/views into the instance output dir, prune files deleted from the
 * source trees, pre-compress static assets, and inject content-hash
 * references into HTML for immutable-cache support.
 * @param logger
 * @returns {Promise<void>}
 */
export async function initAssetCompression(logger: Logger,): Promise<void> {
  const roots = resolveAssetRoots();
  const destinationPublicDirectory = roots.publicDir;
  const compiled = import.meta.dir.includes("$bunfs",);

  // ── Auto-build frontend JS if missing ────────────────────
  if (!frontendBundlePresent(destinationPublicDirectory,)) {
    if (compiled) {
      logger.error({
        message:
          "Frontend assets missing in compiled runtime — provide prebuilt assets (set LOOP_LORE_ASSET_OUTPUT_DIR to a directory containing public/ with the frontend bundle)",
      },);

      return;
    }

    logger.info({ message: "Frontend JS not built — auto-building...", },);
    const status = await buildFrontend(roots.repoRoot, roots.baseDir,);

    if (status === 0) {
      logger.info({ message: "Frontend build complete", },);
    } else {
      logger.error({ message: "Frontend build failed — some features unavailable", },);
    }
  }

  if (compiled) {
    logger.info({ message: "Compiled runtime: skipping source asset sync", },);
    return;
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

  // ── Prune assets deleted from the source trees (D4-A) ──────
  // public and views merge into one output dir; both roots are compared
  // against the previous manifest so a name still owned by the other root
  // is never deleted.
  const copyRoots = [
    { root: "public", src: sourcePublicDirectory, },
    { root: "views", src: sourceViewsDirectory, },
  ] as const;

  const currentByRoot = new Map<string, string[]>();
  for (const { root, src, } of copyRoots) {
    currentByRoot.set(root, existsSync(src,) ? collectFilesRecursive(src,) : [],);
  }

  const previousManifest = readCopyManifest(destinationPublicDirectory,);
  if (previousManifest !== null) {
    pruneRemovedAssets(logger, destinationPublicDirectory, previousManifest, currentByRoot,);
  }

  const newManifest: Record<string, string[]> = {};
  for (const [root, rels,] of currentByRoot) {
    newManifest[root] = [...rels,].sort();
  }

  writeCopyManifest(destinationPublicDirectory, newManifest,);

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
