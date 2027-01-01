// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import type { ExternalToolOptions, } from "./external-tools";
import { type ExternalToolScope, externalToolScope, scopedSpawnOptions, } from "./tool-scope";

describe("tool scope contract", () => {
  test("reads a well-formed scope and ignores malformed contexts", () => {
    const scope: ExternalToolScope = { cwd: "/agent", root: "/agent", env: { A: "1", }, };

    expect(externalToolScope({ scope, },),).toEqual(scope,);
    expect(externalToolScope(undefined,),).toBeUndefined();
    expect(externalToolScope(null,),).toBeUndefined();
    expect(externalToolScope({},),).toBeUndefined();
    // Untrusted shapes are rejected at runtime even when the type forbids them.
    expect(
      externalToolScope(
        { scope: { cwd: 1, root: "/a", env: {}, }, } as unknown as Parameters<typeof externalToolScope>[0],
      ),
    ).toBeUndefined();
  });

  test("leaves unscoped options untouched", () => {
    const options: ExternalToolOptions = { cwd: "/server", timeoutMs: 10, };

    expect(scopedSpawnOptions(options,),).toBe(options,);
    expect(scopedSpawnOptions(options, {},),).toBe(options,);
  });

  test("maps a scoped context to per-call spawn options", () => {
    const options: ExternalToolOptions = { timeoutMs: 10, };
    const env = { SCOPED: "1", };

    const scoped = scopedSpawnOptions(options, {
      scope: { cwd: "/agent", root: "/root", env, },
    },);

    expect(scoped,).toEqual({
      timeoutMs: 10,
      cwd: "/agent",
      env,
      allowedRoot: "/root",
    },);
  });

  test("represents an explicitly shared worktree root", () => {
    const scoped = scopedSpawnOptions({}, {
      scope: { cwd: "/shared", root: "/private", env: {}, sharedRoot: "/shared", },
    },);

    expect(scoped.sharedRoot,).toBe("/shared",);
    expect(scoped.allowedRoot,).toBe("/private",);
    expect(scoped.cwd,).toBe("/shared",);
  });
});
