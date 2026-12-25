// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Task create/list/update over the shared ticket markdown + agent_actions
 * ownership records. Per-test in-repo temp dir and in-memory DB keep --isolate
 * and parallel runs safe; no git issues, no real filesystem outside .tmp.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { mkdir, mkdtemp, readdir, readFile, rm, } from "node:fs/promises";
import { join, resolve, } from "node:path";
import { AgentTokenScope, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createRateLimiter, type RateLimiter, } from "../../middleware/rate-limit";
import { createTestDb, destroyTestDb, type TestDb, } from "../../test-utils/create-test-db";
import { mintAgentToken, } from "./auth";
import { tasksRoutes, } from "./tasks";
import { filedBy, OPEN_ACTION, } from "./tickets-helpers";

const PREFIX = "/api/v1";
type Op = "create" | "list" | "update";
let fixture: TestDb;
let db: Kysely<DB>;
let ticketsDir: string;

beforeEach(async () => {
  createLogger({ level: "error", },);
  fixture = await createTestDb();
  db = fixture.db;
  const scratch = resolve(import.meta.dir, "../../../.tmp",);
  await mkdir(scratch, { recursive: true, },);
  ticketsDir = await mkdtemp(join(scratch, "llra-agent-tasks-",),);
},);

afterEach(async () => {
  await rm(ticketsDir, { recursive: true, force: true, },);
  await destroyTestDb(fixture,);
},);

async function insertToken(scope: AgentTokenScope,): Promise<{ raw: string; id: string }> {
  const id = crypto.randomUUID();
  const { raw, hash, expiresAt, } = mintAgentToken();
  await db.insertInto("agent_tokens",).values({
    id,
    token_hash: hash,
    scope,
    expires_at: expiresAt,
  },).execute();

  return { raw, id, };
}

function makeApp(limiters: {
  perTokenLimiter?: RateLimiter;
  globalLimiter?: RateLimiter;
} = {},): Elysia {
  return new Elysia({ name: `test-agent-tasks-${crypto.randomUUID()}`, },).use(tasksRoutes({
    database: db,
    ticketsDir,
    perTokenLimiter: limiters.perTokenLimiter ??
      createRateLimiter({ windowMs: 60_000, maxRequests: 100, },),
    globalLimiter: limiters.globalLimiter ??
      createRateLimiter({ windowMs: 60_000, maxRequests: 100, },),
  }, PREFIX,),);
}

function post(app: Elysia, op: Op, body: object, raw?: string,) {
  return app.handle(
    new Request(`http://localhost${PREFIX}/agent/tasks/${op}`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        ...(raw === undefined ? {} : { authorization: `Bearer ${raw}`, }),
      },
      body: JSON.stringify(body,),
    },),
  );
}

/** 5/5 briefing: summary, criteria, context ref, implementation and gotchas. */
function briefing(slug: string, status = "Not Started",): string {
  return `# TASK: ${slug}

**Summary:** A concise statement of the work.

**Status:** ${status}

**Context:** See src/agent/api/tasks.ts and epic-recursive-self-improvement.

**Acceptance Criteria:**
- [ ] Returns at least 3 results within 500ms.

**Implementation:** Use the shared helper.

**Notes / Verification:** Run bun test on the new suite.
`;
}

const slug = "TASK-agent-task-lane";

describe("POST /agent/tasks guards", () => {
  for (const op of ["create", "list", "update",] as const) {
    const body = op === "create"
      ? { slug, markdown: briefing(slug,), }
      : op === "list"
      ? {}
      : { slug, status: "In Progress", };

    test(`${op}: missing token is 401 and off-scope token is 403`, async () => {
      expect((await post(makeApp(), op, body,)).status,).toBe(401,);
      const wrong = await insertToken(AgentTokenScope.Worktree,);
      expect((await post(makeApp(), op, body, wrong.raw,)).status,).toBe(403,);
    });
  }
});

