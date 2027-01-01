// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Slice U8 — suggest endpoint. Leak tests are release-blocking (plan B §9).

import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, beforeEach, describe, expect, mock, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { AssetLinkEntity, AssetType, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import * as realLogger from "../../logger";
import { parseDsl, } from "../../search/dsl";
import { buildInsertText, clearSuggestCache, suggestRateLimiter, } from "../../search/suggest";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertAssetLinks,
  insertAssets,
  insertAssetShares,
  insertAssetTags,
  insertChatParticipants,
  insertChats,
  insertUsers,
} from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";

// ── Logger recorder ────────────────────────────────────────
// `mock.module` must run before the route module is evaluated, so the route is
// loaded through `await import()` below — this test intentionally exercises
// the module-loading boundary. The mock delegates to the real logger and only
// records log-level calls, so it stays safe for any other importer.
const loggerCalls: string[] = [];
const LOG_METHODS: Record<string, true> = {
  trace: true,
  debug: true,
  info: true,
  warn: true,
  error: true,
  fatal: true,
};

function recording(target: object,): object {
  return new Proxy(target, {
    get(inner, prop, receiver,) {
      const value = Reflect.get(inner, prop, receiver,);
      if (typeof value !== "function") { return value; }
      return (...args: unknown[]) => {
        if (typeof prop === "string" && LOG_METHODS[prop] === true) { loggerCalls.push(prop,); }
        const result: unknown = value.apply(inner, args,);
        return prop === "child" ? recording(result as object,) : result;
      };
    },
  },);
}

// Captured BEFORE the mock: the namespace binding goes live once mock.module runs.
const realGetLogger = realLogger.getLogger;

mock.module("../../logger", () => ({
  ...realLogger,
  getLogger: () => recording(realGetLogger(),),
}),);

const { omniSearchRoutes, } = await import("./index");

const BASE = "http://localhost";

interface SuggestItem {
  text: string;
  kind: string;
  surface: string;
  insertText: string;
}

interface SuggestBody {
  suggestions: SuggestItem[];
}

let db: Kysely<DB>;
let sqlite: Database;
let userA: string;
let userB: string;

function app(user: string | null, role = "user", dbOverride: Kysely<DB> = db,): Elysia {
  return new Elysia({ name: `test-omni-suggest-${uid()}`, },)
    .derive(() => ({ userId: user, userRole: role, }))
    .use(omniSearchRoutes({ database: dbOverride, },),) as unknown as Elysia;
}

function failingSelectFrom(table: string,): Kysely<DB> {
  return new Proxy(db, {
    get(target, prop, receiver,) {
      if (prop === "selectFrom") {
        const selectFrom = target.selectFrom.bind(target,) as (name: string,) => unknown;
        return (name: string,) => {
          if (name === table) { throw new Error(`simulated ${table} failure`,); }
          return selectFrom(name,);
        };
      }

      const value = Reflect.get(target, prop, receiver,);
      return typeof value === "function" ? value.bind(target,) : value;
    },
  },);
}

function get(route: Elysia, path: string,) {
  const handle = (route as unknown as { handle: (r: Request,) => Promise<Response> }).handle;
  return handle(new Request(`${BASE}${path}`,),);
}

function suggestPath(q: string, field: string, extra = "",): string {
  return `/api/search/suggest?q=${encodeURIComponent(q,)}&field=${encodeURIComponent(field,)}${extra}`;
}

async function texts(route: Elysia, path: string,): Promise<string[]> {
  const res = await get(route, path,);
  expect(res.status,).toBe(200,);
  // Response shape is fixed by OmniSuggestResponse; the cast names that contract.
  const body = (await res.json()) as SuggestBody;
  return body.suggestions.map((item,) => item.text);
}

