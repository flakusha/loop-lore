// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Finalize route: confirm gate, token-scoped worktree lookup, pinned argv
 * with no force/gate-skip flags, audit marker and hard refusal on GPG or
 * giwt failure. All cases inject a fake runner.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { mkdir, mkdtemp, rm, } from "node:fs/promises";
import { join, resolve, } from "node:path";
import { AgentTokenScope, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createRateLimiter, } from "../../middleware/rate-limit";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { mintAgentToken, } from "./auth";
import { agentApiRoutes, } from "./router";
import type { GiwtInvocation, GiwtResult, RunGiwt, } from "./types";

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
  root = await mkdtemp(join(scratch, "llra-agent-finalize-",),);
},);

afterEach(async () => {
  await rm(root, { recursive: true, force: true, },);
  await destroyTestDb(fixture,);
},);

async function setup(scope: AgentTokenScope = AgentTokenScope.Finalize, registerWorktree = true,) {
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
      branch: "agent/finalize-lane",
      path: root,
    },).execute();
  }

  return { raw, worktreeId, };
}

function fakeRun(result: GiwtResult, seen: GiwtInvocation[] = [],): RunGiwt {
  return (invocation,) => {
    seen.push(invocation,);
    return result;
  };
}

function makeApp(run: RunGiwt,): Elysia {
  return new Elysia({ name: `test-agent-finalize-${crypto.randomUUID()}`, },).use(agentApiRoutes({
    database: db,
    repoRoot: root,
    runGiwt: run,
    perTokenLimiter: createRateLimiter({ windowMs: 60_000, maxRequests: 100, },),
    globalLimiter: createRateLimiter({ windowMs: 60_000, maxRequests: 100, },),
  }, PREFIX,),);
}

function post(app: Elysia, raw: string | undefined, body: object,) {
  return app.handle(
    new Request(`http://localhost${PREFIX}/agent/finalize`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(raw === undefined ? {} : { authorization: `Bearer ${raw}`, }),
      },
      body: JSON.stringify(body,),
    },),
  );
}

const success = { code: 0, stdout: "ok finalize abcdef123 merged\n", stderr: "", };

describe("POST /agent/finalize", () => {
  test("confirm: true is mandatory and no giwt run happens without it", async () => {
    const { raw, worktreeId, } = await setup();
    const seen: GiwtInvocation[] = [];
    for (
      const body of [
        { worktreeId, },
        { worktreeId, confirm: false, },
      ]
    ) {
      const res = await post(makeApp(fakeRun(success, seen,),), raw, body,);
      expect(res.status,).toBe(400,);
    }

    expect(seen.length,).toBe(0,);
  });

  test("missing or off-scope token is refused", async () => {
    const { worktreeId, } = await setup();
    const body = { worktreeId, confirm: true, };
    expect((await post(makeApp(fakeRun(success,),), undefined, body,)).status,).toBe(401,);
    const other = await setup(AgentTokenScope.Commit, false,);
    expect((await post(makeApp(fakeRun(success,),), other.raw, body,)).status,).toBe(403,);
  });

  test("happy path passes only the branch and closes the audit marker", async () => {
    const { raw, worktreeId, } = await setup();
    const seen: GiwtInvocation[] = [];
    const res = await post(makeApp(fakeRun(success, seen,),), raw, {
      worktreeId,
      confirm: true,
    },);

    expect(res.status,).toBe(200,);
    const data = (await res.json() as {
      data: { merged: boolean; hash: string | null; worktreeId: string };
    }).data;

    expect(data.merged,).toBe(true,);
    expect(data.hash,).toBe("abcdef123",);
    expect(data.worktreeId,).toBe(worktreeId,);
    expect(seen,).toEqual([{
      cwd: root,
      command: "finalize",
      args: ["agent/finalize-lane",],
    },],);

    const rows = await db.selectFrom("agent_actions",).select(["action", "result",],)
      .where("action", "=", "finalize",).execute();

    expect(rows.length,).toBe(1,);
    expect(rows[0]?.result,).toBe("success",);
  });

  test("GPG and plain giwt failures are 503 refusals", async () => {
    const { raw, worktreeId, } = await setup();
    const gpg = await post(
      makeApp(fakeRun({
        code: 1,
        stdout: "",
        stderr: "gpg: signing failed: pinentry problem",
      },),),
      raw,
      { worktreeId, confirm: true, },
    );

    expect(gpg.status,).toBe(503,);
    expect(await gpg.text(),).toContain("gpg-unlock",);

    const plain = await post(
      makeApp(fakeRun({
        code: 1,
        stdout: "",
        stderr: "checks failed",
      },),),
      raw,
      { worktreeId, confirm: true, },
    );

    expect(plain.status,).toBe(503,);
    expect(await plain.text(),).toContain("checks failed",);
  });

  test("unknown hash is null, never an invented commit", async () => {
    const { raw, worktreeId, } = await setup();
    const res = await post(
      makeApp(fakeRun({
        code: 0,
        stdout: "finalize complete",
        stderr: "",
      },),),
      raw,
      { worktreeId, confirm: true, },
    );

    expect(res.status,).toBe(200,);
    expect((await res.json() as { data: { hash: string | null } }).data.hash,).toBeNull();
  });

  test("a throwing runner surfaces a refusal", async () => {
    const { raw, worktreeId, } = await setup();
    const run: RunGiwt = () => {
      throw new Error("runner unavailable",);
    };

    const res = await post(makeApp(run,), raw, { worktreeId, confirm: true, },);
    expect(res.status,).toBe(503,);
    expect(await res.text(),).toContain("runner unavailable",);
  });
});
