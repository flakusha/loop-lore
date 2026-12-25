// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { isAbsolute, relative, resolve, } from "node:path";
import { appTmpRoot, } from "../../test-utils/tmp-root";
import { harnessAuthScopeEnv, resolveHarnessAuthScope, } from "./harness-auth-scope";

const scratch = appTmpRoot("harness",);
const rootA = resolve(scratch, "harness-auth-scope-thread-a",);
const rootB = resolve(scratch, "harness-auth-scope-thread-b",);

/** Resolve or fail the test: every fixture scope must be accepted. */
function scoped(root: string, profile: string,) {
  const result = resolveHarnessAuthScope(root, profile,);
  if (!result.ok) { throw new Error(`expected an auth scope: ${result.message}`,); }
  return result;
}

describe("harness auth scope", () => {
  it("is stable for the same thread and profile", () => {
    const first = scoped(rootA, "omp",);
    expect(resolveHarnessAuthScope(rootA, "omp",),).toEqual(first,);
    expect(first.home,).toBe(resolve(rootA, "auth", "omp",),);
  });

  it("keeps the default account per thread with no shared auth home", () => {
    const a = scoped(rootA, "default",);
    const b = scoped(rootB, "default",);

    expect(a.home,).toBe(resolve(rootA, "auth", "default",),);
    expect(b.home,).toBe(resolve(rootB, "auth", "default",),);
    expect(a.home,).not.toBe(b.home,);
  });

  it("distinguishes threads and profiles, all inside their roots", () => {
    const a = scoped(rootA, "omp",);
    const b = scoped(rootB, "omp",);
    expect(a.home,).not.toBe(b.home,);
    expect(scoped(rootA, "other",).home,).not.toBe(a.home,);

    for (const [scope, root,] of [[a, rootA,], [b, rootB,],] as const) {
      for (const path of [scope.home, scope.configDir, scope.dataDir,]) {
        const rel = relative(root, path,);
        expect(rel.startsWith("..",) || isAbsolute(rel,),).toBe(false,);
      }
    }
  });

  it("rejects traversal, separators, absolute paths and relative roots", () => {
    for (const profile of ["../escape", "a/b", "/tmp/escape", "..", ".", "", "C:\\x",]) {
      const result = resolveHarnessAuthScope(rootA, profile,);
      expect(result.ok,).toBe(false,);
      if (!result.ok) { expect(result.code,).toBe("invalid_profile",); }
    }

    const rootResult = resolveHarnessAuthScope("relative/root", "omp",);
    expect(rootResult.ok,).toBe(false,);
    if (!rootResult.ok) { expect(rootResult.code,).toBe("invalid_root",); }
  });

  it("publishes only the scope's paths as child env", () => {
    const scope = scoped(rootA, "omp",);
    expect(harnessAuthScopeEnv(scope,),).toEqual({
      HOME: scope.home,
      XDG_CONFIG_HOME: scope.configDir,
      XDG_DATA_HOME: scope.dataDir,
    },);
  });
});
