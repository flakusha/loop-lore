// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Upload-root anchoring — the raw readers of `config.assets.uploadDir` (quota
 * reachability, reconcile walk) must probe the same root the asset service
 * writes to, which `resolveUploadDir` anchors on the runtime instance dir.
 */

import { afterEach, describe, expect, test, } from "bun:test";
import { mkdtempSync, rmSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { resolveUploadDir, } from "../assets/service/file-system";
import { DATA_DIR, } from "../config/constants";
import { ASSETS_DEFAULTS, } from "../config/sections/assets";
import {
  resetEffectiveServerBindForTests,
  resolveInstanceDir,
  setEffectiveServerBind,
} from "../config/state-dir";
import { resolveUploadRoot, } from "./upload-root";

const ENV_STATE = "LOOP_LORE_STATE_DIR";
let savedState: string | undefined;
let stateRoot = "";

/** Point the state root at an isolated temp dir for the duration of a test. */
function useTempStateRoot(): void {
  savedState = process.env[ENV_STATE];
  stateRoot = mkdtempSync(join(tmpdir(), "loop-lore-upload-root-",),);
  process.env[ENV_STATE] = stateRoot;
}

describe("resolveUploadRoot", () => {
  afterEach(() => {
    resetEffectiveServerBindForTests();
    if (savedState === undefined) { delete process.env[ENV_STATE]; }
    else { process.env[ENV_STATE] = savedState; }

    if (stateRoot !== "") {
      rmSync(stateRoot, { recursive: true, force: true, },);
      stateRoot = "";
    }
  },);

  test("shipped default resolves onto the runtime instance dir, matching the writer", () => {
    useTempStateRoot();
    setEffectiveServerBind({ port: 4321, },);
    const instanceDir = resolveInstanceDir(process.env,);
    expect(instanceDir,).toBe(join(stateRoot, "port-4321",),);

    const expected = join(instanceDir, "uploads",);
    expect(resolveUploadRoot(ASSETS_DEFAULTS.uploadDir,),).toBe(expected,);

    // The default also carries the portable placeholder the published schema
    // emits — same anchor.
    expect(resolveUploadRoot(`${DATA_DIR}/uploads`,),).toBe(expected,);

    // The writer-side resolver (used by storeFile/read/delete) agrees.
    expect(resolveUploadDir(ASSETS_DEFAULTS.uploadDir,),).toBe(expected,);
  });

  test("an explicitly configured absolute path wins untouched", () => {
    useTempStateRoot();
    setEffectiveServerBind({ port: 4321, },);
    const explicit = join(stateRoot, "elsewhere", "assets",);
    expect(resolveUploadRoot(explicit,),).toBe(explicit,);
  });

  test("a relative upload dir resolves against the instance dir, not the cwd", () => {
    useTempStateRoot();
    setEffectiveServerBind({ port: 4321, },);
    expect(resolveUploadRoot("uploads",),).toBe(join(stateRoot, "port-4321", "uploads",),);
  });

  test("two different instance dirs resolve to two different upload roots", () => {
    useTempStateRoot();
    setEffectiveServerBind({ port: 4321, },);
    const alpha = resolveUploadRoot(ASSETS_DEFAULTS.uploadDir,);
    setEffectiveServerBind({ port: 4322, },);
    const beta = resolveUploadRoot(ASSETS_DEFAULTS.uploadDir,);

    expect(alpha,).not.toBe(beta,);
    expect(alpha,).toBe(join(stateRoot, "port-4321", "uploads",),);
    expect(beta,).toBe(join(stateRoot, "port-4322", "uploads",),);
  });
});
