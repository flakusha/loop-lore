// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Worktree spawn + sandbox + slot queue + idle sweep. Route cases use
 * injected spawn/wait seams (no real git, no real timers), and one
 * deterministic case exercises the real TTY-free `git worktree add` path
 * against a throwaway repository.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { chmod, mkdtemp, readFile, rm, stat, writeFile, } from "node:fs/promises";
import { tmpdir, } from "node:os";
import { join, resolve, } from "node:path";
import { AgentTokenScope, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createRateLimiter, } from "../../middleware/rate-limit";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { appTmpRoot, } from "../../test-utils/tmp-root";
import { cleanupIdleWorktrees, } from "../cleanup";
import { mintAgentToken, } from "./auth";
import { createWorktreeSlotQueue, type WorktreeSlotOutcome, } from "./queue";
import type { SpawnArgs, SpawnResult, WaitWorktreeSlot, } from "./types";
import {
  AgentWorktreeError,
  gitWorktreeAdd,
  gitWorktreeRemove,
  worktreeRoutes,
} from "./worktree";

const PREFIX = "/api/v1";
let fixture: TestDb;
let db: Kysely<DB>;

beforeEach(async () => {
  createLogger({ level: "error", },);
  fixture = await createTestDb();
  db = fixture.db;
},);

afterEach(async () => {
  await destroyTestDb(fixture,);
},);

async function tokenWithWorktreeScope(): Promise<{ id: string; raw: string }> {
  const id = crypto.randomUUID();
  const { raw, hash, expiresAt, } = mintAgentToken();
  await db.insertInto("agent_tokens",).values({
    id,
    token_hash: hash,
    scope: AgentTokenScope.Worktree,
    // NULL expiry is a pre-policy credential and fails closed into 401.
    expires_at: expiresAt,
  },).execute();

  return { id, raw, };
}

function makeApp(opts: {
  spawn?: (args: SpawnArgs,) => Promise<SpawnResult>;
  waitSlot?: WaitWorktreeSlot;
  repoRoot?: string;
} = {},) {
  const queue = createWorktreeSlotQueue();
  return new Elysia({ name: `test-agent-worktree-${crypto.randomUUID()}`, },).use(worktreeRoutes({
    database: db,
    repoRoot: opts.repoRoot ?? "/tmp/loop-lore/agent-worktree",
    perTokenLimiter: createRateLimiter({ windowMs: 60_000, maxRequests: 100, },),
    globalLimiter: createRateLimiter({ windowMs: 60_000, maxRequests: 100, },),
    spawnWorktree: opts.spawn ?? (async () => {
      // Route cases assert the DB row; the real git path has its own case.
      return {};
    }),
    measureDirectoryBytes: async () => 1_024,
    // Deterministic route tests: one capacity probe, never a real timer.
    waitWorktreeSlot: opts.waitSlot ?? ((o,) => queue.waitForWorktreeSlot({ ...o, waitMs: 0, },)),
  }, PREFIX,),);
}

const deniedSlot = (position: number,): Promise<WorktreeSlotOutcome> =>
  Promise.resolve({
    acquired: false,
    position,
    reason: "global worktree limit reached",
    retryAfterSec: 7,
  },);

