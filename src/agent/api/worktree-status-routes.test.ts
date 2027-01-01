// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, writeFileSync, } from "node:fs";
import { tmpdir, } from "node:os";
import { join, } from "node:path";
import { AgentTokenScope, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createRateLimiter, } from "../../middleware/rate-limit";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { mintAgentToken, } from "./auth";
import { agentApiRoutes, } from "./router";
import { type WorktreeStatusOptions, } from "./worktree-status";
import { worktreeStatusRoutes, } from "./worktree-status-routes";
import type { ReadOnlyGit, } from "./worktree-status-types";

const PREFIX = "/api/v1";
let fixture: TestDb;
let db: Kysely<DB>;
const scratch: string[] = [];

beforeEach(async () => {
  createLogger({ level: "error", },);
  fixture = await createTestDb();
  db = fixture.db;
},);

afterEach(async () => {
  await destroyTestDb(fixture,);
  for (const dir of scratch.splice(0,)) {
    rmSync(dir, { recursive: true, force: true, },);
  }
},);

async function tokenWith(scope: AgentTokenScope,): Promise<string> {
  const { raw, hash, expiresAt, } = mintAgentToken();
  await db.insertInto("agent_tokens",).values({
    id: crypto.randomUUID(),
    token_hash: hash,
    scope,
    expires_at: expiresAt,
  },).execute();

  return raw;
}

interface Fixture {
  root: string;
  feature: string;
  slots: string;
}

function makeFixture(): Fixture {
  const root = realpathSync(mkdtempSync(join(tmpdir(), "wt-routes-",),),);
  scratch.push(root,);
  const feature = join(root, "tree", "feature-1",);
  const slots = join(root, "slots",);
  mkdirSync(join(root, ".git",), { recursive: true, },);
  mkdirSync(join(feature, ".git",), { recursive: true, },);
  mkdirSync(slots, { recursive: true, },);
  return { root, feature, slots, };
}

function fakeGit(root: string, feature: string, status = "", counts = "0\t0\n",): ReadOnlyGit {
  return async (cwd, args,) => {
    if (args[0] === "worktree" && args[1] === "list") {
      return {
        code: 0,
        stdout: `worktree ${root}\nHEAD ${"a".repeat(40,)}\nbranch refs/heads/dev\n\nworktree ${feature}\nHEAD ${
          "b".repeat(40,)
        }\nbranch refs/heads/feature-1\n`,
        stderr: "",
      };
    }

    if (args[0] === "status") { return { code: 0, stdout: cwd === feature ? status : "", stderr: "", }; }
    if (args[0] === "rev-list") { return { code: 0, stdout: cwd === feature ? counts : "0\t0\n", stderr: "", }; }
    if (args[0] === "rev-parse" && args[1] === "--git-dir") {
      return { code: 0, stdout: `${join(cwd, ".git",)}\n`, stderr: "", };
    }

    return { code: 1, stdout: "", stderr: "unexpected", };
  };
}

function makeApp(
  fixture: Fixture,
  overrides: Partial<WorktreeStatusOptions> = {},
  git: ReadOnlyGit = fakeGit(fixture.root, fixture.feature,),
) {
  return new Elysia({ name: `test-wt-status-${crypto.randomUUID()}`, },).use(worktreeStatusRoutes({
    database: db,
    repoRoot: fixture.root,
    perTokenLimiter: createRateLimiter({ windowMs: 60_000, maxRequests: 100, },),
    globalLimiter: createRateLimiter({ windowMs: 60_000, maxRequests: 100, },),
    worktreeStatus: {
      repoRoot: fixture.root,
      git,
      gpgProbe: () => ({ state: "warm" as const, }),
      isPidAlive: () => true,
      admission: { inUse: 0, ceiling: null, },
      checkSlotDir: fixture.slots,
      availableMemMb: 8_192,
      activeAgentWorktrees: 0,
      now: () => Date.parse("2026-12-31T12:00:00.000Z",),
      ...overrides,
    },
  }, PREFIX,),);
}

async function get(
  app: Elysia,
  path: string,
  token: string | null = null,
): Promise<Response> {
  const headers: Record<string, string> = token === null ? {} : { authorization: `Bearer ${token}`, };
  return app.handle(new Request(`http://localhost${PREFIX}${path}`, { headers, },),);
}

