// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-worktree `CARGO_TARGET_DIR` resolution.
 *
 * Every cargo invocation in this repo — the Rust gates (`cargo clippy` /
 * `cargo fmt` / `cargo test` via the package scripts), the build stages
 * (`scripts/build-native.ts`, `scripts/build-egui-wasm.ts`) and the wasm
 * check — otherwise lands in ONE shared target directory (the host's ambient
 * `CARGO_TARGET_DIR`, typically `<tmpdir>/cargo`). Cargo serializes builds on
 * a lock inside that directory, so two concurrent check/finalize drivers in
 * DIFFERENT worktrees block each other for the whole compile. The default
 * here is keyed by the WORKTREE (a short hash of the project root), so it is
 * warm across runs in the same worktree, distinct across concurrent
 * worktrees, and never cold-compiles a second time for the same tree; the
 * crates.io registry cache under `CARGO_HOME` stays shared, so downloads are
 * still paid once. The rustc wasm overlay and wasm-bindgen CLI installs are
 * shared too — they resolve from `BUILD_SCRATCH_ROOT`
 * (`CARGO_BUILD_SCRATCH_ROOT`, independent of this variable) in
 * `scripts/native/shared.ts`.
 *
 * Resolution order:
 * 1. An explicitly set `CARGO_TARGET_DIR` WINS untouched — operators pin a
 *    shared warm dir deliberately.
 * 2. Otherwise `<tmpdir>/cargo-<hash(root)>` for the given project root
 *    (default `process.cwd()`); the check runner passes `PROJECT_ROOT`, the
 *    build stages pass `REPO_ROOT`, so standalone builds and the runner share
 *    the worktree's warm directory.
 *
 * Call `applyCargoTargetDir()` once per driver process BEFORE spawning cargo
 * (the runner does it in `runAllChecks`; the build stages do it in `main`),
 * so every child inherits the resolved value through the normal environment.
 */

import { createHash, } from "node:crypto";
import { tmpdir, } from "node:os";
import { join, } from "node:path";

/**
 * Short stable identifier for a project root: worktree-path keyed, so the
 * same tree warms one directory across runs while two concurrent worktrees
 * never share one.
 * @param {string} root - absolute project/worktree root
 * @returns {string} 12 hex chars
 */
function stableId(root,) {
  return createHash("sha256",).update(root,).digest("hex",).slice(0, 12,);
}

/**
 * Resolve the cargo target directory for the given project root: explicit
 * env wins, otherwise `<tmpdir>/cargo-<hash(root)>`.
 * @param {string} [root] - project/worktree root; defaults to `process.cwd()`
 * @returns {string} absolute target-directory path
 */
export function cargoTargetDir(root = process.cwd(),) {
  const explicit = process.env.CARGO_TARGET_DIR;
  if (explicit !== undefined && explicit !== "") { return explicit; }
  return join(tmpdir(), `cargo-${stableId(root,)}`,);
}

/**
 * Export the resolved target dir into this process' environment when it is
 * not already set, so every child spawned afterwards (cargo gates, build
 * stages, `cargo metadata`) inherits the same worktree-warm directory. A
 * no-op when `CARGO_TARGET_DIR` is already exported — explicit wins.
 * @param {string} [root] - project/worktree root; defaults to `process.cwd()`
 */
export function applyCargoTargetDir(root = process.cwd(),) {
  if (!process.env.CARGO_TARGET_DIR) {
    process.env.CARGO_TARGET_DIR = cargoTargetDir(root,);
  }
}
