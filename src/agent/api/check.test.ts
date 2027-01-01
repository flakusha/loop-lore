// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** SSE check stream: one event per gate, exit-code-derived verdict, gate
 * filter passed through to the runner, and the configurable deadline. */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync, } from "node:fs";
import { join, } from "node:path";
import { buildCheckDigest, type CheckDigest, } from "../../check/digest";
import { digestSpoolPath, persistCheckDigest, } from "../../check/digest-store";
import { AgentTokenScope, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createRateLimiter, } from "../../middleware/rate-limit";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { mintAgentToken, } from "./auth";
import { checkRoutes, } from "./check";
import type { CheckExecution, } from "./types";

const PREFIX = "/api/v1";
const TMP_ROOT = join(import.meta.dir, "../../..", ".tmp",);
const tempDirs: string[] = [];
let fixture: TestDb;
let db: Kysely<DB>;

beforeEach(async () => {
  createLogger({ level: "error", },);
  fixture = await createTestDb();
  db = fixture.db;
},);

afterEach(async () => {
  await destroyTestDb(fixture,);
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop()!, { recursive: true, force: true, },);
  }
},);

async function setup(
  scope: AgentTokenScope = AgentTokenScope.Check,
): Promise<{ raw: string; tokenId: string; worktreeId: string }> {
  const tokenId = crypto.randomUUID();
  const { raw, hash, expiresAt, } = mintAgentToken();
  await db.insertInto("agent_tokens",).values({
    id: tokenId,
    token_hash: hash,
    scope,
    // NULL expiry is a pre-policy credential and fails closed into 401.
    expires_at: expiresAt,
  },).execute();

  const worktreeId = crypto.randomUUID();
  await db.insertInto("rsi_agent_worktrees",).values({
    id: worktreeId,
    token_id: tokenId,
    branch: "agent/check",
    path: `/tmp/agent-${worktreeId}`,
  },).execute();

  return { raw, tokenId, worktreeId, };
}

function fakeExecution(lines: string, exitCode: number,): CheckExecution {
  return {
    stream: new Response(lines,).body as ReadableStream<Uint8Array>,
    exited: Promise.resolve(exitCode,),
    kill: () => {},
  };
}

function makeApp(
  runCheck: (args: { cwd: string; gates: string | undefined },) => CheckExecution,
): Elysia {
  return new Elysia({ name: `test-agent-check-${crypto.randomUUID()}`, },).use(checkRoutes({
    database: db,
    perTokenLimiter: createRateLimiter({ windowMs: 60_000, maxRequests: 100, },),
    globalLimiter: createRateLimiter({ windowMs: 60_000, maxRequests: 100, },),
    runCheck,
  }, PREFIX,),);
}

// All cases drive the plugin through runPost below (one mount per case).

/** Mount once with the chosen runner and drive the real plugin. */
function runPost(
  raw: string,
  worktreeId: string,
  runCheck: (args: { cwd: string; gates: string | undefined },) => CheckExecution,
  extra: Record<string, unknown> = {},
): Promise<Response> {
  return makeApp(runCheck,).handle(
    new Request(`http://localhost${PREFIX}/agent/check`, {
      method: "POST",
      headers: { authorization: `Bearer ${raw}`, "content-type": "application/json", },
      body: JSON.stringify({ worktreeId, ...extra, },),
    },),
  );
}