beforeAll(async () => {
  realLogger.createLogger({ level: "error", },);
  ({ db, sqlite, } = await createTestDb());

  userA = uid();
  userB = uid();
  await insertUsers(db, `u-${userA}`, "User A", { id: userA, } as never,);
  await insertUsers(db, `u-${userB}`, "User B", { id: userB, } as never,);
  await insertActors(db, "User A Actor", {
    id: userA,
    actor_type: "user",
    user_id: userA,
    owner_id: userA,
  } as never,);

  await insertActors(db, "User B Actor", {
    id: userB,
    actor_type: "user",
    user_id: userB,
    owner_id: userB,
  } as never,);

  // Chats — A participates in one, B in another.
  const chatA = uid();
  await insertChats(db, "Tavern Tales", userA, { id: chatA, mode: "story", } as never,);
  await insertChatParticipants(db, chatA, userA, {},);
  const chatB = uid();
  await insertChats(db, "Tavern Annex", userB, { id: chatB, mode: "story", } as never,);
  await insertChatParticipants(db, chatB, userB, {},);

  // Actors — owner-null names are visible to everyone, owned ones are not.
  await insertActors(db, "bark", { id: uid(), actor_type: "character", } as never,);
  await insertActors(db, "barkeep", { id: uid(), actor_type: "character", } as never,);
  await insertActors(db, "zzbark", { id: uid(), actor_type: "character", } as never,);
  await insertActors(db, "Aria", { id: uid(), actor_type: "character", owner_id: userA, } as never,);
  await insertActors(db, "Borin", { id: uid(), actor_type: "character", owner_id: userB, } as never,);
  const publicCharacterId = uid();
  await insertActors(db, "Public Hero", {
    id: publicCharacterId,
    actor_type: "character",
    visibility: "public",
  } as never,);

  // Assets — private per owner, one public, one shared-to-A, one gallery-inherited.
  await insertAssets(db, userA, "alpha-map.png", "image/png", AssetType.Image, 10, "/a.png", {
    id: uid(),
    visibility: "private",
  } as never,);

  await insertAssets(db, userB, "beta-secret.png", "image/png", AssetType.Image, 10, "/b.png", {
    id: uid(),
    visibility: "private",
  } as never,);

  await insertAssets(db, userB, "gamma-public.png", "image/png", AssetType.Image, 10, "/g.png", {
    id: uid(),
    visibility: "public",
  } as never,);

  const sharedId = uid();
  await insertAssets(db, userB, "delta-shared.png", "image/png", AssetType.Image, 10, "/d.png", {
    id: sharedId,
    visibility: "shared",
  } as never,);

  await insertAssetShares(db, sharedId, userA, userB, {},);
  const inheritedId = uid();
  await insertAssets(db, userB, "epsilon-avatar.png", "image/png", AssetType.Image, 10, "/e.png", {
    id: inheritedId,
    visibility: "private",
  } as never,);

  await insertAssetLinks(db, inheritedId, AssetLinkEntity.Actor, publicCharacterId, {},);
  await insertAssets(db, userA, "100%_done.png", "image/png", AssetType.Image, 10, "/p.png", {
    id: uid(),
    visibility: "private",
  } as never,);

  await insertAssets(db, userA, "100Xdone.png", "image/png", AssetType.Image, 10, "/x.png", {
    id: uid(),
    visibility: "private",
  } as never,);

  // Tags — one global, one user-scoped per owner.
  const taggedAsset = uid();
  await insertAssets(db, userA, "tagged.png", "image/png", AssetType.Image, 10, "/t.png", {
    id: taggedAsset,
    visibility: "private",
  } as never,);

  await insertAssetTags(db, taggedAsset, "tavern", { scope: "global", },);
  await insertAssetTags(db, taggedAsset, "asecret", { scope: "user", owner_id: userA, },);
  await insertAssetTags(db, taggedAsset, "bsecret", { scope: "user", owner_id: userB, },);
},);

afterAll(async () => {
  await db.destroy();
  sqlite.close();
},);

beforeEach(() => {
  clearSuggestCache();
  suggestRateLimiter.clear();
  loggerCalls.length = 0;
},);