async function post(token: string, app = makeApp(), branch = "agent/task",): Promise<Response> {
  return app.handle(
    new Request(`http://localhost${PREFIX}/agent/worktrees`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}`, "content-type": "application/json", },
      body: JSON.stringify({ branch, },),
    },),
  );
}

async function registerWorktree(tokenId: string,): Promise<string> {
  const id = crypto.randomUUID();
  await db.insertInto("rsi_agent_worktrees",).values({
    id,
    token_id: tokenId,
    branch: `agent/${id.slice(0, 8,)}`,
    path: `/tmp/agent-${id}`,
  },).execute();

  return id;
}

describe("POST /agent/worktrees", () => {
  test("missing or off-scope token is refused", async () => {
    const app = makeApp();
    const missing = await app.handle(
      new Request(`http://localhost${PREFIX}/agent/worktrees`, {
        method: "POST",
        headers: { "content-type": "application/json", },
        body: JSON.stringify({ branch: "agent/task", },),
      },),
    );

    expect(missing.status,).toBe(401,);

    const id = crypto.randomUUID();
    const { raw, hash, expiresAt, } = mintAgentToken();
    await db.insertInto("agent_tokens",).values({
      id,
      token_hash: hash,
      scope: AgentTokenScope.Commit,
      expires_at: expiresAt,
    },).execute();

    const offScope = await post(raw, app,);
    expect(offScope.status,).toBe(403,);
  });

  test("returns worktreeId/path/branch and registers the row", async () => {
    const token = await tokenWithWorktreeScope();
    const res = await post(token.raw,);
    expect(res.status,).toBe(201,);
    const { data, } = await res.json() as { data: { worktreeId: string; path: string; branch: string } };
    expect(data.worktreeId,).toMatch(/^[0-9a-f-]{36}$/,);
    expect(data.path,).toContain(`tree/agent-${data.worktreeId}`,);
    expect(data.branch,).toBe("agent/task",);
    const row = await db.selectFrom("rsi_agent_worktrees",).selectAll().where("id", "=", data.worktreeId,)
      .executeTakeFirst();

    expect(row?.token_id,).toBe(token.id,);
  });

  test("rejects option-like refs before spawning", async () => {
    const token = await tokenWithWorktreeScope();
    expect((await post(token.raw, makeApp(), "--upload-pack=x",)).status,).toBe(400,);
  });

  test("the 6th concurrent worktree for one token queues and answers 429", async () => {
    const token = await tokenWithWorktreeScope();
    for (let i = 0; i < 5; i++) { await registerWorktree(token.id,); }
    const res = await post(token.raw,);
    expect(res.status,).toBe(429,);
    const body = await res.json() as { error: string; position: number };
    expect(body.error,).toBe("capacity_exceeded",);
    expect(body.position,).toBe(1,);
    expect(res.headers.get("Retry-After",),).not.toBeNull();
  });

  test("the 11th worktree globally is 429 even for a fresh token", async () => {
    const owner = await tokenWithWorktreeScope();
    for (let i = 0; i < 10; i++) { await registerWorktree(owner.id,); }
    const fresh = await tokenWithWorktreeScope();
    expect((await post(fresh.raw,)).status,).toBe(429,);
  });

  test("a denied slot wait answers 429 with position + Retry-After and never spawns", async () => {
    const token = await tokenWithWorktreeScope();
    let spawnCalls = 0;
    const app = makeApp({
      spawn: async () => {
        spawnCalls += 1;
        return {};
      },
      waitSlot: () => deniedSlot(3,),
    },);

    const res = await post(token.raw, app,);
    expect(res.status,).toBe(429,);
    const body = await res.json() as {
      error: string;
      message: string;
      position: number;
      retryAfterSec: number;
    };

    expect(body.error,).toBe("capacity_exceeded",);
    expect(body.message,).toBe("global worktree limit reached",);
    expect(body.position,).toBe(3,);
    expect(body.retryAfterSec,).toBe(7,);
    expect(res.headers.get("Retry-After",),).toBe("7",);
    expect(spawnCalls,).toBe(0,);
  });

  test("an acquired slot keeps the spawn behaviour unchanged", async () => {
    const token = await tokenWithWorktreeScope();
    const app = makeApp({
      waitSlot: async () => ({ acquired: true, }),
    },);

    const res = await post(token.raw, app,);
    expect(res.status,).toBe(201,);
    const { data, } = await res.json() as { data: { worktreeId: string } };
    const row = await db.selectFrom("rsi_agent_worktrees",).select(["id",],).where("id", "=", data.worktreeId,)
      .executeTakeFirst();

    expect(row?.id,).toBe(data.worktreeId,);
  });

  test("a pinentry stop surfaces 503 with a gpg-unlock hint", async () => {
    const token = await tokenWithWorktreeScope();
    const app = makeApp({
      spawn: async () => {
        throw new AgentWorktreeError(
          "git requested GPG signing. Run `giwt gpg-unlock` in the agent's own session and retry.",
          503,
          "gpg_unlock_required",
        );
      },
    },);

    const res = await post(token.raw, app,);
    expect(res.status,).toBe(503,);
    expect(await res.text(),).toContain("giwt gpg-unlock",);
  });
});

