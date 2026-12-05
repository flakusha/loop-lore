// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Diff-scoped static gates. `--diff-base` already narrows the coverage gate
 * (test SET and per-file FLOOR) and the browser baseline (spec SET) in
 * `gates.mjs`; this module narrows the two remaining whole-tree scans worth
 * narrowing. Own module because `gates.mjs` is already near the 250L
 * `size - strict` limit and this is a separate concern with its own test.
 *
 * ponytail: ceiling — narrowing is a PATH rule, not an import graph. A change
 * to a shared type can newly violate a typed lint rule in a file the diff never
 * touched, and that file is not re-linted. The bias is deliberate (a slower
 * gate is merely slow; a wrong narrowing is a false green) and the escape
 * hatch is `--gates "lint - eslint"` without `--diff-base`, which is the full
 * run.
 */

// oxlint-disable-next-line import/no-nodejs-modules
import { existsSync, } from "node:fs";
// oxlint-disable-next-line import/no-nodejs-modules
import path from "node:path";
import { PROJECT_ROOT, } from "./config.mjs";
import { CHANGED_FILES, DIFF_BASE, noopSkip, } from "./context.mjs";

const FULL_ESLINT = "bun run lint:eslint";
const FULL_MD_LINT = "bun run md:lint";
// Files that decide what the OTHER files mean. A diff touching any of them
// changes the rules themselves, so every scoped gate falls back to the full
// run: narrowing on a config change is how you get a green gate that checked
// nothing.
const SCOPE_BREAKERS = new Set([
  ".markdownlint-cli2.jsonc",
  ".markdownlint.json",
  "dprint.json",
  "eslint.config.mjs",
  "oxlint.config.ts",
  "package.json",
  "tsconfig.backend.json",
  "tsconfig.frontend.json",
  "tsconfig.json",
  "tsconfig.scripts.json",
],);
// Shell-safe by construction: the gate command is executed through `bash -c`
// (gate-timeout.mjs), so a path carrying a space or a quote would split or
// break out of its argument. Anything outside this alphabet forces the full
// run instead — a slower gate, never a wrong one.
const SAFE_PATH = /^[A-Za-z0-9._/@-]+$/;
// Past this many files the full run is cheaper than the command line, and a
// diff that wide is a merge, not a change.
const SCOPED_PATH_MAX = 200;

/**
 * Pick the diff-touched files a file-list-scoped gate should run on.
 *
 * Exported for the unit test, which feeds it fixtures so the guard rails
 * (breaker file, deleted path, unsafe path, empty set, oversized set) are
 * pinned without spawning a gate.
 *
 * @param files - Changed repo-relative paths (CHANGED_FILES).
 * @param extPattern - Which of them this gate can actually consume.
 * @param exists - Existence probe, injected so the test needs no filesystem.
 * @returns The paths to pass, or null meaning "run the FULL gate". Null is
 *   never "run nothing": an empty file list exits 0 having linted zero files,
 *   which is exactly the NOOP_OK false green the runner already guards against
 *   elsewhere.
 */
export function pickScopedFiles(files, extPattern, exists,) {
  if (files.some((f,) => SCOPE_BREAKERS.has(f,))) { return null; }
  const picked = files.filter(
    (f,) => extPattern.test(f,) && exists(f,) && SAFE_PATH.test(f,),
  );
  if (picked.length === 0 || picked.length > SCOPED_PATH_MAX) { return null; }
  return picked;
}

/**
 * Turn repo-relative spec paths into the argument form `bun test` treats as
 * PATHS.
 *
 * `bun test <arg>` treats an argument WITHOUT a leading `./` as a name FILTER:
 * it searches the tree for test files whose path matches and exits non-zero
 * with "The following filters did not match any test files" when none do. The
 * e2e specs are named `*.browser.ts`, which the filter form never matches, so
 * the scoped browser gate failed on EVERY spec-only diff. The full suite does
 * not have the bug: `run-browser-tests.ts` already builds the `./`-prefixed
 * form. This keeps the scoped gate identical to it.
 *
 * @param specs - Repo-relative spec paths (CHANGED_FILES entries).
 * @returns The same paths, prefixed so bun runs them as files.
 */
export function browserSpecPaths(specs,) {
  return specs.map((f,) => `./${f}`);
}

const onDisk = (f,) => existsSync(path.resolve(PROJECT_ROOT, f,),);

