// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Contract test for scripts/cargo-target-dir.mjs: the per-worktree
 * `CARGO_TARGET_DIR` default that keeps concurrent check/finalize drivers in
 * different worktrees off each other's cargo target-dir lock while staying
 * warm across runs of the same tree. Pins the properties the drivers rely
 * on: an explicit env var wins untouched, one worktree root resolves to the
 * same directory every time, and different roots resolve to different
 * directories.
 *
 * RESOURCE CONTRACT: no disk writes and no spawns — the module only derives
 * paths and mutates `process.env`. Every case saves and restores
 * `CARGO_TARGET_DIR`, so the suite is safe under any ambient host value.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { createHash, } from "node:crypto";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { applyCargoTargetDir, cargoTargetDir, } from "./cargo-target-dir.mjs";

const ENV_KEY = "CARGO_TARGET_DIR";
let savedEnv: string | undefined;

function withoutExplicitEnv(): void {
  savedEnv = process.env[ENV_KEY];
  delete process.env[ENV_KEY];
}

/** The dir the module must derive for a root: <tmpdir>/cargo-<hash(root)[0..12]>. */
function expectedDir(root: string,): string {
  const hash = createHash("sha256",).update(root,).digest("hex",).slice(0, 12,);
  return join(tmpdir(), `cargo-${hash}`,);
}

afterEach(() => {
  if (savedEnv === undefined) { delete process.env[ENV_KEY]; }
  else { process.env[ENV_KEY] = savedEnv; }
  savedEnv = undefined;
},);

describe("cargoTargetDir", () => {
  test("an explicit CARGO_TARGET_DIR wins untouched", () => {
    process.env[ENV_KEY] = "/opt/shared-warm-target";
    expect(cargoTargetDir("/worktrees/a",),).toBe("/opt/shared-warm-target",);
    expect(cargoTargetDir("/worktrees/b",),).toBe("/opt/shared-warm-target",);
  });

  test("the same root resolves to the same directory across calls", () => {
    withoutExplicitEnv();
    expect(cargoTargetDir("/worktrees/a",),).toBe(expectedDir("/worktrees/a",),);
    expect(cargoTargetDir("/worktrees/a",),).toBe(cargoTargetDir("/worktrees/a",),);
  });

  test("different worktree roots resolve to different directories", () => {
    withoutExplicitEnv();
    const a = cargoTargetDir("/worktrees/a",);
    const b = cargoTargetDir("/worktrees/b",);
    expect(a,).not.toBe(b,);
    expect(a,).toBe(expectedDir("/worktrees/a",),);
    expect(b,).toBe(expectedDir("/worktrees/b",),);
  });

  test("defaults to the current working directory as the root", () => {
    withoutExplicitEnv();
    expect(cargoTargetDir(),).toBe(expectedDir(process.cwd(),),);
  });
});

describe("applyCargoTargetDir", () => {
  test("exports the worktree dir when the env is unset", () => {
    withoutExplicitEnv();
    applyCargoTargetDir("/worktrees/a",);
    expect(process.env[ENV_KEY],).toBe(expectedDir("/worktrees/a",),);
    // Idempotent within the driver: a second apply keeps the same value.
    applyCargoTargetDir("/worktrees/b",);
    expect(process.env[ENV_KEY],).toBe(expectedDir("/worktrees/a",),);
  });

  test("never overwrites an explicit env var", () => {
    process.env[ENV_KEY] = "/opt/shared-warm-target";
    applyCargoTargetDir("/worktrees/a",);
    expect(process.env[ENV_KEY],).toBe("/opt/shared-warm-target",);
  });
});