describe("configured spawn root (D-2)", () => {
  async function scratchRoot(toml: string | null,): Promise<string> {
    const root = await mkdtemp(join(appTmpRoot("agent-worktree-spawn",), "root-",),);
    if (toml !== null) { await writeFile(join(root, "giwt.toml",), toml,); }
    return root;
  }

  test("default and explicit tree config spawn under tree/ (byte-identical)", async () => {
    for (const toml of [null, '[paths]\ntree = "tree"\n',] as const) {
      const root = await scratchRoot(toml,);
      try {
        const seen: string[] = [];
        const app = makeApp({
          repoRoot: root,
          spawn: async (args,) => {
            seen.push(args.path,);
            return {};
          },
        },);

        const token = await tokenWithWorktreeScope();
        const res = await post(token.raw, app,);
        expect(res.status,).toBe(201,);
        const { data, } = await res.json() as { data: { worktreeId: string } };
        expect(seen,).toEqual([resolve(root, "tree", `agent-${data.worktreeId}`,),],);
      } finally {
        await rm(root, { recursive: true, force: true, },);
      }
    }
  });

  test("sibling ../<name> config spawns at the configured sibling root", async () => {
    const root = await scratchRoot('[paths]\ntree = "../mtree"\n',);
    try {
      const seen: string[] = [];
      const app = makeApp({
        repoRoot: root,
        spawn: async (args,) => {
          seen.push(args.path,);
          return {};
        },
      },);

      const token = await tokenWithWorktreeScope();
      const res = await post(token.raw, app,);
      expect(res.status,).toBe(201,);
      const { data, } = await res.json() as { data: { worktreeId: string } };
      expect(seen,).toEqual([resolve(root, "../mtree", `agent-${data.worktreeId}`,),],);
    } finally {
      await rm(root, { recursive: true, force: true, },);
    }
  });

  test("deep-traversal config falls back to tree/; request traversal still refused", async () => {
    const root = await scratchRoot('[paths]\ntree = "../../etc"\n',);
    try {
      let spawns = 0;
      const app = makeApp({
        repoRoot: root,
        spawn: async () => {
          spawns++;
          return {};
        },
      },);

      const token = await tokenWithWorktreeScope();
      const bad = await post(token.raw, app, "../evil",);
      expect(bad.status,).toBe(400,);
      expect(spawns,).toBe(0,);
      const res = await post(token.raw, app,);
      expect(res.status,).toBe(201,);
      const { data, } = await res.json() as { data: { worktreeId: string; path: string } };
      expect(data.path,).toBe(resolve(root, "tree", `agent-${data.worktreeId}`,),);
      expect(spawns,).toBe(1,);
    } finally {
      await rm(root, { recursive: true, force: true, },);
    }
  });

  test("real git spawn lands in the configured sibling dir", async () => {
    const parent = await mkdtemp(join(appTmpRoot("agent-worktree-spawn",), "sibling-",),);
    const repo = join(parent, "loop-lore",);
    try {
      const git = async (args: string[], init = false,): Promise<void> => {
        const p = Bun.spawn({
          cmd: init ? ["git", "init", "-q", repo,] : ["git", "-C", repo, ...args,],
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        },);

        await p.exited;
        expect(p.exitCode,).toBe(0,);
      };

      await git([], true,);
      await git(["config", "user.email", "agent@example.invalid",],);
      await git(["config", "user.name", "Agent",],);
      await writeFile(join(repo, "tracked.txt",), "hello\n",);
      await git(["add", "tracked.txt",],);
      await git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "init",],);
      await writeFile(join(repo, "giwt.toml",), '[paths]\ntree = "../mtree"\n',);
      const app = makeApp({ repoRoot: repo, spawn: gitWorktreeAdd, },);
      const token = await tokenWithWorktreeScope();
      const res = await post(token.raw, app, "agent/sibling",);
      expect(res.status,).toBe(201,);
      const { data, } = await res.json() as { data: { worktreeId: string; path: string } };
      expect(data.path,).toBe(resolve(repo, "../mtree", `agent-${data.worktreeId}`,),);
      expect((await stat(join(data.path, "tracked.txt",),)).isFile(),).toBe(true,);
    } finally {
      await rm(parent, { recursive: true, force: true, },);
    }
  }, 30_000,);
});

