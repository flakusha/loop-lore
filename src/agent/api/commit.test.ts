// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Commit route: scope refusal, token-scoped worktree lookup, pinned argv,
 * audit marker close-out and hard refusal on failed/unsigned giwt runs.
 * Every case injects a fake runner — no real git, GPG or out-of-tree writes.
 */
import type { DB, } from "../../db/schema";
import type { GiwtInvocation, GiwtResult, RunGiwt, } from "./types";
import type { Kysely, } from "kysely";
import { AgentTokenScope, } from "../../db/enums";
import { Elysia, } from "elysia";
import { MAX_AGENT_PATCH_BYTES, runPinnedGiwt, } from "./commit";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { agentApiRoutes, } from "./router";
import { createLogger, } from "../../logger";
import { createRateLimiter, type RateLimiter, } from "../../middleware/rate-limit";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { enforcePatchSizeCap, MAX_AGENT_PATCH_BYTES, readStagedDiff, runPinnedGiwt, scanAgentPatch, } from "./commit";
import { join, resolve, } from "node:path";
import { mintAgentToken, } from "./auth";
import { mkdir, mkdtemp, rm, writeFile, } from "node:fs/promises";

const PREFIX = "/api/v1";
let fixture: TestDb;
let db: Kysely<DB>;
let root: string;

beforeEach(async () => {
  createLogger({ level: "error", },);
  fixture = await createTestDb();
  db = fixture.db;
  const scratch = resolve(import.meta.dir, "../../../.tmp",);
  await mkdir(scratch, { recursive: true, },);
  root = await mkdtemp(join(scratch, "llra-agent-commit-",),);
},);

afterEach(async () => {
  await rm(root, { recursive: true, force: true, },);
  await destroyTestDb(fixture,);
},);

async function setup(scope: AgentTokenScope = AgentTokenScope.Commit, registerWorktree = true,) {
  const tokenId = crypto.randomUUID();
  const { raw, hash, expiresAt, } = mintAgentToken();
  await db.insertInto("agent_tokens",).values({
    id: tokenId,
    token_hash: hash,
    scope,
    expires_at: expiresAt,
  },).execute();

  const worktreeId = crypto.randomUUID();
  if (registerWorktree) {
    await db.insertInto("rsi_agent_worktrees",).values({
      id: worktreeId,
      token_id: tokenId,
      branch: "agent/commit-lane",
      path: root,
    },).execute();
  }

  return { raw, worktreeId, };
}

/** Capture the runner call and return a canned giwt outcome. */
function fakeRun(result: GiwtResult, seen: GiwtInvocation[] = [],): RunGiwt {
  return (invocation,) => {
    seen.push(invocation,);
    return result;
  };
}

function makeApp(run: RunGiwt, limiters: {
  perTokenLimiter?: RateLimiter;
  globalLimiter?: RateLimiter;
// hint: Structural and logic conflict. Both design and behavior differ.
} = {}, scan: { diff?: string; maxPatchBytes?: number; diffError?: boolean } = {},): Elysia {
  return new Elysia({ name: `test-agent-commit-${crypto.randomUUID()}`, },).use(agentApiRoutes({
    database: db,
    repoRoot: root,
    runGiwt: run,
    readStagedDiff: async () => {
      if (scan.diffError) { throw new Error("diff unavailable",); }
      return scan.diff ?? "";
    },
    ...(scan.maxPatchBytes === undefined ? {} : { maxPatchBytes: scan.maxPatchBytes, }),
    perTokenLimiter: limiters.perTokenLimiter ??
      createRateLimiter({ windowMs: 60_000, maxRequests: 100, },),
    globalLimiter: limiters.globalLimiter ??
      createRateLimiter({ windowMs: 60_000, maxRequests: 100, },),
  }, PREFIX,),);
}

