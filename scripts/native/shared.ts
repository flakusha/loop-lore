// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Shared vocabulary for the Rust WASM toolchain resolver
 * (scripts/native/toolchain.ts) and the component provisioner
 * (scripts/native/provision.ts): the one target both stages need, the two
 * host locations they agree on, and the install record both read.
 */
import { existsSync, readFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";

/** The one target the native build stages need. */
export const WASM_TARGET = "wasm32-unknown-unknown";

/** Repo root, resolved from this file's location (scripts/native/ -> root). */
export const REPO_ROOT = join(import.meta.dir, "..", "..",);

/**
 * The wasm-bindgen CLI version the crate REQUIRES. A CLI whose version differs
 * from the wasm-bindgen crate emits glue that rejects the module at runtime, so
 * every install hint names the pinned number. Read from the workspace
 * `Cargo.lock` — this is a unified workspace, there is no per-crate lockfile.
 * @returns the pinned crate version, or null when Cargo.lock is absent/unreadable
 */
export function pinnedWasmBindgenVersion(): string | null {
  const lockPath = join(REPO_ROOT, "Cargo.lock",);
  if (!existsSync(lockPath,)) { return null; }

  const lines = readFileSync(lockPath, "utf8",).split("\n",);
  for (const [index, line,] of lines.entries()) {
    if (line.trim() !== 'name = "wasm-bindgen"') { continue; }
    const version = /version = "([^"]+)"/.exec(lines[index + 1] ?? "",);
    if (version) { return version[1]; }
  }

  return null;
}

/** Official component server (no keys, version-pinned URLs). */
export const DIST_BASE = "https://static.rust-lang.org/dist";

/**
 * Shared build-scratch root for the rustc wasm std overlay and the
 * wasm-bindgen CLI install, under the platform temp dir (`tmpdir()`,
 * `<tmpdir>/cargo` on Linux — the operator shared scratch). These are
 * install-once, read-mostly assets deliberately SHARED across worktrees so a
 * concurrent check/finalize run never re-downloads the toolchain. This root
 * is INDEPENDENT of the cargo compile target dir: `CARGO_BUILD_SCRATCH_ROOT`
 * relocates the installs, while cargo target dirs resolve per worktree via
 * `scripts/cargo-target-dir.mjs` (`applyCargoTargetDir`) — exporting a
 * per-worktree `CARGO_TARGET_DIR` must not fork the installs. Concurrency
 * note: two drivers racing a FIRST install into the same versioned
 * `INSTALL_ROOT`/overlay prefix are not serialized by a repo-side lock; the
 * window is the one-time download, and a re-run repairs a partial install.
 */
export const BUILD_SCRATCH_ROOT = process.env.CARGO_BUILD_SCRATCH_ROOT ??
  join(tmpdir(), "cargo",);

/** wasm std overlay root under the shared build scratch. */
export const OVERLAY_ROOT = join(BUILD_SCRATCH_ROOT, "native-toolchain",);

/** One discovered rustc installation. */
export interface RustcInstall {
  /** absolute rustc path */
  path: string;
  /** semver only, e.g. `1.99.0` */
  version: string;
  /** rustc --print sysroot */
  sysroot: string;
  /** host triple, e.g. `x86_64-unknown-linux-gnu` */
  host: string;
}