describe("idle worktree cleanup", () => {
  test("removes a 25h-old row and keeps a fresh one", async () => {
    const token = await tokenWithWorktreeScope();
    const staleId = await registerWorktree(token.id,);
    const freshId = await registerWorktree(token.id,);
    const nowMs = Date.now();
    await db.updateTable("rsi_agent_worktrees",).set({
      last_active_at: new Date(nowMs - 25 * 60 * 60 * 1000,).toISOString(),
    },).where("id", "=", staleId,).execute();

    await db.updateTable("rsi_agent_worktrees",).set({
      last_active_at: new Date(nowMs - 60_000,).toISOString(),
    },).where("id", "=", freshId,).execute();

    const removed: string[] = [];
    const count = await cleanupIdleWorktrees({
      database: db,
      nowMs: () => nowMs,
      removeWorktree: async ({ path, },) => {
        removed.push(path,);
      },
    },);

    expect(count,).toBe(1,);
    expect(removed.length,).toBe(1,);
    const stale = await db.selectFrom("rsi_agent_worktrees",).select(["removed_at",],).where("id", "=", staleId,)
      .executeTakeFirst();

    expect(stale?.removed_at,).not.toBeNull();
    const fresh = await db.selectFrom("rsi_agent_worktrees",).select(["removed_at",],).where("id", "=", freshId,)
      .executeTakeFirst();

    expect(fresh?.removed_at,).toBeNull();
  });
});

describe("real TTY-free git worktree", () => {
  test("gitWorktreeAdd creates a linked worktree with stdin closed", async () => {
    const repo = await mkdtemp(join(tmpdir(), "rsi-worktree-src-",),);
    const target = await mkdtemp(join(tmpdir(), "rsi-worktree-parent-",),);
    const path = join(target, "agent-e2e",);
    try {
      const git = (args: string[],) =>
        Bun.spawn({
          cmd: ["git", "-C", repo, ...args,],
          stdin: "ignore",
          stdout: "pipe",
          stderr: "pipe",
        },);

      for (
        const args of [
          ["init", "-q",],
          ["config", "user.email", "agent@example.invalid",],
          ["config", "user.name", "Agent",],
        ]
      ) {
        const p = git(args,);
        await p.exited;
        expect(p.exitCode,).toBe(0,);
      }

      await writeFile(join(repo, "tracked.txt",), "hello",);
      const add = git(["add", "tracked.txt",],);
      await add.exited;
      const commit = git(["-c", "commit.gpgsign=false", "commit", "-q", "-m", "init",],);
      await commit.exited;
      expect(commit.exitCode,).toBe(0,);

      await gitWorktreeAdd({ cwd: repo, branch: "agent/e2e", base: undefined, path, },);
      expect((await stat(join(path, "tracked.txt",),)).isFile(),).toBe(true,);
      await gitWorktreeRemove({ cwd: repo, path, },);
      let gone = false;
      try {
        await stat(path,);
      } catch {
        gone = true;
      }

      expect(gone,).toBe(true,);
    } finally {
      await rm(repo, { recursive: true, force: true, },);
      await rm(target, { recursive: true, force: true, },);
    }
  }, 30_000,);
});

/**
 * The explicit-fetch ladder is driven through a fake `git` shim on PATH: it
 * records every invocation to $GIT_LOG, answers `rev-parse --verify` from
 * $REVPARSE_MAX_FAILS (1 until that many misses were served, then 0) and
 * `fetch` from $FETCH_CODE. Arguments are logged verbatim so the tests assert
 * the exact refs the ladder hands to git.
 */
async function makeFakeGitRepo(): Promise<{ bin: string; repo: string; log: string }> {
  const bin = await mkdtemp(join(tmpdir(), "rsi-fetch-bin-",),);
  const repo = await mkdtemp(join(tmpdir(), "rsi-fetch-repo-",),);
  const log = join(repo, "git-calls.log",);
  await writeFile(
    join(bin, "git",),
    [
      "#!/bin/sh",
      'echo "$@" >> "$GIT_LOG"',
      'case "$1" in',
      "  rev-parse)",
      '    seen="${GIT_LOG}.seen"',
      '    count=$(cat "$seen" 2>/dev/null || echo 0)',
      '    count=$((count + 1)); echo "$count" > "$seen"',
      '    [ "$count" -gt "${REVPARSE_MAX_FAILS:-0}" ] && exit 0',
      "    exit 1 ;;",
      '  fetch) [ -n "$FETCH_STDERR" ] && echo "$FETCH_STDERR" >&2; exit "${FETCH_CODE:-0}" ;;',
      '  remote) echo "${FAKE_REMOTE:-origin}" ;;',
      "  *) exit 0 ;;",
      "esac",
    ].join("\n",) + "\n",
  );

  await chmod(join(bin, "git",), 0o755,);
  return { bin, repo, log, };
}