describe("task create/list", () => {
  test("low-score briefing is 409 unless force=true", async () => {
    const { raw, } = await insertToken(AgentTokenScope.Tickets,);
    const weak = "# TASK: not-actionable\n\n**Status:** Not Started\n";
    const res = await post(makeApp(), "create", { slug, markdown: weak, }, raw,);
    expect(res.status,).toBe(409,);
    const body = await res.json() as { data: { score: number; suggestions: string[] } };
    expect(body.data.score,).toBeLessThan(3,);
    expect(body.data.suggestions.length,).toBeGreaterThan(0,);
    expect(await readdir(ticketsDir,),).toEqual([],);

    expect(
      (await post(makeApp(), "create", {
        slug,
        markdown: weak,
        force: true,
      }, raw,)).status,
    ).toBe(201,);
  });

  test("valid briefing writes the ticket and reuses the ticket ownership row", async () => {
    const token = await insertToken(AgentTokenScope.Tickets,);
    const res = await post(makeApp(), "create", {
      slug,
      markdown: briefing(slug,),
    }, token.raw,);

    expect(res.status,).toBe(201,);
    expect(await readdir(ticketsDir,),).toEqual([`${slug}.md`,],);
    expect(await filedBy(db, slug, token.id,),).toBe(true,);

    const audit = await db.selectFrom("agent_actions",).select("action",)
      .where("action", "=", OPEN_ACTION,).execute();

    expect(audit.length,).toBe(1,);

    const list = await post(makeApp(), "list", {}, token.raw,);
    expect(list.status,).toBe(200,);
    const data = (await list.json() as {
      data: { tasks: Array<{ slug: string; status: string }>; total: number };
    }).data;

    expect(data.tasks,).toEqual([{ slug, status: "Not Started", },],);
    expect(data.total,).toBe(1,);
  });

  test("duplicate slug is 409", async () => {
    const { raw, } = await insertToken(AgentTokenScope.Tickets,);
    const app = makeApp();
    expect((await post(app, "create", { slug, markdown: briefing(slug,), }, raw,)).status,)
      .toBe(201,);

    expect((await post(app, "create", { slug, markdown: briefing(slug,), }, raw,)).status,)
      .toBe(409,);
  });
});

describe("task update", () => {
  test("status vocabulary is enforced and valid transitions land in markdown", async () => {
    const { raw, } = await insertToken(AgentTokenScope.Tickets,);
    const app = makeApp();
    await post(app, "create", { slug, markdown: briefing(slug,), }, raw,);

    const invalid = await post(app, "update", { slug, status: "Almost Done", }, raw,);
    expect(invalid.status,).toBe(400,);
    const allowed = (await invalid.json() as { data: { allowed: string[] } }).data.allowed;
    expect(allowed,).toContain("In Progress",);
    expect(allowed,).not.toContain("Almost Done",);

    const res = await post(app, "update", { slug, status: "In Progress", }, raw,);
    expect(res.status,).toBe(200,);
    expect(await readFile(join(ticketsDir, `${slug}.md`,), "utf8",),).toContain("**Status:** In Progress",);
  });

  test("non-owner cannot update", async () => {
    const owner = await insertToken(AgentTokenScope.Tickets,);
    await post(makeApp(), "create", { slug, markdown: briefing(slug,), }, owner.raw,);
    const stranger = await insertToken(AgentTokenScope.Tickets,);
    const res = await post(makeApp(), "update", { slug, status: "In Progress", }, stranger.raw,);
    expect(res.status,).toBe(403,);
  });

  test("Done requires a resolution and linked reference, then reuses closeMarkdown", async () => {
    const { raw, } = await insertToken(AgentTokenScope.Tickets,);
    const app = makeApp();
    await post(app, "create", { slug, markdown: briefing(slug,), }, raw,);
    expect(
      (await post(app, "update", {
        slug,
        status: "Done",
        resolution: "shipped",
      }, raw,)).status,
    ).toBe(400,);

    const res = await post(app, "update", {
      slug,
      status: "Done",
      resolution: "shipped",
      reference: "abcdef1",
    }, raw,);

    expect(res.status,).toBe(200,);
    const text = await readFile(join(ticketsDir, `${slug}.md`,), "utf8",);
    expect(text,).toContain("**Status:** Done",);
    expect(text,).toContain("**Linked reference:** abcdef1",);
  });

  test("per-token and global budgets apply to task routes", async () => {
    const { raw, } = await insertToken(AgentTokenScope.Tickets,);
    const limited = createRateLimiter({ windowMs: 60_000, maxRequests: 1, },);
    const app = makeApp({ perTokenLimiter: limited, globalLimiter: limited, },);
    expect((await post(app, "list", {}, raw,)).status,).toBe(200,);
    expect((await post(app, "list", {}, raw,)).status,).toBe(429,);
  });
});
