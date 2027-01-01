/**
 * Achievements Routes tests.
 *
 * Mounts the achievements routes behind a stub auth middleware and exercises
 * definitions CRUD + player-progress over a real test DB. Verifies that a
 * player may only access their own achievement progress (403 for others).
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertUsers, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import { achievementsRoutes, } from "./achievements";
import { achievementsPlayerRoutes, } from "./achievements-player";

const mockDb = {} as any;

describe("achievementsRoutes", () => {
  test("exports function", () => {
    expect(typeof achievementsRoutes,).toBe("function",);
  });

  test("returns Elysia plugin", () => {
    const plugin = achievementsRoutes({ database: mockDb, config: {} as never, },);
    expect(plugin,).toBeDefined();
  });
});

describe("achievements CRUD + progress (auth-gated)", () => {
  let db: Kysely<DB>;
  let userId: string;
  let achievementId: string;

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());
    userId = uid();
    await insertUsers(
      db,
      `user-${userId}`,
      "Achiever",
      { id: userId, role: "solo", status: "active", settings: "{}", } as never,
    );
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  /**
   * @param actingUserId
   */
  function authedApp(actingUserId: string = userId,): Elysia {
    return new Elysia({ name: "test-achievements-auth", },)
      .derive({ as: "scoped", }, (_ctx,) => ({ userId: actingUserId, userRole: "user", }),)
      .use(achievementsRoutes({ database: db, config: {} as never, },),)
      .use(achievementsPlayerRoutes({ database: db, config: {} as never, },),) as any;
  }

  /**
   * @param res
   */
  async function json(res: Response,): Promise<unknown> {
    return res.json() as unknown;
  }

  /**
   * @param body
   */
  function readId(body: unknown,): string {
    if (typeof body === "object" && body !== null && "id" in body && typeof body.id === "string") {
      return body.id;
    }

    throw new Error("response missing string id",);
  }

  async function postJson(path: string, payload: unknown,): Promise<Response> {
    return await authedApp().handle(
      new Request(`http://localhost${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify(payload,),
      },),
    );
  }

  const body = {
    name: "First Blood",
    description: "Defeat your first enemy",
    category: "combat",
    tier: "bronze",
    unlockCondition: { type: "counter", target: "enemies_defeated", count: 1, },
  };

  test("create achievement returns id", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request("http://localhost/api/rpg/achievements", {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify(body,),
      },),
    );

    expect(res.status,).toBe(201,);
    achievementId = readId(await json(res,),);
    expect(achievementId,).toBeString();
  });

  test("get achievement returns it", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/rpg/achievements/${achievementId}`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await json(res,)) as { name?: string };
    expect(body.name,).toBe("First Blood",);
  });

  test("list achievements includes created", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request("http://localhost/api/rpg/achievements?category=combat",),
    );

    expect(res.status,).toBe(200,);
    const body = (await json(res,)) as { achievements?: unknown[] };
    expect(Array.isArray(body.achievements,),).toBe(true,);
    expect(body.achievements!.length,).toBeGreaterThanOrEqual(1,);
  });

  test("update achievement", async () => {
    const app = authedApp();

    const req = new Request(`http://localhost/api/rpg/achievements/${achievementId}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify({ tier: "silver", },),
    },);

    const res = await app.handle(req,);
    expect(res.status,).toBe(200,);
    const body = (await json(res,)) as { tier?: string };
    expect(body.tier,).toBe("silver",);
  });

  test("update progress on own player", async () => {
    const app = authedApp();

    const req = new Request(`http://localhost/api/rpg/achievements/player/${userId}/${achievementId}/progress`, {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify({ progressIncrement: 1, },),
    },);

    const res = await app.handle(req,);
    expect(res.status,).toBe(200,);
    const body = (await json(res,)) as { newProgress?: number; unlocked?: boolean };
    expect(body.newProgress,).toBe(1,);
  });

  test("rejects non-integer progress increment", async () => {
    const res = await postJson(
      `/api/rpg/achievements/player/${userId}/${achievementId}/progress`,
      { progressIncrement: 1.5, },
    );

    expect(res.status,).toBe(422,);
  });

  test("negative progress increment clamps at 0", async () => {
    const createRes = await postJson("/api/rpg/achievements", {
      ...body,
      name: "Clamped Progress",
      unlockCondition: { type: "counter", target: "clamp_wins", count: 5, },
    },);

    expect(createRes.status,).toBe(201,);
    const clampId = readId(await json(createRes,),);

    const first = await postJson(
      `/api/rpg/achievements/player/${userId}/${clampId}/progress`,
      { progressIncrement: 2, },
    );

    expect(first.status,).toBe(200,);
    expect(((await json(first,)) as { newProgress?: number }).newProgress,).toBe(2,);

    const negative = await postJson(
      `/api/rpg/achievements/player/${userId}/${clampId}/progress`,
      { progressIncrement: -10, },
    );

    expect(negative.status,).toBe(200,);
    expect(await json(negative,),).toMatchObject({ oldProgress: 2, newProgress: 0, unlocked: false, },);
  });

  test("create rejects unsupported reward types", async () => {
    const res = await postJson("/api/rpg/achievements", {
      ...body,
      name: "Unsupported Reward",
      rewards: [{ type: "experience", value: 100, description: "+100 XP", },],
    },);

    expect(res.status,).toBe(422,);
  });

  test("update rejects unsupported reward types", async () => {
    const res = await authedApp().handle(
      new Request(`http://localhost/api/rpg/achievements/${achievementId}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ rewards: [{ type: "item", value: "sword", description: "Sword", },], },),
      },),
    );

    expect(res.status,).toBe(422,);
  });

  test("story_points reward is accepted and applied on claim", async () => {
    const createRes = await postJson("/api/rpg/achievements", {
      ...body,
      name: "Story Points Reward",
      rewards: [{ type: "story_points", value: 5, description: "+5 SP", },],
    },);

    expect(createRes.status,).toBe(201,);
    const rewardId = readId(await json(createRes,),);

    const unlockRes = await postJson(
      `/api/rpg/achievements/player/${userId}/${rewardId}/progress`,
      { progressIncrement: 1, },
    );

    expect(unlockRes.status,).toBe(200,);

    const claimRes = await postJson(
      `/api/rpg/achievements/player/${userId}/${rewardId}/claim`,
      {},
    );

    expect(claimRes.status,).toBe(200,);
    expect(((await json(claimRes,)) as { rewards?: unknown[] }).rewards,).toEqual([
      { type: "story_points", value: 5, description: "+5 SP", },
    ],);

    const ledger = await db
      .selectFrom("actor_story_points",)
      .select(["balance",],)
      .where("actor_id", "=", userId,)
      .where("world_id", "is", null,)
      .executeTakeFirst();

    expect(ledger?.balance,).toBe(5,);
  });

  test("update unknown achievement returns 404", async () => {
    const res = await authedApp().handle(
      new Request(`http://localhost/api/rpg/achievements/${uid()}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ name: "Missing", },),
      },),
    );

    expect(res.status,).toBe(404,);
  });

  test("get own player progress list", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/rpg/achievements/player/${userId}`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await json(res,)) as { progress?: unknown[] };
    expect(Array.isArray(body.progress,),).toBe(true,);
    expect(body.progress!.length,).toBeGreaterThanOrEqual(1,);
  });

  test("rejects non-owner player access with 403", async () => {
    const otherUserId = uid();
    const app = authedApp(otherUserId,);
    const res = await app.handle(
      new Request(`http://localhost/api/rpg/achievements/player/${userId}`,),
    );

    expect(res.status,).toBe(403,);
  });

  test("delete achievement", async () => {
    const app = authedApp();
    const res = await app.handle(
      new Request(`http://localhost/api/rpg/achievements/${achievementId}`, { method: "DELETE", },),
    );

    expect(res.status,).toBe(200,);

    const afterRes = await app.handle(
      new Request(`http://localhost/api/rpg/achievements/${achievementId}`,),
    );

    expect(afterRes.status,).toBe(404,);
  });
});