async function readGitLog(log: string,): Promise<string[]> {
  try {
    return (await readFile(log, "utf8",)).split("\n",).filter(Boolean,);
  } catch {
    return [];
  }
}

describe("explicit fetch before agent worktree spawn", () => {
  const savedPath = process.env.PATH;
  const saved: Record<string, string | undefined> = {};
  const take = (name: string,) => {
    saved[name] = process.env[name];
  };

  const restore = () => {
    process.env.PATH = savedPath;
    for (const [name, value,] of Object.entries(saved,)) {
      if (value === undefined) { delete process.env[name]; }
      else { process.env[name] = value; }
    }
  };

  test("base present locally: worktree add runs, no fetch spawned", async () => {
    const { bin, repo, log, } = await makeFakeGitRepo();
    take("GIT_LOG",);
    process.env.PATH = `${bin}:${process.env.PATH}`;
    process.env.GIT_LOG = log;
    process.env.REVPARSE_MAX_FAILS = "0";
    try {
      await gitWorktreeAdd({ cwd: repo, branch: "agent/x", base: "main", path: join(repo, "wt",), },);
      const calls = await readGitLog(log,);
      expect(calls.some((c,) => c.startsWith("fetch",)),).toBe(false,);
      expect(calls,).toContain(`worktree add -b agent/x ${join(repo, "wt",)} main`,);
    } finally {
      restore();
      await rm(bin, { recursive: true, force: true, },);
      await rm(repo, { recursive: true, force: true, },);
    }
  }, 30_000,);

  test("base missing then found after one fetch of the configured remote", async () => {
    const { bin, repo, log, } = await makeFakeGitRepo();
    take("GIT_LOG",);
    process.env.PATH = `${bin}:${process.env.PATH}`;
    process.env.GIT_LOG = log;
    process.env.REVPARSE_MAX_FAILS = "1";
    try {
      await gitWorktreeAdd({ cwd: repo, branch: "agent/x", base: "origin/main", path: join(repo, "wt",), },);
      const calls = await readGitLog(log,);
      expect(calls.filter((c,) => c.startsWith("fetch",)),).toEqual(["fetch origin",],);
      expect(calls,).toContain(`worktree add -b agent/x ${join(repo, "wt",)} origin/main`,);
    } finally {
      restore();
      await rm(bin, { recursive: true, force: true, },);
      await rm(repo, { recursive: true, force: true, },);
    }
  }, 30_000,);

  test("base still missing after fetch: clean failure naming remote + ref, no spawn, no leftovers", async () => {
    const { bin, repo, log, } = await makeFakeGitRepo();
    take("GIT_LOG",);
    process.env.PATH = `${bin}:${process.env.PATH}`;
    process.env.GIT_LOG = log;
    process.env.REVPARSE_MAX_FAILS = "999";
    try {
      let error: unknown;
      try {
        await gitWorktreeAdd({ cwd: repo, branch: "agent/x", base: "origin/main", path: join(repo, "wt",), },);
      } catch (e) {
        error = e;
      }

      expect(error instanceof AgentWorktreeError,).toBe(true,);
      const err = error as AgentWorktreeError;
      expect(err.code,).toBe("base_unresolvable",);
      expect(err.status,).toBe(404,);
      expect(err.message,).toContain('remote "origin"',);
      expect(err.message,).toContain("origin/main",);
      const calls = await readGitLog(log,);
      expect(calls.filter((c,) => c.startsWith("worktree",)),).toEqual([],);
      expect(await stat(join(repo, "wt",),).then(() => true, () => false,),).toBe(false,);
    } finally {
      restore();
      await rm(bin, { recursive: true, force: true, },);
      await rm(repo, { recursive: true, force: true, },);
    }
  }, 30_000,);

  test("credential-bearing fetch failure surfaces redacted", async () => {
    const { bin, repo, log, } = await makeFakeGitRepo();
    take("FETCH_STDERR",);
    take("GIT_LOG",);
    process.env.PATH = `${bin}:${process.env.PATH}`;
    process.env.GIT_LOG = log;
    process.env.REVPARSE_MAX_FAILS = "999";
    process.env.FETCH_CODE = "128";
    process.env.FETCH_STDERR =
      "fatal: unable to access 'https://user:hunter2@github.example/o/r.git?token=abc123': failed";

    try {
      let error: unknown;
      try {
        await gitWorktreeAdd({ cwd: repo, branch: "agent/x", base: "origin/main", path: join(repo, "wt",), },);
      } catch (e) {
        error = e;
      }

      expect(error instanceof AgentWorktreeError,).toBe(true,);
      const err = error as AgentWorktreeError;
      expect(err.message,).toContain("https://github.example/o/r.git",);
      expect(err.message,).not.toContain("hunter2",);
      expect(err.message,).not.toContain("token=abc123",);
      expect(err.message,).not.toContain("user:",);
    } finally {
      restore();
      await rm(bin, { recursive: true, force: true, },);
      await rm(repo, { recursive: true, force: true, },);
    }
  }, 30_000,);

  test("fetch failure surfaces verbatim after exactly one fetch attempt", async () => {
    const { bin, repo, log, } = await makeFakeGitRepo();
    take("GIT_LOG",);
    process.env.PATH = `${bin}:${process.env.PATH}`;
    process.env.GIT_LOG = log;
    process.env.REVPARSE_MAX_FAILS = "999";
    process.env.FETCH_CODE = "128";
    try {
      let error: unknown;
      try {
        await gitWorktreeAdd({ cwd: repo, branch: "agent/x", base: "origin/main", path: join(repo, "wt",), },);
      } catch (e) {
        error = e;
      }

      expect(error instanceof AgentWorktreeError,).toBe(true,);
      const err = error as AgentWorktreeError;
      expect(err.message,).toContain("fetch exited 128",);
      expect(err.message,).toContain('remote "origin"',);
      const calls = await readGitLog(log,);
      expect(calls.filter((c,) => c.startsWith("fetch",)).length,).toBe(1,);
      expect(calls.filter((c,) => c.startsWith("worktree",)),).toEqual([],);
    } finally {
      restore();
      await rm(bin, { recursive: true, force: true, },);
      await rm(repo, { recursive: true, force: true, },);
    }
  }, 30_000,);
});