describe("GET /api/search/suggest — visibility (plan B §9.1–9.4)", () => {
  test("private asset of B is never suggested to A; own, public, shared and inherited are", async () => {
    const route = app(userA,);
    expect(await texts(route, suggestPath("al", "filename", "&surface=assets",),),).toEqual(["alpha-map.png",],);
    expect(await texts(route, suggestPath("be", "filename",),),).toEqual([],);
    expect(await texts(route, suggestPath("ga", "filename",),),).toEqual(["gamma-public.png",],);
    expect(await texts(route, suggestPath("de", "filename",),),).toEqual(["delta-shared.png",],);
    expect(await texts(route, suggestPath("ep", "filename",),),).toEqual(["epsilon-avatar.png",],);
  });

  test("B sees their own private asset and not A's", async () => {
    const route = app(userB,);
    expect(await texts(route, suggestPath("be", "filename",),),).toEqual(["beta-secret.png",],);
    expect(await texts(route, suggestPath("al", "filename",),),).toEqual([],);
  });

  test("admin parity exists for assets only (admin.character)", async () => {
    const names = await texts(app(userA, "admin",), suggestPath("be", "filename",),);
    expect(names,).toContain("beta-secret.png",);
  });

  test("chat A does not participate in is never suggested", async () => {
    const forA = await texts(app(userA,), suggestPath("ta", "in-chat",),);
    expect(forA,).toEqual(["Tavern Tales",],);

    const forB = await texts(app(userB,), suggestPath("ta", "in-chat",),);
    expect(forB,).toEqual(["Tavern Annex",],);
  });

  test("actor owned by B is never suggested to A; owner-null and own are", async () => {
    const route = app(userA,);
    expect(await texts(route, suggestPath("bo", "name", "&surface=characters",),),).toEqual([],);
    expect(await texts(route, suggestPath("ba", "name",),),).toContain("bark",);
    expect(await texts(route, suggestPath("ar", "name",),),).toContain("Aria",);

    const forB = await texts(app(userB,), suggestPath("bo", "name",),);
    expect(forB,).toEqual(["Borin",],);
  });

  test("admin gets no see-all on characters or chats", async () => {
    const admin = app(userA, "admin",);
    expect(await texts(admin, suggestPath("bo", "name",),),).toEqual([],);
    expect(await texts(admin, suggestPath("ta", "in-chat",),),).toEqual(["Tavern Tales",],);
  });

  test("B's user-scoped tag is never suggested to A; global tags are", async () => {
    const forA = await texts(app(userA,), suggestPath("se", "tag",),);
    expect(forA,).toContain("asecret",);
    expect(forA,).not.toContain("bsecret",);

    const forB = await texts(app(userB,), suggestPath("se", "tag",),);
    expect(forB,).toContain("bsecret",);
    expect(forB,).not.toContain("asecret",);

    expect(await texts(app(userA,), suggestPath("tav", "tag",),),).toContain("tavern",);
    expect(await texts(app(userB,), suggestPath("tav", "tag",),),).toContain("tavern",);
  });

  test("messages are not a suggestion source", async () => {
    expect(await texts(app(userA,), suggestPath("model", "model",),),).toEqual([],);
    expect(await texts(app(userA,), suggestPath("ta", "in-chat", "&surface=assets",),),).toEqual([],);
  });
});

describe("GET /api/search/suggest — cache, ranking, limits (plan B §9.5–9.6)", () => {
  test("cache is isolated per user for the same prefix", async () => {
    const first = await texts(app(userA,), suggestPath("bo", "name",),);
    expect(first,).toEqual([],);

    const second = await texts(app(userB,), suggestPath("bo", "name",),);
    expect(second,).toEqual(["Borin",],);

    const again = await texts(app(userA,), suggestPath("bo", "name",),);
    expect(again,).toEqual([],);
  });

  test("exact > prefix > substring and limit is respected", async () => {
    const ranked = await texts(app(userA,), suggestPath("bark", "name",),);
    expect(ranked,).toEqual(["bark", "barkeep", "zzbark",],);

    const capped = await texts(app(userA,), suggestPath("bark", "name", "&limit=2",),);
    expect(capped,).toEqual(["bark", "barkeep",],);
  });

  test("under two characters does no DB work", async () => {
    const broken = app(userA, "user", failingSelectFrom("assets",),);
    expect(await texts(broken, suggestPath("a", "filename",),),).toEqual([],);
  });

  test("LIKE metacharacters are matched literally", async () => {
    const names = await texts(app(userA,), suggestPath("100%", "filename",),);
    expect(names,).toEqual(["100%_done.png",],);
  });
});