describe("player routes — service failure surfaces generic 500", () => {
  /**
   * App wired to a non-database: every service call throws inside the
   * route try block, so each catch maps it to the generic 500 envelope.
   * @param actingUserId authenticated caller, also the player
   */
  function brokenApp(actingUserId: string,): Elysia {
    return new Elysia({ name: "test-achievements-broken", },)
      .derive({ as: "scoped", }, (_ctx,) => ({ userId: actingUserId, userRole: "user", }),)
      .use(achievementsPlayerRoutes({ database: {} as never, config: {} as never, },),) as unknown as Elysia;
  }

  test("list failure → 500 without leaking internals", async () => {
    const playerId = uid();
    const res = await brokenApp(playerId,).handle(
      new Request(`http://localhost/api/rpg/achievements/player/${playerId}`,),
    );

    expect(res.status,).toBe(500,);
  });

  test("stats failure → 500 without leaking internals", async () => {
    const playerId = uid();
    const res = await brokenApp(playerId,).handle(
      new Request(`http://localhost/api/rpg/achievements/player/${playerId}/stats`,),
    );

    expect(res.status,).toBe(500,);
  });

  test("single-progress failure → 500 without leaking internals", async () => {
    const playerId = uid();
    const res = await brokenApp(playerId,).handle(
      new Request(`http://localhost/api/rpg/achievements/player/${playerId}/some-achievement`,),
    );

    expect(res.status,).toBe(500,);
  });
});
