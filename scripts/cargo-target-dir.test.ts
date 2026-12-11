// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Contract test for scripts/cargo-target-dir.mjs: the per-driver
 * `CARGO_TARGET_DIR` default that keeps concurrent check/finalize drivers off
 * each other's cargo target-dir lock. Pins the three properties the drivers
 * rely on: an explicit env var wins untouched, distinct driver identities
 * resolve to distinct directories, and one identity resolves to the same
 * directory for every caller within the process.
 *
 * RESOURCE CONTRACT: no disk writes and no spawns — the module only derives
 * paths and mutates `process.env`. Every case saves and restores
 * `CARGO_TARGET_DIR`, so the suite is safe under any ambient host value.
 */
import { afterEach, describe, expect, test, } from "bun:test";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { applyCargoTargetDir, cargoTargetDir, } from "./cargo-target-dir.mjs";

const ENV_KEY = "CARGO_TARGET_DIR";
let savedEnv: string | undefined;

function withoutExplicitEnv(): void {
  savedEnv = process.env[ENV_KEY];
  delete process.env[ENV_KEY];
}

afterEach(() => {
  if (savedEnv === undefined) { delete process.env[ENV_KEY]; }
  else { process.env[ENV_KEY] = savedEnv; }
  savedEnv = undefined;
},);

describe("cargoTargetDir", () => {
  test("an explicit CARGO_TARGET_DIR wins untouched", () => {
    process.env[ENV_KEY] = "/opt/shared-warm-target";
    expect(cargoTargetDir("run-a",),).toBe("/opt/shared-warm-target",);
    expect(cargoTargetDir("run-b",),).toBe("/opt/shared-warm-target",);
  });

  test("two different driver identities resolve to different directories", () => {
    withoutExplicitEnv();
    const a = cargoTargetDir("42-lx9a2f",);
    const b = cargoTargetDir("77-kq3z1c",);
    expect(a,).not.toBe(b,);
    expect(a,).toBe(join(tmpdir(), "cargo-42-lx9a2f",),);
    expect(b,).toBe(join(tmpdir(), "cargo-77-kq3z1c",),);
  });

  test("the same identity resolves to the same directory", () => {
    withoutExplicitEnv();
    expect(cargoTargetDir("42-lx9a2f",),).toBe(cargoTargetDir("42-lx9a2f",),);
  });

  test("without an identity the pid names the directory", () => {
    withoutExplicitEnv();
    expect(cargoTargetDir(),).toBe(join(tmpdir(), `cargo-${process.pid}`,),);
  });
});

describe("applyCargoTargetDir", () => {
  test("exports the per-driver dir when the env is unset", () => {
    withoutExplicitEnv();
    applyCargoTargetDir("42-lx9a2f",);
    expect(process.env[ENV_KEY],).toBe(join(tmpdir(), "cargo-42-lx9a2f",),);
    // Idempotent within the driver: a second apply keeps the same value.
    applyCargoTargetDir("99-other",);
    expect(process.env[ENV_KEY],).toBe(join(tmpdir(), "cargo-42-lx9a2f",),);
  });

  test("never overwrites an explicit env var", () => {
    process.env[ENV_KEY] = "/opt/shared-warm-target";
    applyCargoTargetDir("42-lx9a2f",);
    expect(process.env[ENV_KEY],).toBe("/opt/shared-warm-target",);
  });
});
