// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Guard rails for the diff-scoped static gates in `gates.mjs`
 * (`pickScopedFiles`). Every case below is a way the narrowing could go wrong
 * and hand back a narrower list than the diff really justifies: null means
 * "run the FULL gate", and null is always the safe answer. No gate is spawned
 * here — the picker is a pure function over the changed-path list.
 */

import { expect, test, } from "bun:test";
import { noopReason, noopSkip, } from "./context.mjs";
import {
  applyDiffScopedStaticGates,
  applyRustDiffSkip,
  browserSpecPaths,
  CARGO_DIFF_GATES,
  pickScopedFiles,
} from "./gates-scope.mjs";

const TS = /\.(ts|tsx|js|jsx|mjs|cjs|md)$/;
const MD = /\.md$/;
const all = () => true;
const none = () => false;
const PLAN_GATES = ["plan - validate", "plan - ticket index (sync)",];
const baseChecks = () => ({
  "lint - eslint": "bun run lint:eslint",
  "md - lint": "bun run md:lint",
  "plan - validate": "bun run plan:validate",
  "plan - ticket index (sync)": "giwt sync --check",
});

test("keeps only diff-touched files the gate can consume", () => {
  const picked = pickScopedFiles(
    ["src/a.ts", "docs/b.md", "src/public/logo.svg", "notes.txt",],
    TS,
    all,
  );
  expect(picked,).toEqual(["src/a.ts", "docs/b.md",],);
});

test("returns null when nothing matches — never an empty file list", () => {
  expect(pickScopedFiles(["src/public/logo.svg",], TS, all,),).toBeNull();
  expect(pickScopedFiles([], TS, all,),).toBeNull();
});

test("returns null when a config file changed: the rules themselves moved", () => {
  for (
    const breaker of [
      "eslint.config.mjs",
      "package.json",
      "tsconfig.json",
      ".markdownlint.json",
      ".markdownlint-cli2.jsonc",
    ]
  ) {
    expect(pickScopedFiles(["src/a.ts", breaker,], TS, all,), breaker,).toBeNull();
  }
});

test("drops files that no longer exist on disk (delete/rename)", () => {
  // A deleted .ts is in CHANGED_FILES and must not reach the command line —
  // eslint exits non-zero on a missing path, turning a green gate red.
  const picked = pickScopedFiles(
    ["src/gone.ts", "src/kept.ts",],
    TS,
    (f,) => f !== "src/gone.ts",
  );
  expect(picked,).toEqual(["src/kept.ts",],);
});

test("every file gone means the full gate, not zero files", () => {
  expect(pickScopedFiles(["src/gone.ts",], TS, none,),).toBeNull();
});

test("returns null on a path that could break out of the bash -c gate command", () => {
  expect(pickScopedFiles(["src/a.ts; rm -rf /",], TS, all,),).toBeNull();
  expect(pickScopedFiles(["src/a b.ts",], TS, all,),).toBeNull();
  expect(pickScopedFiles(["src/$(id).ts",], TS, all,),).toBeNull();
});

test("returns null past the command-line budget", () => {
  const many = Array.from({ length: 201, }, (_v, i,) => `src/f${i}.ts`,);
  expect(pickScopedFiles(many, TS, all,),).toBeNull();
  expect(pickScopedFiles(many.slice(1,), TS, all,),).toHaveLength(200,);
});

test("the md picker takes only markdown", () => {
  const picked = pickScopedFiles(["docs/a.md", "src/a.ts",], MD, all,);
  expect(picked,).toEqual(["docs/a.md",],);
});

test("browser spec paths carry the ./ prefix so bun runs them as files", () => {
  expect(browserSpecPaths(["tests/e2e/flows/browser/chat-send.browser.ts",],),).toEqual([
    "./tests/e2e/flows/browser/chat-send.browser.ts",
  ],);
  expect(browserSpecPaths([],),).toEqual([],);
});

test("scoped code-only diff noop-marks both plan gates", () => {
  const checks = baseChecks();
  const before = { ...checks, };
  applyDiffScopedStaticGates(checks, ["src/a.ts", "docs/b.md",], true,);
  // Only the two advisory plan gates move; the static commands stay real.
  const skipped = noopSkip("no .plan/ files in diff",);
  expect(checks,).toEqual({
    ...before,
    "plan - validate": skipped,
    "plan - ticket index (sync)": skipped,
  },);
});

test("scoped .plan diff keeps both plan gates real", () => {
  const checks = baseChecks();
  const before = { ...checks, };
  applyDiffScopedStaticGates(checks, [".plan/tickets/x.md", "src/a.ts",], true,);
  for (const name of PLAN_GATES) {
    expect(checks[name], name,).toBe(before[name],);
    expect(noopReason(checks[name],), name,).toBe("",);
  }
});

test("plain mode leaves plan and static gates byte-identical", () => {
  const checks = baseChecks();
  const before = { ...checks, };
  applyDiffScopedStaticGates(checks, [], false,);
  expect(checks,).toEqual(before,);
});

test("cargo gates skip only for a Rust-free diff-scoped run", () => {
  const realChecks = () => ({
    "lint - native (clippy)": "bun run lint:native",
    "lint - egui (clippy)": "bun run lint:egui",
    "test - egui": "bun run test:egui",
    "format - native (rustfmt)": "bun run format:native:check",
    "format - egui (rustfmt)": "bun run format:egui:check",
  });
  const skipped = noopSkip("no Rust/Cargo files in diff",);
  const tsDiff = ["src/a.ts", "docs/b.md",];

  const rustFree = realChecks();
  applyRustDiffSkip(rustFree, tsDiff, true,);
  for (const name of CARGO_DIFF_GATES) {
    expect(rustFree[name], name,).toBe(skipped,);
  }
  expect(noopReason(rustFree["lint - native (clippy)"],),).toBe("no Rust/Cargo files in diff",);
  // Both rustfmt gates keep running — they are the cheap Rust signal.
  expect(rustFree["format - native (rustfmt)"],).toBe("bun run format:native:check",);
  expect(rustFree["format - egui (rustfmt)"],).toBe("bun run format:egui:check",);

  for (
    const path of [
      "native/loop-lore-native/src/lib.rs",
      "native/loop-lore-egui/Cargo.toml",
      "Cargo.lock",
      ".cargo/config.toml",
      "rust-toolchain.toml",
      "scripts/build-native.ts",
    ]
  ) {
    const withRust = realChecks();
    applyRustDiffSkip(withRust, [...tsDiff, path,], true,);
    expect(withRust, path,).toEqual(realChecks(),);
  }

  const plain = realChecks();
  applyRustDiffSkip(plain, [], false,);
  expect(plain,).toEqual(realChecks(),);
});
