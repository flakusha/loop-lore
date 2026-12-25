// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NSFW rating filter for the characters surface (list + detail).
 *
 * BUG-character-list-and-detail-expose-nsfw-rated-characters-to-ga: a
 * principal who fails the NSFW gate must not see NSFW-rated characters —
 * excluded from the list server-side (count consistent) and refused on direct
 * get with exactly the gated encounters detail answer (403 `NSFW access
 * denied: <reason>`). Only EXPLICIT nsfw_* ratings are filtered; unrated and
 * SFW rows stay visible. Owners always see their own actors; admins are
 * unchanged; the gate-disabled branch (verified adult) is unchanged.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import { NsfwSection, } from "../../config/sections";
import type { DB, } from "../../db/schema";
import { createLogger, } from "../../logger";
import { resetNsfwRuntimeConfig, updateRuntimeNsfwConfig, } from "../../nsfw/runtime-config";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertUsers, } from "../../test-utils/insert-helpers";
import { listRoutes, } from "./list";
import { readRoutes, } from "./read";
import type { HandlerOpts, } from "./types";

const GATED = "nsfw-filter-gated";
const ADULT = "nsfw-filter-adult";
const OTHER = "nsfw-filter-other";

let db: Kysely<DB>;
let nsfwId = "";
let sfwId = "";
let unratedId = "";
let ownedNsfwId = "";
let ownerNullUserId = "";
let mismatchOwnerId = "";

/**
 * @param allowNsfw file-config branch under test
 */
function makeConfig(allowNsfw: boolean,): Config {
  return { nsfw: new NsfwSection({ allowNsfw, },), } as unknown as Config;
}

/**
 * @param userId
 * @param allowNsfw
 */
function makeApp(userId: string | null, allowNsfw: boolean,) {
  return new Elysia({ name: "test-characters-nsfw-filter", },)
    .derive(() => ({ userId, userRole: "user", }))
    .use(listRoutes({ database: db, config: makeConfig(allowNsfw,), },),)
    .use(readRoutes({ database: db, config: makeConfig(allowNsfw,), },),);
}

/**
 * @param app
 */
async function listedNames(
  app: { handle(request: Request,): Promise<Response> },
): Promise<string[]> {
  const res = await app.handle(new Request("http://localhost/api/actors",),);
  expect(res.status,).toBe(200,);
  const body = await res.json() as {
    data: { display_name: string }[];
    pagination: { total: number };
  };

  expect(body.pagination.total,).toBe(body.data.length,);
  return body.data.map((a,) => a.display_name);
}

