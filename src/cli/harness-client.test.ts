// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import {
  formatWorktreePreflightHuman,
  formatWorktreeStatusHuman,
  harnessWorktreePreflight,
  harnessWorktreeStatus,
  setHarnessFetch,
} from "./harness-client";

const originalFetch = globalThis.fetch;
let calls: { url: string; init: RequestInit | undefined }[] = [];

function stubFetch(handler: (url: string,) => Response,): void {
  calls = [];
  const stub = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1],): Promise<Response> => {
      const url = String(input,);
      calls.push({ url, init, },);
      return handler(url,);
    },
    { preconnect: fetch.preconnect, },
  );

  setHarnessFetch(stub as typeof fetch,);
}

afterEach(() => {
  setHarnessFetch(originalFetch,);
},);

describe("harness worktree client", () => {
  test("harnessWorktreeStatus unwraps data and passes worktree query/auth", async () => {
    stubFetch(() => Response.json({ data: { repoRoot: "/repo", base: "dev", }, },));
    const result = await harnessWorktreeStatus({
      apiBase: "http://client.test",
      token: "tok",
      worktree: "tree/feature 1",
    },);

    expect(result.ok,).toBe(true,);
    if (result.ok) { expect(result.data,).toEqual({ repoRoot: "/repo", base: "dev", },); }
    expect(calls[0]?.url,).toBe(
      "http://client.test/api/v1/agent/worktrees/status?worktree=tree%2Ffeature+1",
    );

    expect(new Headers(calls[0]?.init?.headers,).get("authorization",),).toBe("Bearer tok",);
  });

  test("harnessWorktreePreflight forwards worktree, branch, action and base filters", async () => {
    stubFetch(() => Response.json({ data: { ok: true, state: "ready", }, },));
    const result = await harnessWorktreePreflight({
      apiBase: "http://client.test",
      token: "tok",
      worktree: "wt-1",
      branch: "feature/x",
      action: "finalize",
      base: "dev",
    },);

    expect(result.ok,).toBe(true,);
    if (result.ok) { expect(result.data,).toMatchObject({ ok: true, state: "ready", },); }
    expect(calls[0]?.url,).toBe(
      "http://client.test/api/v1/agent/worktrees/preflight?worktree=wt-1&branch=feature%2Fx&action=finalize&base=dev",
    );
  });

  test("formatWorktreeStatusHuman renders header, rows and next action", () => {
    const text = formatWorktreeStatusHuman({
      repoRoot: "/repo",
      base: "dev",
      gpg: { state: "warm", },
      slots: { busy: false, },
      worktrees: [{
        state: "ready",
        name: "wt",
        branch: "feat",
        ahead: 1,
        behind: 0,
        dirty: { total: 0, },
        lastCheck: { passed: true, },
        ledger: { lastAt: "2026-12-31T10:00:00Z", },
        nextAction: "go",
      },],
    },);

    expect(text,).toContain("repo: /repo  base: dev  gpg: warm  slots: free",);
    expect(text,).toContain("ready  wt  branch=feat  +1/-0  clean  check=pass  ledger=2026-12-31T10:00:00Z",);
    expect(text,).toContain("next: go",);
    expect(formatWorktreeStatusHuman({ nope: true, },),).toBe('{"nope":true}',);
  });

  test("formatWorktreePreflightHuman renders target, next action, blockers and warnings", () => {
    const text = formatWorktreePreflightHuman({
      ok: false,
      state: "dirty",
      action: "finalize",
      target: { kind: "worktree", name: "wt", },
      nextAction: "commit first",
      blockers: [{ state: "dirty", message: "uncommitted changes", },],
      warnings: ["will rebase",],
    },);

    expect(text,).toContain("preflight: refused  state=dirty  action=finalize  target=wt",);
    expect(text,).toContain("next: commit first",);
    expect(text,).toContain("blocker: dirty: uncommitted changes",);
    expect(text,).toContain("warning: will rebase",);

    const spawn = formatWorktreePreflightHuman({
      ok: true,
      state: "ready",
      action: "spawn",
      target: { kind: "spawn", branch: "new-x", },
    },);

    expect(spawn,).toContain("target=spawn new-x",);
    expect(formatWorktreePreflightHuman("bad",),).toBe('"bad"',);
  });
});