describe("POST /agent/worktrees request abort", () => {
  test("an aborted request answers the 429 envelope and a following waiter acquires", async () => {
    const token = await tokenWithWorktreeScope();
    const seen: Array<AbortSignal | undefined> = [];
    let releaseCurrent: () => void = () => {};
    const deniedAborted = (position: number,): WorktreeSlotOutcome => ({
      acquired: false,
      position,
      reason: "aborted while waiting for a worktree slot",
      retryAfterSec: 60,
    });

    const app = makeApp({
      waitSlot: async (o,) => {
        seen.push(o.signal,);
        if (o.signal?.aborted) { return deniedAborted(1,); }
        await new Promise<void>((resolve,) => {
          releaseCurrent = resolve;
        },);

        if (o.signal?.aborted) { return deniedAborted(1,); }
        return { acquired: true, };
      },
    },);

    const firstController = new AbortController();
    const first = app.handle(
      new Request(`http://localhost${PREFIX}/agent/worktrees`, {
        method: "POST",
        headers: { authorization: `Bearer ${token.raw}`, "content-type": "application/json", },
        body: JSON.stringify({ branch: "agent/task", },),
        signal: firstController.signal,
      },),
    );

    // Park until the request's signal reached the slot wait.
    for (let i = 0; seen.length === 0 && i < 100; i++) {
      await new Promise<void>((resolve,) => setTimeout(resolve, 0,));
    }

    expect(seen.length,).toBe(1,);
    expect(seen[0],).toBe(firstController.signal,);

    firstController.abort();
    releaseCurrent();
    const firstRes = await first;
    expect(firstRes.status,).toBe(429,);
    const firstBody = await firstRes.json() as { error: string; message: string };
    expect(firstBody.error,).toBe("capacity_exceeded",);
    expect(firstBody.message,).toContain("aborted",);

    // The queue is drained: the next waiter goes straight through.
    const second = app.handle(
      new Request(`http://localhost${PREFIX}/agent/worktrees`, {
        method: "POST",
        headers: { authorization: `Bearer ${token.raw}`, "content-type": "application/json", },
        body: JSON.stringify({ branch: "agent/task-2", },),
      },),
    );

    for (let i = 0; seen.length < 2 && i < 100; i++) {
      await new Promise<void>((resolve,) => setTimeout(resolve, 0,));
    }

    expect(seen.length,).toBe(2,);
    expect(seen[1]?.aborted,).toBe(false,);
    releaseCurrent();
    expect((await second).status,).toBe(201,);
  });
});