function post(app: Elysia, raw: string | undefined, worktreeId: string, extra: object = {},) {
  return app.handle(
    new Request(`http://localhost${PREFIX}/agent/commit`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(raw === undefined ? {} : { authorization: `Bearer ${raw}`, }),
      },
      body: JSON.stringify({ worktreeId, ...extra, },),
    },),
  );
}

const success = { code: 0, stdout: "✅ abcdef123 fix: lane\n", stderr: "", };

const SECRET_DIFF = [
  "diff --git a/x.ts b/x.ts",
  "--- a/x.ts",
  "+++ b/x.ts",
  "@@ -0,0 +1 @@",
  "+const k = 'AKIAIOSFODNN7EXAMPLE';",
  "",
].join("\n",);

describe("POST /agent/commit", () => {
  test("missing or off-scope token is refused before any giwt run", async () => {
    const { worktreeId, } = await setup();
    const seen: GiwtInvocation[] = [];
    expect(
      (await post(makeApp(fakeRun(success, seen,),), undefined, worktreeId, {
        message: "fix: lane",
      },)).status,
    ).toBe(401,);

    const other = await setup(AgentTokenScope.Worktree, false,);
    expect(
      (await post(makeApp(fakeRun(success, seen,),), other.raw, worktreeId, {
        message: "fix: lane",
      },)).status,
    ).toBe(403,);

    expect(seen.length,).toBe(0,);
  });

  test("a worktree owned by another token is indistinguishable from unknown", async () => {
    const owner = await setup();
    const stranger = await setup(AgentTokenScope.Commit, false,);
    const res = await post(makeApp(fakeRun(success,),), stranger.raw, owner.worktreeId, {
      message: "fix: lane",
    },);

    expect(res.status,).toBe(404,);
  });

  test("happy path pins commit-wt argv and closes the audit marker", async () => {
    const { raw, worktreeId, } = await setup();
    const seen: GiwtInvocation[] = [];
    const res = await post(makeApp(fakeRun(success, seen,),), raw, worktreeId, {
      message: "fix: lane",
    },);

    expect(res.status,).toBe(200,);
    expect((await res.json() as { data: { commitHash: string } }).data.commitHash,).toBe("abcdef123",);
    expect(seen,).toEqual([{
      cwd: root,
      command: "commit-wt",
      args: ["agent/commit-lane", "-m", "fix: lane",],
    },],);

    const rows = await db.selectFrom("agent_actions",).select(["action", "result",],)
      .where("action", "=", "commit",).execute();

    expect(rows.length,).toBe(1,);
    expect(rows[0]?.result,).toBe("success",);
  });

  test("messageFile stays inside the repo and reaches giwt as -F", async () => {
    const { raw, worktreeId, } = await setup();
    const inside = join(root, "message.txt",);
    await writeFile(inside, "fix: from file\n", "utf8",);
    const seen: GiwtInvocation[] = [];
    const app = makeApp(fakeRun(success, seen,),);
    expect((await post(app, raw, worktreeId, { messageFile: "../outside.txt", },)).status,)
      .toBe(400,);

    expect(seen.length,).toBe(0,);
    const res = await post(app, raw, worktreeId, { messageFile: "message.txt", },);
    expect(res.status,).toBe(200,);
    expect(seen[0]?.args,).toEqual(["agent/commit-lane", "-F", "message.txt",],);
  });

  test("neither message nor messageFile is a bad request", async () => {
    const { raw, worktreeId, } = await setup();
    const res = await post(makeApp(fakeRun(success,),), raw, worktreeId,);
    expect(res.status,).toBe(400,);
  });

  test("pinentry failure is a 503 that names giwt gpg-unlock", async () => {
    const { raw, worktreeId, } = await setup();
    const res = await post(
      makeApp(fakeRun({
        code: 1,
        stdout: "",
        stderr: "gpg: pinentry failed",
      },),),
      raw,
      worktreeId,
      { message: "fix: lane", },
    );

    expect(res.status,).toBe(503,);
    expect(await res.text(),).toContain("gpg-unlock",);
  });

  test("unclear signature and missing hash are never reported as success", async () => {
    const { raw, worktreeId, } = await setup();
    for (
      const result of [
        { code: 0, stdout: "Commit created but signature verification unclear", stderr: "", },
        { code: 0, stdout: "ok commit-wt", stderr: "", },
        { code: 1, stdout: "", stderr: "no staged changes", },
      ]
    ) {
      const res = await post(makeApp(fakeRun(result,),), raw, worktreeId, {
        message: "fix: lane",
      },);

      expect(res.status,).toBe(503,);
    }
  });

  test("both shared budgets apply", async () => {
    const { raw, worktreeId, } = await setup();
    const limited = createRateLimiter({ windowMs: 60_000, maxRequests: 1, },);
    const app = makeApp(fakeRun(success,), {
      perTokenLimiter: limited,
      globalLimiter: limited,
    },);

    expect((await post(app, raw, worktreeId, { message: "fix: lane", },)).status,).toBe(200,);
    expect((await post(app, raw, worktreeId, { message: "fix: lane", },)).status,).toBe(429,);
  });

  test("a throwing runner surfaces a refusal, not an unhandled rejection", async () => {
    const { raw, worktreeId, } = await setup();
    const run: RunGiwt = () => {
      throw new Error("spawn refused",);
    };

    const res = await post(makeApp(run,), raw, worktreeId, { message: "fix: lane", },);
    expect(res.status,).toBe(503,);
    expect(await res.text(),).toContain("spawn refused",);
  });

// hint: Logic changed on both sides. Requires understanding intent of each change.
  test("a patch with credential material is refused before any giwt run", async () => {
    const { raw, worktreeId, } = await setup();
    const seen: GiwtInvocation[] = [];
    const res = await post(
      makeApp(fakeRun(success, seen,), {}, { diff: SECRET_DIFF, },),
      raw,
      worktreeId,
      { message: "fix: lane", },
    );

    expect(res.status,).toBe(422,);
    const body = await res.json() as { data: { hits: { file: string; kind: string }[] } };
    expect(body.data.hits[0]?.kind,).toBe("aws_access_key",);
    expect(body.data.hits[0]?.file,).toBe("x.ts",);
    expect(seen.length,).toBe(0,);
  });

  test("an over-cap patch is refused before any giwt run", async () => {
    const { raw, worktreeId, } = await setup();
    const seen: GiwtInvocation[] = [];
    const res = await post(
      makeApp(fakeRun(success, seen,), {}, { diff: SECRET_DIFF, maxPatchBytes: 10, },),
      raw,
      worktreeId,
      { message: "fix: lane", },
    );

    expect(res.status,).toBe(422,);
    expect(seen.length,).toBe(0,);
  });

  test("a patch over the default cap is refused with the cap named", async () => {
    const { raw, worktreeId, } = await setup();
    const seen: GiwtInvocation[] = [];
    const res = await post(
      makeApp(fakeRun(success, seen,), {}, { diff: "x".repeat(MAX_AGENT_PATCH_BYTES + 1,), },),
      raw,
      worktreeId,
      { message: "fix: lane", },
    );

    expect(res.status,).toBe(422,);
    const body = await res.json() as { data: { bytes: number; limit: number } };
    expect(body.data.limit,).toBe(MAX_AGENT_PATCH_BYTES,);
    expect(body.data.bytes,).toBe(MAX_AGENT_PATCH_BYTES + 1,);
    expect(seen.length,).toBe(0,);
  });

  test("an unreadable patch fails closed instead of committing unscanned", async () => {
    const { raw, worktreeId, } = await setup();
    const seen: GiwtInvocation[] = [];
    const res = await post(
      makeApp(fakeRun(success, seen,), {}, { diffError: true, },),
      raw,
      worktreeId,
      { message: "fix: lane", },
    );

    expect(res.status,).toBe(503,);
    expect(seen.length,).toBe(0,);
  });

  test("a clean patch commits through the pinned runner", async () => {
    const { raw, worktreeId, } = await setup();
    const seen: GiwtInvocation[] = [];
    const clean = SECRET_DIFF.replace("AKIAIOSFODNN7EXAMPLE", "example-value",);
    const res = await post(
      makeApp(fakeRun(success, seen,), {}, { diff: clean, },),
      raw,
      worktreeId,
      { message: "fix: lane", },
    );

    expect(res.status,).toBe(200,);
    expect(seen.length,).toBe(1,);
  });

  test("the pinned runner surfaces a missing CLI as a nonzero result", async () => {
    const res = await runPinnedGiwt({ cwd: root, command: "finalize", args: ["no-such-branch",], },);
    expect(res.code,).not.toBe(0,);
  });
});

