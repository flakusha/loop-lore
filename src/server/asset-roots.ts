// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Mutable asset roots. With an explicit instance/XDG env the build and
 * compression outputs live under that instance's state dir, so two instances
 * (or worktrees) never race over the checkout's `dist/`. Without one, the
 * repo-local paths stay the default for existing installs.
 */
import { join, resolve, } from "node:path";
import { resolveInstanceDir, } from "../config/state-dir";

export interface AssetRoots {
  /** Repo root, used as the build's explicit cwd. */
  repoRoot: string;
  /** Base dir passed to the build script via LOOP_LORE_ASSET_OUTPUT_DIR. */
  baseDir: string;
  publicDir: string;
  docsDir: string;
  /** Read-only docs build in the checkout; never compressed in place. */
  sourceDocsDir: string;
}

/**
 * @param env - environment to read (defaults to process.env)
 * @returns all mutable and read-only asset roots for this instance
 */
export function resolveAssetRoots(env: NodeJS.ProcessEnv = process.env,): AssetRoots {
  const repoRoot = resolve(import.meta.dir, "../..",);
  const sourceDocsDir = join(repoRoot, "docs", ".vitepress", "dist",);
  const explicit = env.LOOP_LORE_ASSET_OUTPUT_DIR;
  const perInstance = env.LOOP_LORE_STATE_DIR !== undefined ||
    env.LOOP_LORE_INSTANCE !== undefined || env.XDG_STATE_HOME !== undefined;

  const baseDir = explicit
    ? resolve(explicit,)
    : perInstance
    ? join(resolveInstanceDir(env,), "assets",)
    : join(repoRoot, "dist",);

  return {
    repoRoot,
    baseDir,
    publicDir: join(baseDir, "public",),
    docsDir: explicit || perInstance ? join(baseDir, "docs",) : sourceDocsDir,
    sourceDocsDir,
  };
}