/**
 * Narrow the whole-tree static gates to the diff, in place. No-op without
 * `--diff-base`: plain runs keep the static registry commands verbatim.
 *
 * Measured on this host at the same commit (`bun .tmp/finalize-profile.ts
 * --measure`, see docs/meta/tooling/finalize-speedup.md):
 * `bun run lint:eslint` 18.4s / 19395 MB peak RSS against 5.8s / 2137 MB on a
 * 5-file diff — the memory, not the time, is the OOM lever, since `HEAVY_NAMES`
 * serializes gates by footprint and 19 GB is why eslint sits in it.
 *
 * @param checks - The assembled gate table; mutated in place.
 * @param files - Changed paths; defaults to the diff scope (injected in tests).
 * @param scoped - Whether `--diff-base` is set (injected in tests).
 * @throws When a plain-mode command was changed without a diff to justify it.
 */
export function applyDiffScopedStaticGates(
  checks,
  files = CHANGED_FILES,
  scoped = Boolean(DIFF_BASE,),
) {
  if (scoped) {
    const scopedLint = pickScopedFiles(files, /\.(ts|tsx|js|jsx|mjs|cjs|md)$/, onDisk,);
    // `--concurrency=4 --cache --cache-location .tmp/eslint.cache` mirror
    // package.json's `lint:eslint`; the file list is appended to the same
    // invocation, so the entry results are identical either way. The cache
    // matters on top of narrowing: without it every diff-scoped run re-parses
    // the corpus cold, so the 19 GB peak the narrowing exists to avoid comes
    // straight back on the scoped path.
    if (scopedLint) {
      checks["lint - eslint"] = `bunx eslint --concurrency=4 --cache --cache-location .tmp/eslint.cache ${
        scopedLint.join(" ",)
      }`;
    }
    const scopedMd = pickScopedFiles(files, /\.md$/, onDisk,);
    if (scopedMd) {
      // Called directly rather than through `bun run md:lint`, whose script
      // hard-codes the two tree globs — appending files to it lints the globs
      // AND the files, i.e. no narrowing at all. markdownlint-cli2
      // auto-discovers `.markdownlint.json` (the rules) AND
      // `.markdownlint-cli2.jsonc` (the ignore set + gitignore switch), so
      // both are scope breakers.
      checks["md - lint"] = `bunx markdownlint-cli2 ${scopedMd.join(" ",)}`;
    }

    // Plan gates are advisory (~20 s in the finalize critical path) and have
    // nothing to check on a code-only diff. A diff touching .plan/ keeps them:
    // that is the only place their signal is meaningful.
    if (!files.some((f,) => f.startsWith(".plan/",))) {
      const reason = "no .plan/ files in diff";
      checks["plan - validate"] = noopSkip(reason,);
      checks["plan - ticket index (sync)"] = noopSkip(reason,);
    }
  }

  // The plain-mode registry must be untouched. Run BEFORE the --gates filter
  // deletes gates the caller did not ask for, and throw rather than let a
  // silently half-scoped gate report as green.
  if (!scoped && (checks["lint - eslint"] !== FULL_ESLINT || checks["md - lint"] !== FULL_MD_LINT)) {
    throw new Error(
      "plain-mode lint/md:lint commands changed — the diff-scoped override must only run when DIFF_BASE is set",
    );
  }
}

// Cargo gates only re-evaluate crates the diff touched. On a Rust-free diff
// they burn a 900 s build-directory lock to report what the base already
// proved. rustfmt gates are deliberately absent: they parse only the crate's
// own files (~0.03 s) and stay as the cheap Rust signal in every run.
export const CARGO_DIFF_GATES = ["lint - native (clippy)", "lint - egui (clippy)", "test - egui",];
const RUST_DIFF_PATH =
  /\.rs$|(^|\/)(Cargo\.(toml|lock)|rust-toolchain[^/]*)$|(^|\/)\.cargo\/|(^|\/)scripts\/(build-native|build-egui-wasm)\.ts$/;

/**
 * No-op the three cargo gates when a diff-scoped run has no Rust/Cargo paths.
 * Plain runs never skip: a full check must still enforce every gate.
 *
 * Called BEFORE the --gates/--skip-gates filter, so an explicit user selection
 * still decides WHICH gates exist — this only changes whether an existing
 * cargo gate can be evaluated, and the no-op marker carries the reason into
 * the report instead of hiding it.
 *
 * @param checks - The assembled gate table; mutated in place.
 * @param files - Changed paths; defaults to the diff scope (injected in tests).
 * @param scoped - Whether `--diff-base` is set (injected in tests).
 */
export function applyRustDiffSkip(
  checks,
  files = CHANGED_FILES,
  scoped = Boolean(DIFF_BASE,),
) {
  if (!scoped || files.some((f,) => RUST_DIFF_PATH.test(f,))) { return; }
  const reason = noopSkip("no Rust/Cargo files in diff",);
  for (const name of CARGO_DIFF_GATES) {
    if (name in checks) { checks[name] = reason; }
  }
}