describe("commit preflight helpers", () => {
  test("enforcePatchSizeCap passes at/under cap and refuses over cap", () => {
    expect(MAX_AGENT_PATCH_BYTES,).toBe(256 * 1024,);
    expect(() => enforcePatchSizeCap("x".repeat(1024,), 1024,)).not.toThrow();
    expect(() => enforcePatchSizeCap("x".repeat(1025,), 1024,)).toThrow(/over the 1024-byte cap/,);
    expect(() => enforcePatchSizeCap("small",)).not.toThrow();
  });

  test("scanAgentPatch is clean on benign diff and flags credential material", () => {
    expect(scanAgentPatch("+export const ok = true;\n",),).toEqual([],);
    const hits = scanAgentPatch('+const k = "AKIA1234567890ABCDEF";\n',);
    expect(hits.length,).toBeGreaterThan(0,);
  });

  test("readStagedDiff returns the staged diff of a real git repo", async () => {
    const repo = join(root, "repo",);
    await mkdir(repo, { recursive: true, },);
    const git = async (...args: string[]) => {
      const child = Bun.spawn(["git", "-C", repo, ...args,], { stdout: "pipe", stderr: "pipe", },);
      expect(await child.exited,).toBe(0,);
    };

    await git("init", "-q",);
    await writeFile(join(repo, "a.txt",), "hello\n",);
    await git("add", "a.txt",);
    const diff = await readStagedDiff(repo,);
    expect(diff,).toContain("+hello",);
    expect(diff,).toContain("a.txt",);
  });

  test("readStagedDiff rejects when git cannot read the diff", async () => {
    await expect(readStagedDiff(join(root, "does-not-exist",),),).rejects.toThrow(/git diff --cached failed/,);
  });

  test("runPinnedGiwt surfaces a nonzero exit for a missing pinned cli", async () => {
    const result = await runPinnedGiwt({ cwd: root, command: "commit-wt", args: ["--help",], },);
    expect(result.code,).not.toBe(0,);
    expect(typeof result.stdout,).toBe("string",);
    expect(typeof result.stderr,).toBe("string",);
  });
});

describe("POST /agent/commit preflight refusals", () => {
  test("stored branch that is not a plain ref is refused", async () => {
    const { raw, worktreeId, } = await setup();
    await db.updateTable("rsi_agent_worktrees",).set({ branch: "bad..ref", },).where("id", "=", worktreeId,).execute();
    const seen: GiwtInvocation[] = [];
    const res = await post(makeApp(fakeRun(success, seen,),), raw, worktreeId, { message: "fix: lane", },);
    expect(res.status,).toBe(400,);
    expect(seen.length,).toBe(0,);
  });

  test("staged-diff read failure is a 503 naming the git error", async () => {
    const { raw, worktreeId, } = await setup();
    const seen: GiwtInvocation[] = [];
    const app = makeApp(fakeRun(success, seen,), {}, {
      readStagedDiff: async () => {
        throw new Error("git diff --cached failed (128): boom",);
      },
    },);

    const res = await post(app, raw, worktreeId, { message: "fix: lane", },);
    expect(res.status,).toBe(503,);
    expect(await res.text(),).toContain("git diff --cached failed",);
    expect(seen.length,).toBe(0,);
  });
});