describe("POST /agent/check SSE", () => {
  test("emits one gate event per verdict and a final event matching exit 0", async () => {
    const { raw, worktreeId, } = await setup();
    const res = await runPost(raw, worktreeId, () =>
      fakeExecution(
        "PASS: typecheck - backend\nFAIL: lint - eslint\nSKIP: tests - e2e\n",
        0,
      ),);

    expect(res.status,).toBe(200,);
    expect(res.headers.get("content-type",),).toContain("text/event-stream",);
    const text = await res.text();
    const events = text.split("\n\n",).filter((chunk,) => chunk.startsWith("data: ",))
      .map((chunk,) => JSON.parse(chunk.slice(6,),) as { type: string; gate?: string; status?: string });

    const gates = events.filter((e,) => e.type === "gate");
    expect(gates.map((g,) => g.gate),).toEqual(["typecheck - backend", "lint - eslint", "tests - e2e",],);
    expect(gates.map((g,) => g.status),).toEqual(["pass", "fail", "skip",],);
    const final = events.at(-1,) as {
      type: string;
      status: string;
      summary: { gates: number; passed: number; failed: number };
    };

    expect(final.type,).toBe("final",);
    expect(final.status,).toBe("pass",);
    expect(final.summary.gates,).toBe(3,);
  });

  test("a non-zero exit yields final status fail", async () => {
    const { raw, worktreeId, } = await setup();
    const res = await runPost(raw, worktreeId, () => fakeExecution("FAIL: lint - eslint\n", 1,),);
    const events = (await res.text()).split("\n\n",).filter((c,) => c.startsWith("data: ",))
      .map((c,) => JSON.parse(c.slice(6,),) as { type: string; status: string });

    expect(events.at(-1,)?.status,).toBe("fail",);
  });

  test("the gates filter reaches the runner and bad gate strings are refused", async () => {
    const { raw, worktreeId, } = await setup();
    let seen: string | undefined;
    const res = await runPost(raw, worktreeId, ({ gates, },) => {
      seen = gates;
      return fakeExecution("PASS: lint - eslint\n", 0,);
    }, { gates: "lint - eslint", },);

    expect(res.status,).toBe(200,);
    expect(seen,).toBe("lint - eslint",);
    expect((await runPost(raw, worktreeId, () => fakeExecution("", 0,), { gates: "a;rm -rf /", },)).status,).toBe(400,);
  });

  test("a client that hangs up kills the check child", async () => {
    const { raw, worktreeId, } = await setup();
    let kills = 0;
    let resolveExit!: (code: number,) => void;
    const exited = new Promise<number>((resolve,) => {
      resolveExit = resolve;
    },);

    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const execution: CheckExecution = {
      stream: new ReadableStream<Uint8Array>({
        start(c,) {
          controller = c;
          c.enqueue(new TextEncoder().encode("PASS: lint - eslint\n",),);
        },
      },),
      exited,
      kill: () => {
        kills++;
        resolveExit(1,);
        controller.close();
      },
    };

    const res = await runPost(raw, worktreeId, () => execution,);
    expect(res.status,).toBe(200,);
    const reader = res.body!.getReader();
    // One gate event proves the pump is live before the client goes away.
    expect(new TextDecoder().decode((await reader.read()).value,),).toContain("lint - eslint",);
    await reader.cancel();
    expect(kills,).toBe(1,);
  });

  test("an unknown worktree is 404", async () => {
    const { raw, } = await setup();
    expect((await runPost(raw, crypto.randomUUID(), () => fakeExecution("", 0,),)).status,).toBe(404,);
  });

  test("another token's worktree id is 404 (no cross-token reads)", async () => {
    const mine = await setup();
    const other = await setup();
    const res = await runPost(mine.raw, other.worktreeId, () => fakeExecution("PASS: lint - eslint\n", 0,),);
    expect(res.status,).toBe(404,);
  });

  test("the deadline kills the child and marks the final event timedOut", async () => {
    const { raw, worktreeId, } = await setup();
    let resolveExit!: (code: number,) => void;
    const exited = new Promise<number>((resolve,) => {
      resolveExit = resolve;
    },);

    let controller!: ReadableStreamDefaultController<Uint8Array>;
    const execution: CheckExecution = {
      stream: new ReadableStream<Uint8Array>({
        start(c,) {
          controller = c;
          c.enqueue(new TextEncoder().encode("PASS: lint - eslint\n",),);
        },
      },),
      exited,
      kill: () => {
        resolveExit(1,);
        controller.close();
      },
    };

    const res = await runPost(raw, worktreeId, () => execution, { timeoutMs: 1000, },);
    const events = (await res.text()).split("\n\n",).filter((c,) => c.startsWith("data: ",))
      .map((c,) => JSON.parse(c.slice(6,),) as { type: string; status: string; summary: { timedOut?: boolean } });

    expect(events.at(-1,)?.status,).toBe("fail",);
    expect(events.at(-1,)?.summary.timedOut,).toBe(true,);
  }, 10_000,);
});

function runGet(raw: string | null, query = "",): Promise<Response> {
  const headers: Record<string, string> = {};
  if (raw !== null) { headers.authorization = `Bearer ${raw}`; }
  return makeApp(() => fakeExecution("", 0,)).handle(
    new Request(`http://localhost${PREFIX}/agent/check/report${query}`, { headers, },),
  );
}

