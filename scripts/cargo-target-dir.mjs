// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-driver `CARGO_TARGET_DIR` resolution.
 *
 * Every cargo invocation in this repo — the Rust gates (`cargo clippy` /
 * `cargo fmt` / `cargo test` via the package scripts), the build stages
 * (`scripts/build-native.ts`, `scripts/build-egui-wasm.ts`) and the wasm
 * check — otherwise lands in ONE shared target directory (the host's ambient
 * `CARGO_TARGET_DIR`, typically `<tmpdir>/cargo`). Cargo serializes builds on
 * a lock inside that directory, so two concurrent check/finalize drivers
 * block each other for the whole compile. A per-driver target dir removes
 * that contention; the crates.io registry cache under `CARGO_HOME` stays
 * shared, so downloads are still paid once.
 *
 * Resolution order:
 * 1. An explicitly set `CARGO_TARGET_DIR` WINS untouched — operators pin a
 *    shared warm dir deliberately.
 * 2. Otherwise a per-driver default: `<tmpdir>/cargo-<id>`. The check runner
 *    passes its `RUN_ID` (`<pid>-<base36 time>`, unique per invocation and
 *    stable within one driver process); every other caller falls back to
 *    `process.pid`, which is distinct across concurrent processes and stable
 *    within one.
 *
 * Call `applyCargoTargetDir()` once per driver process BEFORE spawning cargo
 * (the runner does it in `runAllChecks`; the build stages do it in `main`),
 * so every child inherits the resolved value through the normal environment.
 */

import { tmpdir, } from "node:os";
import { join, } from "node:path";

/**
 * Resolve the cargo target directory for this driver: explicit env wins,
 * otherwise `<tmpdir>/cargo-<id>`.
 * @param {string} [id] - per-driver identity; defaults to `process.pid`
 * @returns {string} absolute target-directory path
 */
export function cargoTargetDir(id = String(process.pid,),) {
  const explicit = process.env.CARGO_TARGET_DIR;
  if (explicit !== undefined && explicit !== "") { return explicit; }
  return join(tmpdir(), `cargo-${id}`,);
}

/**
 * Export the resolved target dir into this process' environment when it is
 * not already set, so every child spawned afterwards (cargo gates, build
 * stages, `cargo metadata`) inherits the same per-driver directory. A no-op
 * when `CARGO_TARGET_DIR` is already exported — explicit wins.
 * @param {string} [id] - per-driver identity; defaults to `process.pid`
 */
export function applyCargoTargetDir(id = String(process.pid,),) {
  if (!process.env.CARGO_TARGET_DIR) {
    process.env.CARGO_TARGET_DIR = cargoTargetDir(id,);
  }
}