describe("worktree status routes", () => {
  test("requires authentication and agent:worktree scope", async () => {
    const fixture = makeFixture();
    const app = makeApp(fixture,);
    expect((await get(app, "/agent/worktrees/status",)).status,).toBe(401,);
    expect((await get(app, "/agent/worktrees/preflight",)).status,).toBe(401,);

    const commitToken = await tokenWith(AgentTokenScope.Commit,);
    expect((await get(app, "/agent/worktrees/status", commitToken,)).status,).toBe(403,);
    expect((await get(app, "/agent/worktrees/preflight", commitToken,)).status,).toBe(403,);

    const worktreeToken = await tokenWith(AgentTokenScope.Worktree,);
    const response = await get(app, "/agent/worktrees/status", worktreeToken,);
    expect(response.status,).toBe(200,);
    const body = await response.json() as { data: { repoRoot: string; worktrees: { name: string; state: string }[] } };
    expect(body.data.repoRoot,).toBe(fixture.root,);
    expect(body.data.worktrees.find((item,) => item.name === "feature-1")?.state,).toBe("ready",);
  });

  test("status filters, rejects traversal/malformed ids and unknown/foreign targets", async () => {
    const fixture = makeFixture();
    const outside = realpathSync(mkdtempSync(join(tmpdir(), "wt-routes-outside-",),),);
    scratch.push(outside,);
    const app = makeApp(fixture,);
    const token = await tokenWith(AgentTokenScope.Worktree,);

    const filtered = await get(app, "/agent/worktrees/status?worktree=feature-1", token,);
    expect(filtered.status,).toBe(200,);
    const filteredBody = await filtered.json() as { data: { worktrees: { name: string }[] } };
    expect(filteredBody.data.worktrees.map((item,) => item.name),).toEqual(["feature-1",],);

    const traversal = await get(app, "/agent/worktrees/status?worktree=..%2Fescape", token,);
    expect(traversal.status,).toBe(400,);
    expect(await traversal.json(),).toMatchObject({ error: "invalid worktree identifier", },);

    const missing = await get(app, "/agent/worktrees/status?worktree=missing", token,);
    expect(missing.status,).toBe(404,);
    expect(await missing.json(),).toMatchObject({ error: "unknown or foreign worktree", },);

    const foreign = await get(
      app,
      `/agent/worktrees/status?worktree=${encodeURIComponent(join(outside, "elsewhere",),)}`,
      token,
    );

    expect(foreign.status,).toBe(404,);
  });

  test("preflight returns typed ready/refusal decisions and validates query", async () => {
    const fixture = makeFixture();
    const token = await tokenWith(AgentTokenScope.Worktree,);
    const cleanApp = makeApp(fixture,);

    const okResponse = await get(cleanApp, "/agent/worktrees/preflight?worktree=feature-1", token,);
    expect(okResponse.status,).toBe(200,);
    expect(await okResponse.json(),).toMatchObject({
      data: {
        ok: true,
        state: "ready",
        action: "finalize",
        target: { kind: "worktree", name: "feature-1", },
      },
    },);

    const dirtyApp = makeApp(
      fixture,
      {},
      fakeGit(fixture.root, fixture.feature, " M a.txt\n", "0\t0\n",),
    );

    const dirtyResponse = await get(dirtyApp, "/agent/worktrees/preflight?worktree=feature-1", token,);
    expect(dirtyResponse.status,).toBe(200,);
    const dirtyBody = await dirtyResponse.json() as {
      data: { ok: boolean; state: string; blockers: { state: string; message: string }[] };
    };

    expect(dirtyBody.data.ok,).toBe(false,);
    expect(dirtyBody.data.state,).toBe("dirty",);
    expect(dirtyBody.data.blockers[0],).toEqual({
      state: "dirty",
      message: "worktree has 1 uncommitted change(s)",
    },);

    expect(
      (await get(cleanApp, "/agent/worktrees/preflight?worktree=feature-1&action=merge", token,)).status,
    ).toBe(400,);

    expect(
      (await get(cleanApp, "/agent/worktrees/preflight?worktree=feature-1&action=spawn", token,)).status,
    ).toBe(400,);

    expect(
      (await get(cleanApp, "/agent/worktrees/preflight?action=finalize", token,)).status,
    ).toBe(400,);

    const spawnCollision = await get(cleanApp, "/agent/worktrees/preflight?branch=feature-1", token,);
    expect(spawnCollision.status,).toBe(200,);
    expect(await spawnCollision.json(),).toMatchObject({
      data: { ok: false, state: "branch-in-use", action: "spawn", },
    },);

    const spawnOk = await get(
      cleanApp,
      "/agent/worktrees/preflight?branch=new-x&action=spawn&base=dev",
      token,
    );

    expect(spawnOk.status,).toBe(200,);
    expect(await spawnOk.json(),).toMatchObject({
      data: { ok: true, state: "ready", action: "spawn", target: { kind: "spawn", branch: "new-x", }, },
    },);
  });

  test("active finalize conflict is reported and refused through the route", async () => {
    const fixture = makeFixture();
    writeFileSync(join(fixture.root, ".worktree-finalize.lock",), "12345\n",);
    const app = makeApp(fixture, { isPidAlive: () => true, },);
    const token = await tokenWith(AgentTokenScope.Worktree,);
    const status = await get(app, "/agent/worktrees/status?worktree=feature-1", token,);
    expect(status.status,).toBe(200,);
    expect(await status.json(),).toMatchObject({
      data: {
        activeFinalize: { pid: 12345, held: true, },
        worktrees: [{ name: "feature-1", state: "active-finalize", },],
      },
    },);

    const preflight = await get(app, "/agent/worktrees/preflight?worktree=feature-1", token,);
    const body = await preflight.json() as {
      data: { ok: boolean; state: string; blockers: { state: string }[] };
    };

    expect(body.data.ok,).toBe(false,);
    expect(body.data.state,).toBe("active-finalize",);
    expect(body.data.blockers[0]?.state,).toBe("active-finalize",);
  });

  test("agent router mounts the status route behind auth", async () => {
    const fixture = makeFixture();
    const app = new Elysia({ name: `test-agent-router-${crypto.randomUUID()}`, },).use(
      agentApiRoutes({
        database: db,
        repoRoot: fixture.root,
        perTokenLimiter: createRateLimiter({ windowMs: 60_000, maxRequests: 100, },),
        globalLimiter: createRateLimiter({ windowMs: 60_000, maxRequests: 100, },),
      }, PREFIX,),
    );

    const response = await get(app, "/agent/worktrees/status",);
    expect(response.status,).toBe(401,);
  });
});