describe("characters NSFW rating filter", () => {
  beforeEach(async () => {
    createLogger({ level: "warn", },);
    resetNsfwRuntimeConfig();
    ({ db, } = await createTestDb());
    for (const id of [GATED, ADULT, OTHER,]) {
      await insertUsers(db, id, `User ${id}`, {
        id: id as never,
        birth_date: "1990-01-01",
        age_gate_accepted_at: "2026-01-01T00:00:00Z",
      },);
    }

    // Stranger's actors, PUBLIC so the visibility arm lets the detail route
    // reach the rating gate: one explicit NSFW, one SFW, one unrated.
    nsfwId = await insertActors(db, "Stranger NSFW", {
      user_id: OTHER,
      owner_id: null,
      visibility: "public",
      content_rating: "nsfw_mild",
    },);

    sfwId = await insertActors(db, "Stranger SFW", {
      user_id: OTHER,
      owner_id: null,
      visibility: "public",
      content_rating: "sfw",
    },);

    unratedId = await insertActors(db, "Stranger Unrated", {
      user_id: OTHER,
      owner_id: null,
      visibility: "public",
    },);

    // The gated caller's OWN NSFW-rated actors (owner carve-out): one with
    // user_id set, one with user_id NULL — ownership is the owner_id column.
    ownedNsfwId = await insertActors(db, "Owned NSFW", {
      user_id: GATED,
      owner_id: GATED,
      content_rating: "nsfw_intense",
    },);

    ownerNullUserId = await insertActors(db, "Owned Null User NSFW", {
      owner_id: GATED,
      user_id: null,
      // PUBLIC so the legacy visibility arm (read.ts still keys private
      // visibility off user_id) does not 404 before the rating gate runs.
      visibility: "public",
      content_rating: "nsfw_mild",
    },);

    // user_id matches the caller but owner_id does NOT: the carve-out must
    // not exempt this stranger-owned row.
    mismatchOwnerId = await insertActors(db, "Wrong Exemption NSFW", {
      owner_id: OTHER,
      user_id: GATED,
      visibility: "public",
      content_rating: "nsfw_mild",
    },);
  },);

  afterEach(async () => {
    resetNsfwRuntimeConfig();
    await db.destroy();
  },);

  test("gated caller: NSFW actor absent from list, SFW/unrated listed, total consistent", async () => {
    const names = await listedNames(makeApp(GATED, false,),);
    expect(names,).toEqual([
      "Owned NSFW",
      "Owned Null User NSFW",
      "Stranger SFW",
      "Stranger Unrated",
    ],);
  });

  test("query params do not leak the NSFW row (type filter uses the same base query)", async () => {
    const res = await makeApp(GATED, false,).handle(
      new Request("http://localhost/api/actors?type=character",),
    );

    expect(res.status,).toBe(200,);
    const body = await res.json() as { data: { display_name: string }[] };
    expect(body.data.map((a,) => a.display_name),).not.toContain("Stranger NSFW",);
  });

  test("gated caller keeps their OWN NSFW actors in the list (owner column)", async () => {
    const names = await listedNames(makeApp(GATED, false,),);
    expect(names,).toContain("Owned NSFW",);
    // owner_id = caller, user_id NULL — still the caller's own row.
    expect(names,).toContain("Owned Null User NSFW",);
  });

  test("owner with an NSFW actor whose user_id is NULL still reads it (detail)", async () => {
    const res = await makeApp(GATED, false,).handle(
      new Request(`http://localhost/api/actors/${ownerNullUserId}`,),
    );

    expect(res.status,).toBe(200,);
  });

  test("user_id matching the caller does NOT exempt a stranger-owned NSFW row (list)", async () => {
    const names = await listedNames(makeApp(GATED, false,),);
    expect(names,).not.toContain("Wrong Exemption NSFW",);
  });

  test("user_id matching the caller does NOT exempt a stranger-owned NSFW row (detail)", async () => {
    const res = await makeApp(GATED, false,).handle(
      new Request(`http://localhost/api/actors/${mismatchOwnerId}`,),
    );

    expect(res.status,).toBe(403,);
  });

  test("gated caller: direct get of a stranger's NSFW actor is refused 403 like the encounters route", async () => {
    const res = await makeApp(GATED, false,).handle(
      new Request(`http://localhost/api/actors/${nsfwId}`,),
    );

    expect(res.status,).toBe(403,);
    expect(await res.text(),).toContain("NSFW access denied",);
  });

  test("gated caller: own NSFW actor detail stays readable", async () => {
    const res = await makeApp(GATED, false,).handle(
      new Request(`http://localhost/api/actors/${ownedNsfwId}`,),
    );

    expect(res.status,).toBe(200,);
  });

  test("gated caller: SFW stranger actor detail unchanged", async () => {
    const res = await makeApp(GATED, false,).handle(
      new Request(`http://localhost/api/actors/${sfwId}`,),
    );

    expect(res.status,).toBe(200,);
  });

  test("verified adult (gate satisfied): list and detail unchanged", async () => {
    const app = makeApp(ADULT, true,);
    const names = await listedNames(app,);
    expect(names,).toContain("Stranger NSFW",);
    const res = await app.handle(new Request(`http://localhost/api/actors/${nsfwId}`,),);
    expect(res.status,).toBe(200,);
  });

  test("runtime kill-switch gates even when the file config allows NSFW", async () => {
    updateRuntimeNsfwConfig({ allowNsfw: false, },);
    const names = await listedNames(makeApp(ADULT, true,),);
    expect(names,).not.toContain("Stranger NSFW",);
    const res = await makeApp(ADULT, true,).handle(
      new Request(`http://localhost/api/actors/${nsfwId}`,),
    );

    expect(res.status,).toBe(403,);
    expect(await res.text(),).toContain("nsfw_disabled",);
  });

  test("unrated stranger actor detail is never gated", async () => {
    const res = await makeApp(GATED, false,).handle(
      new Request(`http://localhost/api/actors/${unratedId}`,),
    );

    expect(res.status,).toBe(200,);
  });

  test("absent config.nsfw fails closed (no allow-by-default fallback)", async () => {
    // Compile-time guard is `config: Config` on HandlerOpts; this cast is the
    // runtime negative control proving the old fallback is really gone.
    const bare = { database: db, } as unknown as HandlerOpts;
    const listApp = new Elysia({ name: "test-characters-missing-nsfw-config-list", },)
      .derive(() => ({ userId: ADULT, userRole: "user", }))
      .use(listRoutes(bare,),) as unknown as Elysia;

    const readApp = new Elysia({ name: "test-characters-missing-nsfw-config-read", },)
      .derive(() => ({ userId: ADULT, userRole: "user", }))
      .use(readRoutes(bare,),) as unknown as Elysia;

    const listRes = await listApp.handle(new Request("http://localhost/api/actors",),);
    const detailRes = await readApp.handle(
      new Request(`http://localhost/api/actors/${nsfwId}`,),
    );

    expect(listRes.status,).not.toBe(200,);
    expect(detailRes.status,).not.toBe(200,);
  });

  test("allowNsfw=false config is never replaced by the file default", async () => {
    const app = makeApp(ADULT, false,);
    const names = await listedNames(app,);
    expect(names,).not.toContain("Stranger NSFW",);
    const res = await app.handle(new Request(`http://localhost/api/actors/${nsfwId}`,),);
    expect(res.status,).toBe(403,);
  });
});
