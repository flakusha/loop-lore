// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Opt-in bwrap seam tests: pure argv construction plus fail-closed refusals.
 * No child is ever spawned — a missing binary is rejected before spawn, so
 * these tests are deterministic and parallel-safe.
 */
import { describe, expect, it, } from "bun:test";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import {
  assertBubblewrapAvailable,
  BubblewrapRootRequiredError,
  BubblewrapUnavailableError,
  buildBwrapArgv,
} from "./bwrap";
import { JsonRpcProcess, } from "./jsonrpc-process";

/** A path that cannot exist; no binary is executed in either test. */
const MISSING_BWRAP = join(tmpdir(), "loop-lore-no-such-bwrap-1205",);

describe("opt-in bubblewrap wrapper", () => {
  it("builds the confined argv without spawning", () => {
    expect(buildBwrapArgv({
      bwrapPath: "/usr/bin/bwrap",
      root: "/tmp/root",
      command: ["omp", "acp",],
    },),).toEqual([
      "/usr/bin/bwrap",
      "--ro-bind",
      "/",
      "/",
      "--bind",
      "/tmp/root",
      "/tmp/root",
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      "--chdir",
      "/tmp/root",
      "--die-with-parent",
      "--",
      "omp",
      "acp",
    ],);
  });

  it("refuses a configured binary that is not executable", () => {
    expect(() => assertBubblewrapAvailable(MISSING_BWRAP,)).toThrow(BubblewrapUnavailableError,);
  });

  it("refuses the spawn before starting a child when the binary is missing", async () => {
    const rpc = new JsonRpcProcess({
      command: ["fake-harness", "acp",],
      bwrapPath: MISSING_BWRAP,
      cwd: tmpdir(),
    },);

    await expect(rpc.request("initialize", {},),).rejects.toBeInstanceOf(BubblewrapUnavailableError,);
    rpc.close();
  });

  it("refuses a configured wrapper without a sandbox root", async () => {
    const rpc = new JsonRpcProcess({
      command: ["fake-harness", "acp",],
      bwrapPath: "/usr/bin/bwrap",
    },);

    await expect(rpc.request("initialize", {},),).rejects.toBeInstanceOf(BubblewrapRootRequiredError,);
    rpc.close();
  });
});