describe("GET /api/search/suggest — failsoft and no logging (plan B §9.7, OD-11)", () => {
  test("a failing source yields an empty list, not a 500, and logs nothing", async () => {
    const ok = await get(app(userA,), suggestPath("al", "filename",),);
    expect(ok.status,).toBe(200,);

    const failed = await get(app(userA, "user", failingSelectFrom("assets",),), suggestPath("ep", "filename",),);
    expect(failed.status,).toBe(200,);
    const failedBody = (await failed.json()) as SuggestBody;
    expect(failedBody.suggestions,).toEqual([],);
    expect(loggerCalls,).toEqual([],);
  });

  test("suggest logs nothing while /search does (recorder control)", async () => {
    await get(app(userA,), "/api/search?q=tavern",);
    expect(loggerCalls.length,).toBeGreaterThan(0,);

    loggerCalls.length = 0;
    await get(app(userA,), suggestPath("al", "filename",),);
    await get(app(userA,), suggestPath("zz", "filename",),);
    expect(loggerCalls,).toEqual([],);
  });
});

describe("GET /api/search/suggest — rate limit (plan B §9.8)", () => {
  test("121st request in the window is 429 with Retry-After; /search is unaffected", async () => {
    const limited = uid();
    await insertUsers(db, `u-${limited}`, "Limited", { id: limited, } as never,);
    const route = app(limited,);

    for (let i = 0; i < 120; i += 1) {
      const res = await get(route, suggestPath("a", "filename",),);
      expect(res.status,).toBe(200,);
    }

    const blocked = await get(route, suggestPath("a", "filename",),);
    expect(blocked.status,).toBe(429,);
    expect(blocked.headers.get("retry-after",),).not.toBeNull();

    const search = await get(route, "/api/search?q=tavern",);
    expect(search.status,).toBe(200,);
  });
});

describe("GET /api/search/suggest — malformed params (plan B §9.9)", () => {
  test("unknown field, unknown surface, bad limit and long q are 400", async () => {
    const route = app(userA,);
    const paths = [
      suggestPath("al", "not-a-field",),
      "/api/search/suggest?q=al",
      suggestPath("al", "filename", "&surface=nope",),
      suggestPath("al", "filename", "&limit=16",),
      suggestPath("al", "filename", "&limit=0",),
      suggestPath("x".repeat(101,), "filename",),
    ];

    for (const path of paths) {
      const res = await get(route, path,);
      expect(res.status,).toBe(400,);
    }
  });

  test("unauthenticated is 401", async () => {
    const res = await get(app(null,), suggestPath("al", "filename",),);
    expect(res.status,).toBe(401,);
  });

  test("insertText carries the full field:value token", async () => {
    const res = await get(app(userA,), suggestPath("ta", "in-chat",),);
    const body = (await res.json()) as SuggestBody;
    expect(body.suggestions[0]?.insertText,).toBe('in-chat:"Tavern Tales"',);
    expect(body.suggestions[0]?.kind,).toBe("value",);
    expect(body.suggestions[0]?.surface,).toBe("messages",);
  });
});

describe("buildInsertText — quoting (synthesis §1)", () => {
  test("bare value stays bare", () => {
    expect(buildInsertText("tag", "tavern",),).toBe("tag:tavern",);
  });

  test("spaces are quoted", () => {
    expect(buildInsertText("name", "Old Barkeep",),).toBe('name:"Old Barkeep"',);
  });

  test("embedded quote is escaped inside quotes", () => {
    expect(buildInsertText("name", 'say "hi"',),).toBe('name:"say \\"hi\\""',);
  });

  test("embedded colon stays bare", () => {
    expect(buildInsertText("tag", "a:b",),).toBe("tag:a:b",);
  });

  test("every token round-trips through the DSL parser", () => {
    for (const value of ["tavern", "Old Barkeep", 'say "hi"', "a:b", "back\\slash",]) {
      const parsed = parseDsl(buildInsertText("name", value,),);
      expect(parsed.mode,).toBe("dsl",);
      expect(parsed.clauses[0]?.field,).toBe("name",);
      expect(parsed.clauses[0]?.values[0]?.raw,).toBe(value,);
    }
  });
});