async function persistDigestFor(
  worktreeId: string,
  runId: string,
  generatedAt: string,
  variant: "passed" | "failed",
): Promise<{ dir: string; digest: CheckDigest }> {
  const existing = await db.selectFrom("rsi_agent_worktrees",)
    .select("path",)
    .where("id", "=", worktreeId,)
    .executeTakeFirst();

  let dir = existing?.path;
  if (dir === undefined || !dir.startsWith(TMP_ROOT,)) {
    mkdirSync(TMP_ROOT, { recursive: true, },);
    dir = mkdtempSync(join(TMP_ROOT, "agent-check-",),);
    tempDirs.push(dir,);
    await db.updateTable("rsi_agent_worktrees",).set({ path: dir, },).where("id", "=", worktreeId,).execute();
  }

  const baseCheck = {
    command: "bun run test",
    skipped: false,
    advisory: false,
    timedOut: false,
    durationMs: 5,
    output: null,
  };

  const checks = variant === "failed"
    ? [
      { ...baseCheck, name: "typecheck", passed: true, exitCode: 0, },
      {
        ...baseCheck,
        name: "lint - eslint",
        command: "bun run lint",
        passed: false,
        exitCode: 1,
        output: "Authorization: Bearer llra_secretsecret boom",
      },
    ]
    : [
      { ...baseCheck, name: "typecheck", passed: true, exitCode: 0, },
      { ...baseCheck, name: "e2e", passed: false, skipped: true, exitCode: 1, },
      { ...baseCheck, name: "advisory", passed: false, advisory: true, exitCode: 1, output: "red", },
    ];

  const built = buildCheckDigest({
    runId,
    generatedAt,
    worktreeName: "agent-wt",
    branch: "agent/check",
    gitHead: "abc1234",
    gitDirty: false,
    passed: variant === "passed",
    exitCode: variant === "passed" ? 0 : 1,
    summary: variant === "failed"
      ? { total: 2, passed: 1, skipped: 0, advisory: 0, failed: 1, failedGates: ["lint - eslint",], }
      : { total: 3, passed: 1, skipped: 1, advisory: 1, failed: 0, failedGates: [], },
    checks,
  },);

  if (!built.ok) { throw new Error("digest fixture failed",); }
  persistCheckDigest(dir, built.digest,);
  return { dir, digest: built.digest, };
}

describe("GET /agent/check/report digest", () => {
  test("returns the latest digest and selects exact run id and worktree", async () => {
    const { raw, worktreeId, } = await setup();
    await persistDigestFor(worktreeId, "run-1", "2026-12-31T10:00:00.000Z", "passed",);
    await persistDigestFor(worktreeId, "run-2", "2026-12-31T11:00:00.000Z", "failed",);

    const latest = await runGet(raw,);
    expect(latest.status,).toBe(200,);
    const latestBody = await latest.json() as { data: CheckDigest };
    expect(latestBody.data.source.runId,).toBe("run-2",);
    expect(latestBody.data.counts,).toEqual({
      total: 2,
      passed: 1,
      skipped: 0,
      advisory: 0,
      failed: 1,
    },);

    expect(latestBody.data.failedGateIds,).toEqual(["lint - eslint",],);
    expect(latestBody.data.failedGates[0]?.diagnostic,).toContain("[REDACTED]",);
    expect(latestBody.data.failedGates[0]?.diagnostic,).not.toContain("llra_",);

    const first = await runGet(raw, "?runId=run-1",);
    expect(first.status,).toBe(200,);
    const firstBody = await first.json() as { data: CheckDigest };
    expect(firstBody.data.counts,).toEqual({
      total: 3,
      passed: 1,
      skipped: 1,
      advisory: 1,
      failed: 0,
    },);

    expect(firstBody.data.status,).toBe("passed",);

    const byWorktree = await runGet(raw, `?worktreeId=${worktreeId}&runId=run-2`,);
    expect(byWorktree.status,).toBe(200,);
    expect((await byWorktree.json() as { data: CheckDigest }).data.source.runId,).toBe("run-2",);
  });

  test("requires the agent:check scope", async () => {
    const noToken = await runGet(null,);
    expect(noToken.status,).toBe(401,);

    const wrongScope = await setup(AgentTokenScope.Worktree,);
    const forbidden = await runGet(wrongScope.raw,);
    expect(forbidden.status,).toBe(403,);
  });

  test("404s missing/foreign/path-shaped selectors without leaking paths", async () => {
    const owner = await setup();
    const other = await setup();
    const { dir, } = await persistDigestFor(other.worktreeId, "run-foreign", "2026-12-31T12:00:00.000Z", "passed",);

    const missing = await runGet(owner.raw,);
    expect(missing.status,).toBe(404,);
    expect(await missing.text(),).toContain("not found",);

    const foreign = await runGet(owner.raw, `?worktreeId=${other.worktreeId}`,);
    expect(foreign.status,).toBe(404,);
    const foreignText = await foreign.text();
    expect(foreignText,).not.toContain(dir,);
    expect(foreignText,).not.toContain("run-foreign",);

    const pathSelector = await runGet(owner.raw, `?worktree=${encodeURIComponent(dir,)}`,);
    expect(pathSelector.status,).toBe(404,);
    expect(await pathSelector.text(),).not.toContain(dir,);

    const traversal = await runGet(owner.raw, "?runId=..%2F..%2Fetc%2Fpasswd",);
    expect(traversal.status,).toBe(404,);
  });

  test("404s with an explicit corrupt reason for a corrupt spool", async () => {
    const { raw, worktreeId, } = await setup();
    const { dir, } = await persistDigestFor(worktreeId, "run-bad", "2026-12-31T12:00:00.000Z", "passed",);
    writeFileSync(digestSpoolPath(dir,), "{broken", "utf8",);

    const res = await runGet(raw, "?runId=run-bad",);
    expect(res.status,).toBe(404,);
    expect(await res.text(),).toContain("corrupt",);
  });
});
