/**
 * Tests for views/plugin-dynamic dynamicRoutes (htmx partial endpoints).
 *
 * Resource contract: FILE owns exactly one :memory: SQLite DB (created in beforeAll,
 * seeded with fixed ids owner/actor-aria/world-elm/chat-a/g1, closed in afterAll).
 * Tests share that DB; the "characters grid — JSON view-model negotiation" block
 * inserts NOTHING and reads only the seeded rows — order-independent within the block
 * and against the rest of the file.
 */
import type { Database, } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import {
  insertActors,
  insertAssets,
  insertChats,
  insertUsers,
  insertWorlds,
  insertWorldTimelineEvents,
  insertWorldTimelines,
  insertWorldTimelineSelections,
} from "../../test-utils/insert-helpers";
import { safeJsonParse, } from "../../utils";
import { dynamicRoutes, } from "./plugin-dynamic";
import { loadCharacterEditFormViewModel, } from "./view-models/character-edit-form";
import {
  loadCharactersSearchViewModel,
  loadWorldsSearchViewModel,
} from "./view-models/plugin-dynamic-pages";
import { loadWorldDetailAccessedViewModel, } from "./view-models/world-detail";
import { renderTimelineEvents, TIMELINE_EVENT_CAP, } from "./world-timeline-events";
import { renderWorldDetailContent, } from "./worlds-detail";

/**
 * @param db
 * @param userId
 * @param userRole
 */
function makeApp(db: Kysely<DB>, userId?: string, userRole?: string,) {
  const app = new Elysia({ name: "test-plugin-dynamic", },);
  if (userId) {
    app.derive(() => ({ userId, userRole, }));
  }

  return app.use(dynamicRoutes(db,),);
}

describe("views/plugin-dynamic — dynamicRoutes", () => {
  let db: Kysely<DB>;
  let sqlite: Database;

  beforeAll(async () => {
    ({ db, sqlite, } = await createTestDb());
    await insertUsers(db, "owner", "Owner", { id: "owner" as never, },);
    await insertActors(db, "Aria", {
      id: "actor-aria" as never,
      owner_id: "owner",
      actor_type: "character" as never,
    },);

    await insertWorlds(db, "owner", "Elm", { id: "world-elm" as never, },);
    await insertChats(db, "Alpha Chat", "owner", { id: "chat-a" as never, world_id: "world-elm", },);
    await insertAssets(db, "owner", "x.png", "image/png", "image", 100, "p/x", {
      id: "g1" as never,
      visibility: "public" as never,
    },);
  },);

  afterAll(() => sqlite.close());

  test("non-htmx requests redirect to /views/", async () => {
    const res = await makeApp(db,).handle(new Request("http://localhost/dynamic/characters/grid",),);
    expect(res.status,).toBe(302,);
    expect(res.headers.get("location",),).toBe("/views/",);
  });

  test("every dynamic endpoint redirects non-htmx requests", async () => {
    const endpoints = [
      "/dynamic/characters/grid",
      "/dynamic/gallery/grid",
      "/dynamic/worlds/list",
      "/dynamic/gallery/search",
      "/dynamic/characters/search",
      "/dynamic/worlds/search",
      "/dynamic/chats/list",
      "/dynamic/chats/search",
      "/dynamic/worlds/world-elm/detail",
      "/dynamic/characters/actor-aria/edit-form",
      "/dynamic/characters/actor-aria/chat-list",
    ];

    for (const path of endpoints) {
      const res = await makeApp(db, "owner", "user",).handle(new Request(`http://localhost${path}`,),);
      expect(res.status,).toBe(302,);
      expect(res.headers.get("location",),).toBe("/views/",);
    }
  });

  test("characters grid renders with HX-Request", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request("http://localhost/dynamic/characters/grid", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    const html = await res.text();
    expect(html,).toContain("actor-aria",);
  });

  test("gallery grid renders with HX-Request", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request("http://localhost/dynamic/gallery/grid", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    const html = await res.text();
    expect(html,).toContain("g1",);
  });

  test("worlds search scopes to owner", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request("http://localhost/dynamic/worlds/search", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    const html = await res.text();
    expect(html,).toContain("world-elm",);
  });

  test("worlds list renders with HX-Request", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request("http://localhost/dynamic/worlds/list", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    expect(await res.text(),).toContain("world-elm",);
  });

  test("gallery search renders with HX-Request", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request("http://localhost/dynamic/gallery/search", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    expect(await res.text(),).toContain("asset-card-g1",);
  });

  test("gallery search serves anonymous callers like the grid (BUG-gallery-search-401s-anonymous-users-while-grid-serves-them)", async () => {
    const app = makeApp(db,);
    const gridRes = await app.handle(
      new Request("http://localhost/dynamic/gallery/grid", { headers: { "HX-Request": "true", }, },),
    );

    const searchRes = await app.handle(
      new Request("http://localhost/dynamic/gallery/search", { headers: { "HX-Request": "true", }, },),
    );

    expect(gridRes.status,).toBe(200,);
    expect(searchRes.status,).toBe(200,);
    expect(await searchRes.text(),).toContain("asset-card-g1",);
  });

  test("characters search renders with HX-Request", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request("http://localhost/dynamic/characters/search?q=aria", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    expect(await res.text(),).toContain("actor-aria",);
  });

  test("characters search 401s anonymous callers and hides foreign characters", async () => {
    const app = makeApp(db,);

    const anon = await app.handle(
      new Request("http://localhost/dynamic/characters/search", { headers: { "HX-Request": "true", }, },),
    );

    expect(anon.status,).toBe(401,);
    expect(await anon.text(),).not.toContain("actor-aria",);

    // A different, non-admin user owns nothing here: same rows, none of them.
    const stranger = await makeApp(db, "intruder", "user",).handle(
      new Request("http://localhost/dynamic/characters/search", { headers: { "HX-Request": "true", }, },),
    );

    expect(stranger.status,).toBe(200,);
    expect(await stranger.text(),).not.toContain("actor-aria",);
  });

  test("chats list renders with HX-Request", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request("http://localhost/dynamic/chats/list", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    const html = await res.text();
    expect(html,).toContain("chat-a",);
  });

  test("chats search renders with HX-Request", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request("http://localhost/dynamic/chats/search?q=alpha", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    const html = await res.text();
    expect(html,).toContain("chat-a",);
  });

  test("chats list denies unauthenticated JSON callers", async () => {
    const res = await makeApp(db,).handle(
      new Request("http://localhost/dynamic/chats/list", { headers: { Accept: "application/json", }, },),
    );

    expect(res.status,).toBe(401,);
  });

  test("chats list JSON is scoped to the caller", async () => {
    const res = await makeApp(db, "other", "user",).handle(
      new Request("http://localhost/dynamic/chats/list", { headers: { Accept: "application/json", }, },),
    );

    expect(res.status,).toBe(200,);
    const body = safeJsonParse<{ chats: unknown[] }>(await res.text(),);
    expect(body.ok && body.value.chats,).toEqual([],);
  });

  test("chats search JSON is scoped to the caller", async () => {
    const res = await makeApp(db, "other", "user",).handle(
      new Request("http://localhost/dynamic/chats/search?q=alpha", { headers: { Accept: "application/json", }, },),
    );

    expect(res.status,).toBe(200,);
    const body = safeJsonParse<{ chats: unknown[] }>(await res.text(),);
    expect(body.ok && body.value.chats,).toEqual([],);
  });

  test("world detail renders for owner", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request("http://localhost/dynamic/worlds/world-elm/detail", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    const html = await res.text();
    expect(html,).toContain("Elm",);
  });

  test("world detail visible to non-owner (public world)", async () => {
    const res = await makeApp(db, "other", "user",).handle(
      new Request("http://localhost/dynamic/worlds/world-elm/detail", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
  });

  test("world detail renders not-found state for unknown world", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request("http://localhost/dynamic/worlds/does-not-exist/detail", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    expect(await res.text(),).toContain("World not found",);
  });

  // ── Timeline branch re-scoping (?timeline=, TASK-timeline-branching-ui) ──
  describe("world detail — timeline branch re-scoping", () => {
    let forkId: string;

    beforeAll(async () => {
      await insertWorldTimelines(db, "world-elm", "Prime", { id: "tl-elm-prime", is_prime: 1, } as never,);
      forkId = await insertWorldTimelines(db, "world-elm", "Fork", {},);
      await insertWorldTimelineEvents(
        db,
        "world-elm",
        "world_lore_update",
        "Prime-branch calamity",
        "2024-05-01T00:00:00Z",
        { timeline_id: "prime", },
      );

      await insertWorldTimelineEvents(
        db,
        "world-elm",
        "world_lore_update",
        "Fork-branch divergence",
        "2024-05-02T00:00:00Z",
        { timeline_id: forkId, },
      );
    },);

    test("without ?timeline renders prime events only", async () => {
      const res = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/worlds/world-elm/detail", { headers: { "HX-Request": "true", }, },),
      );

      expect(res.status,).toBe(200,);
      const html = await res.text();
      expect(html,).toContain("Prime-branch calamity",);
      expect(html,).not.toContain("Fork-branch divergence",);
    });

    test("?timeline=<fork> re-scopes events to that branch", async () => {
      const res = await makeApp(db, "owner", "user",).handle(
        new Request(`http://localhost/dynamic/worlds/world-elm/detail?timeline=${forkId}`, {
          headers: { "HX-Request": "true", },
        },),
      );

      expect(res.status,).toBe(200,);
      const html = await res.text();
      expect(html,).toContain("Fork-branch divergence",);
      expect(html,).not.toContain("Prime-branch calamity",);
      expect(html,).toContain("Fork",);
    });

    test("persisted selection is the default branch when ?timeline is absent", async () => {
      // The owner selected the fork via POST .../select; the detail fragment
      // must now default to it without an explicit ?timeline=
      // (TASK-timeline-selection-api).
      await insertWorldTimelineSelections(db, "owner", "world-elm", forkId, new Date().toISOString(),);
      try {
        const res = await makeApp(db, "owner", "user",).handle(
          new Request("http://localhost/dynamic/worlds/world-elm/detail", { headers: { "HX-Request": "true", }, },),
        );

        expect(res.status,).toBe(200,);
        const html = await res.text();
        expect(html,).toContain("Fork-branch divergence",);
        expect(html,).not.toContain("Prime-branch calamity",);
      } finally {
        await db.deleteFrom("world_timeline_selections",).execute();
      }
    });

    test("?timeline=<prime row> still shows the 'prime'-slug events", async () => {
      const res = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/worlds/world-elm/detail?timeline=tl-elm-prime", {
          headers: { "HX-Request": "true", },
        },),
      );

      expect(res.status,).toBe(200,);
      const html = await res.text();
      expect(html,).toContain("Prime-branch calamity",);
      expect(html,).not.toContain("Fork-branch divergence",);
    });

    test("unknown ?timeline falls back to prime, still 200", async () => {
      const res = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/worlds/world-elm/detail?timeline=tl-foreign", {
          headers: { "HX-Request": "true", },
        },),
      );

      expect(res.status,).toBe(200,);
      const html = await res.text();
      expect(html,).toContain("Prime-branch calamity",);
      expect(html,).not.toContain("Fork-branch divergence",);
    });

    // ── Event cap: exact-50 shows no note; 51 shows it without the 51st row ──
    test("exactly-cap branch renders all events and no truncated note", async () => {
      const capId = await insertWorldTimelines(db, "world-elm", "Cap50", {},);
      for (let i = 0; i < TIMELINE_EVENT_CAP; i++) {
        await insertWorldTimelineEvents(
          db,
          "world-elm",
          "world_lore_update",
          `Cap-exact event ${i}`,
          `2024-06-01T00:00:${String(i % 60,).padStart(2, "0",)}Z`,
          { timeline_id: capId, },
        );
      }

      const res = await makeApp(db, "owner", "user",).handle(
        new Request(`http://localhost/dynamic/worlds/world-elm/detail?timeline=${capId}`, {
          headers: { "HX-Request": "true", },
        },),
      );

      expect(res.status,).toBe(200,);
      const html = await res.text();
      expect(html,).toContain("Cap-exact event 0",);
      expect(html,).toContain("Cap-exact event 49",);
      expect(html,).not.toContain("timeline-truncated",);
    });

    test("empty branch renders the empty state", async () => {
      const html = renderTimelineEvents([], "Fork",);
      expect(html,).toContain("No timeline events on this branch",);
      expect(html,).toContain("Fork",);
    });

    test("over-cap branch shows the truncated note without the extra row", async () => {
      const overId = await insertWorldTimelines(db, "world-elm", "Cap51", {},);
      for (let i = 0; i < TIMELINE_EVENT_CAP + 1; i++) {
        await insertWorldTimelineEvents(
          db,
          "world-elm",
          "world_lore_update",
          `Cap-over event ${i}`,
          `2024-07-01T00:00:${String(i % 60,).padStart(2, "0",)}Z`,
          { timeline_id: overId, },
        );
      }

      const res = await makeApp(db, "owner", "user",).handle(
        new Request(`http://localhost/dynamic/worlds/world-elm/detail?timeline=${overId}`, {
          headers: { "HX-Request": "true", },
        },),
      );

      expect(res.status,).toBe(200,);
      const html = await res.text();
      expect(html,).toContain("timeline-truncated",);
      // Capped slice still renders; the probe row never does.
      expect(html,).toContain("Cap-over event 49",);
      expect(html,).not.toContain("Cap-over event 50",);
    });
  });

  test("character edit-form renders with HX-Request", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request("http://localhost/dynamic/characters/actor-aria/edit-form", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
    const html = await res.text();
    expect(html,).toContain("character-edit-form",);
  });

  test("character chat-list renders with HX-Request", async () => {
    const res = await makeApp(db, "owner", "user",).handle(
      new Request("http://localhost/dynamic/characters/actor-aria/chat-list", { headers: { "HX-Request": "true", }, },),
    );

    expect(res.status,).toBe(200,);
  });

  /**
   * The auth derive in `src/elysia-app.ts` leaves `ctx.userId` null instead of
   * 401ing, so each character route narrows it itself. The grid negotiates a
   * JSON view-model (an `Accept` header alone reaches it); edit-form stays
   * htmx-only, so it 401s behind `HX-Request` (chat-list negotiates JSON too).
   */
  describe("character endpoints — authentication", () => {
    test("an anonymous JSON grid request is 401, not an actor dump", async () => {
      const res = await makeApp(db,).handle(
        new Request("http://localhost/dynamic/characters/grid", { headers: { Accept: "application/json", }, },),
      );

      expect(res.status,).toBe(401,);
      expect(await res.text(),).not.toContain("actor-aria",);
    });

    test("an anonymous htmx request is 401 on the grid, edit form and chat list", async () => {
      const paths = [
        "/dynamic/characters/grid",
        "/dynamic/characters/actor-aria/edit-form",
        "/dynamic/characters/actor-aria/chat-list",
      ];

      for (const path of paths) {
        const res = await makeApp(db,).handle(
          new Request(`http://localhost${path}`, { headers: { "HX-Request": "true", }, },),
        );

        expect(res.status,).toBe(401,);
        expect(await res.text(),).not.toContain("actor-aria",);
      }
    });
  });

  /**
   * `actor-aria` and `chat-a` both belong to the seeded `owner`, so `other`
   * must see nothing on any of the three surfaces.
   */
  describe("character endpoints — ownership scoping", () => {
    test("another user's characters grid JSON omits foreign characters", async () => {
      const res = await makeApp(db, "other", "user",).handle(
        new Request("http://localhost/dynamic/characters/grid", { headers: { Accept: "application/json", }, },),
      );

      expect(res.status,).toBe(200,);
      expect(await res.text(),).not.toContain("actor-aria",);
    });

    test("another user cannot open a foreign character edit form", async () => {
      const res = await makeApp(db, "other", "user",).handle(
        new Request("http://localhost/dynamic/characters/actor-aria/edit-form", {
          headers: { "HX-Request": "true", },
        },),
      );

      expect(res.status,).toBe(200,);
      const html = await res.text();
      expect(html,).toContain("Character not found",);
      expect(html,).not.toContain("character-edit-form",);
    });

    test("another user's character chat-list omits foreign chats", async () => {
      const res = await makeApp(db, "other", "user",).handle(
        new Request("http://localhost/dynamic/characters/Alpha/chat-list", {
          headers: { "HX-Request": "true", },
        },),
      );

      expect(res.status,).toBe(200,);
      const html = await res.text();
      expect(html,).not.toContain("chat-a",);
      expect(html,).toContain("No chats yet",);
    });
  });

  /**
   * Owns nothing beyond the file-level seeded DB read-only view — no clock, no network.
   */
  describe("characters grid — JSON view-model negotiation", () => {
    /**
     * @param headers
     */
    function gridRequest(headers: Record<string, string>,): Request {
      return new Request("http://localhost/dynamic/characters/grid", { headers, },);
    }

    test("Accept: application/json returns the view-model and nothing else", async () => {
      const res = await makeApp(db, "owner", "user",).handle(
        gridRequest({ "Accept": "application/json", },),
      );

      expect(res.status,).toBe(200,);
      expect(res.headers.get("content-type",),).toBe("application/json",);

      const body = await res.text();
      expect(body,).not.toContain("<div",);
      expect(body,).not.toContain("character-card",);
    });

    test("JSON and the htmx fragment agree on rows, counts and field values", async () => {
      const jsonRes = await makeApp(db, "owner", "user",).handle(
        gridRequest({ "Accept": "application/json", },),
      );

      const htmlRes = await makeApp(db, "owner", "user",).handle(
        gridRequest({ "HX-Request": "true", },),
      );

      const parsed = safeJsonParse<CharactersGridBody>(await jsonRes.text(),);
      expect(parsed.ok,).toBe(true,);
      if (!parsed.ok) {
        return;
      }

      const { characters, } = parsed.value;
      const html = await htmlRes.text();

      expect(characters.length,).toBeGreaterThan(0,);
      const renderedCards = html.match(/data-testid="character-card-/g,) ?? [];
      expect(renderedCards.length,).toBe(characters.length,);

      for (const character of characters) {
        expect(html,).toContain(`data-testid="character-card-${character.id}"`,);
        expect(html,).toContain(`window.selectCharacterCard('${character.id}')`,);
        expect(html,).toContain(escapeHtmlForTest(character.displayName,),);
        expect(html,).toContain(escapeHtmlForTest(character.description,),);
        expect(html,).toContain(character.reviewState.replace(/_/g, " ",),);
        if (character.avatarUrl) {
          expect(html,).toContain(`src="${character.avatarUrl}"`,);
        }
      }
    });

    test("an explicit text/html outranks a wildcard application/json and keeps the redirect", async () => {
      const res = await makeApp(db, "owner", "user",).handle(
        gridRequest({ "Accept": "text/html, application/json;q=0.9", },),
      );

      expect(res.status,).toBe(302,);
      expect(res.headers.get("location",),).toBe("/views/",);
    });

    test("an any-media wildcard without HX-Request keeps the redirect", async () => {
      const res = await makeApp(db, "owner", "user",).handle(gridRequest({ "Accept": "*/*", },),);

      expect(res.status,).toBe(302,);
    });

    test("an explicit JSON Accept outranks the HX-Request fragment hint", async () => {
      const res = await makeApp(db, "owner", "user",).handle(
        gridRequest({ "HX-Request": "true", "Accept": "application/json", },),
      );

      expect(res.status,).toBe(200,);
      expect(res.headers.get("content-type",),).toBe("application/json",);
    });

    test("an htmx request with a wildcard Accept keeps the html fragment", async () => {
      const res = await makeApp(db, "owner", "user",).handle(
        gridRequest({ "HX-Request": "true", "Accept": "*/*", },),
      );

      expect(res.status,).toBe(200,);
      expect(res.headers.get("content-type",),).toBe("text/html; charset=utf-8",);
      expect(await res.text(),).toContain("character-card-",);
    });
  });

  /**
   * JSON negotiation on the dynamic endpoints that own a view-model loader.
   * Reads only the file-seeded rows (chat-a, g1); inserts nothing.
   */
  describe("dynamic endpoints — JSON view-model negotiation", () => {
    const jsonEndpoints = [
      "/dynamic/chats/list",
      "/dynamic/chats/search",
      "/dynamic/gallery/grid",
      "/dynamic/gallery/search",
      "/dynamic/worlds/list",
      "/dynamic/worlds/search",
      "/dynamic/characters/search",
      "/dynamic/characters/actor-aria/chat-list",
    ];

    test("an explicit JSON Accept returns the view-model and no markup", async () => {
      for (const path of jsonEndpoints) {
        const res = await makeApp(db, "owner", "user",).handle(
          new Request(`http://localhost${path}`, { headers: { "Accept": "application/json", }, },),
        );

        expect(res.status,).toBe(200,);
        expect(res.headers.get("content-type",),).toBe("application/json",);
        expect(await res.text(),).not.toContain("<div",);
      }
    });

    test("an explicit JSON Accept outranks the HX-Request fragment hint", async () => {
      for (const path of jsonEndpoints) {
        const res = await makeApp(db, "owner", "user",).handle(
          new Request(`http://localhost${path}`, {
            headers: { "HX-Request": "true", "Accept": "application/json", },
          },),
        );

        expect(res.status,).toBe(200,);
        expect(res.headers.get("content-type",),).toBe("application/json",);
      }
    });

    test("chats list JSON and htmx fragment agree on the seeded rows", async () => {
      const jsonRes = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/chats/list", { headers: { "Accept": "application/json", }, },),
      );

      const htmlRes = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/chats/list", { headers: { "HX-Request": "true", }, },),
      );

      const parsed = safeJsonParse<ChatsListBody>(await jsonRes.text(),);
      expect(parsed.ok,).toBe(true,);
      if (!parsed.ok) {
        return;
      }

      const html = await htmlRes.text();
      const renderedCards = html.match(/data-testid="chat-card-/g,) ?? [];
      expect(renderedCards.length,).toBe(parsed.value.chats.length,);
      for (const chat of parsed.value.chats) {
        expect(html,).toContain(`data-testid="chat-card-${chat.id}"`,);
      }

      expect(parsed.value.chats.some((chat,) => chat.id === "chat-a"),).toBe(true,);
    });

    test("gallery grid JSON and htmx fragment agree on the seeded asset", async () => {
      const jsonRes = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/gallery/grid", { headers: { "Accept": "application/json", }, },),
      );

      const htmlRes = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/gallery/grid", { headers: { "HX-Request": "true", }, },),
      );

      const parsed = safeJsonParse<GalleryBody>(await jsonRes.text(),);
      expect(parsed.ok,).toBe(true,);
      if (!parsed.ok) {
        return;
      }

      const asset = parsed.value.assets.find((a,) => a.id === "g1");
      expect(asset,).toBeDefined();
      expect(asset?.thumbUrl,).toBe("/api/v1/assets/g1/thumb",);
      expect(await htmlRes.text(),).toContain('data-testid="asset-card-g1"',);
    });
  });

  /**
   * JSON negotiation remainder: worlds list/search, characters search and the
   * character chat-list. Reads only the file-seeded rows; inserts nothing.
   */
  describe("worlds/characters search + chat-list — JSON negotiation remainder", () => {
    test("worlds list JSON returns the world rows; the htmx fragment keeps the cards", async () => {
      const jsonRes = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/worlds/list", { headers: { "Accept": "application/json", }, },),
      );

      const htmlRes = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/worlds/list", { headers: { "HX-Request": "true", }, },),
      );

      expect(jsonRes.status,).toBe(200,);
      expect(jsonRes.headers.get("content-type",),).toBe("application/json",);
      const parsed = safeJsonParse<
        Array<{ id: string; name: string; description: string | null; updated_at: string | null }>
      >(await jsonRes.text(),);

      expect(parsed.ok,).toBe(true,);
      if (!parsed.ok) {
        return;
      }

      const row = parsed.value.find((w,) => w.id === "world-elm");
      expect(row,).toBeDefined();
      expect(row?.name,).toBe("Elm",);

      expect(htmlRes.status,).toBe(200,);
      expect(htmlRes.headers.get("content-type",),).toContain("text/html",);
      expect(await htmlRes.text(),).toContain("world-elm",);
    });

    test("worlds list JSON scopes anonymous callers to nothing", async () => {
      const res = await makeApp(db,).handle(
        new Request("http://localhost/dynamic/worlds/list", { headers: { "Accept": "application/json", }, },),
      );

      expect(res.status,).toBe(200,);
      expect(await res.text(),).not.toContain("world-elm",);
    });

    test("worlds search JSON matches q and scopes to the caller", async () => {
      const owner = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/worlds/search?q=elm", { headers: { "Accept": "application/json", }, },),
      );

      expect(owner.status,).toBe(200,);
      const parsed = safeJsonParse<Array<{ id: string; name: string }>>(await owner.text(),);
      expect(parsed.ok && parsed.value.some((w,) => w.id === "world-elm"),).toBe(true,);

      const stranger = await makeApp(db, "intruder", "user",).handle(
        new Request("http://localhost/dynamic/worlds/search?q=elm", { headers: { "Accept": "application/json", }, },),
      );

      expect(stranger.status,).toBe(200,);
      expect(await stranger.text(),).not.toContain("world-elm",);
    });

    test("characters search JSON returns the viewer's characters; anonymous callers 401", async () => {
      const owner = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/characters/search?q=aria", {
          headers: { "Accept": "application/json", },
        },),
      );

      expect(owner.status,).toBe(200,);
      const parsed = safeJsonParse<Array<{ id: string; name: string; avatarUrl: string | null }>>(
        await owner.text(),
      );

      expect(parsed.ok,).toBe(true,);
      if (!parsed.ok) {
        return;
      }

      const item = parsed.value.find((c,) => c.id === "actor-aria");
      expect(item,).toBeDefined();
      expect(item?.name,).toBe("Aria",);
      expect(item?.avatarUrl,).toBeNull();

      const anon = await makeApp(db,).handle(
        new Request("http://localhost/dynamic/characters/search", { headers: { "Accept": "application/json", }, },),
      );

      expect(anon.status,).toBe(401,);
    });

    test("characters search htmx fragment is unchanged alongside the JSON branch", async () => {
      const res = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/characters/search?q=aria", { headers: { "HX-Request": "true", }, },),
      );

      expect(res.status,).toBe(200,);
      const html = await res.text();
      expect(html,).toContain("character-card-actor-aria",);
      expect(html,).toContain("window.selectCharacterCard('actor-aria')",);
    });

    test("character chat-list JSON returns the viewer's chats; anonymous callers 401", async () => {
      const jsonRes = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/characters/Alpha/chat-list", {
          headers: { "Accept": "application/json", },
        },),
      );

      expect(jsonRes.status,).toBe(200,);
      expect(jsonRes.headers.get("content-type",),).toBe("application/json",);
      const parsed = safeJsonParse<Array<{ id: string; name: string }>>(await jsonRes.text(),);
      expect(parsed.ok && parsed.value.some((c,) => c.id === "chat-a"),).toBe(true,);

      const anon = await makeApp(db,).handle(
        new Request("http://localhost/dynamic/characters/Alpha/chat-list", {
          headers: { "Accept": "application/json", },
        },),
      );

      expect(anon.status,).toBe(401,);
    });
  });

  /**
   * JSON negotiation on the two access-gated partials: world detail and the
   * character edit form. Both loaders run the same access check the htmx
   * serve path runs, so a denial is a status code, never a data dump. Owns
   * one private world (`world-secret`, seeded below); reads the file-seeded
   * rows otherwise.
   */
  describe("world detail + character edit-form — JSON negotiation", () => {
    beforeAll(async () => {
      await insertWorlds(db, "owner", "Secret", {
        id: "world-secret" as never,
        visibility: "private" as never,
      },);
    },);

    test("world detail JSON returns the access-gated view-model and nothing else", async () => {
      const res = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/worlds/world-elm/detail", {
          headers: { "Accept": "application/json", },
        },),
      );

      expect(res.status,).toBe(200,);
      expect(res.headers.get("content-type",),).toBe("application/json",);

      const parsed = safeJsonParse<{
        worldId: string;
        name: string;
        description: string;
        lore: string;
        branchName: string | null;
        timelineEvents: Array<{ description: string }>;
        locations: Array<{ id: string; templateName: string | null; templateIsDefault: boolean }>;
        templates: Array<{ id: string; features: string[] }>;
      }>(await res.text(),);

      expect(parsed.ok,).toBe(true,);
      if (!parsed.ok) {
        return;
      }

      expect(parsed.value.worldId,).toBe("world-elm",);
      expect(parsed.value.name,).toBe("Elm",);
      expect(Array.isArray(parsed.value.locations,),).toBe(true,);
      expect(Array.isArray(parsed.value.templates,),).toBe(true,);
      expect(Array.isArray(parsed.value.timelineEvents,),).toBe(true,);
    });

    test("world detail JSON and the htmx fragment agree on the rendered data", async () => {
      const jsonRes = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/worlds/world-elm/detail", {
          headers: { "Accept": "application/json", },
        },),
      );

      const htmlRes = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/worlds/world-elm/detail", {
          headers: { "HX-Request": "true", },
        },),
      );

      expect(htmlRes.status,).toBe(200,);
      expect(htmlRes.headers.get("content-type",),).toContain("text/html",);

      const parsed = safeJsonParse<{ name: string; locations: Array<{ id: string }> }>(
        await jsonRes.text(),
      );

      expect(parsed.ok,).toBe(true,);
      if (!parsed.ok) {
        return;
      }

      const html = await htmlRes.text();
      expect(html,).toContain("worldDetail(",);
      expect(html,).toContain(`worldId: &quot;world-elm&quot;`,);
      expect(html,).toContain(escapeHtmlForTest(parsed.value.name,),);
      expect(html,).not.toContain("World not found",);
    });

    test("character edit-form JSON returns the raw fields without the HTML strings", async () => {
      const res = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/characters/actor-aria/edit-form", {
          headers: { "Accept": "application/json", },
        },),
      );

      expect(res.status,).toBe(200,);
      expect(res.headers.get("content-type",),).toBe("application/json",);

      const body = await res.text();
      expect(body,).not.toContain("<div",);
      expect(body,).not.toContain("avatarHtml",);
      expect(body,).not.toContain("avatarRemoveBtn",);

      const parsed = safeJsonParse<{
        characterId: string;
        name: string;
        systemPrompt: string;
        avatarId: string;
        contentVersion: number | null;
        arcStage: string;
      }>(body,);

      expect(parsed.ok,).toBe(true,);
      if (!parsed.ok) {
        return;
      }

      expect(parsed.value.characterId,).toBe("actor-aria",);
      expect(parsed.value.name,).toBe("Aria",);
      expect(parsed.value.avatarId,).toBe("",);
    });

    test("character edit-form JSON and the htmx fragment agree on the fields", async () => {
      const jsonRes = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/characters/actor-aria/edit-form", {
          headers: { "Accept": "application/json", },
        },),
      );

      const htmlRes = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/characters/actor-aria/edit-form", {
          headers: { "HX-Request": "true", },
        },),
      );

      expect(htmlRes.status,).toBe(200,);
      const html = await htmlRes.text();
      expect(html,).toContain("character-edit-form",);

      const parsed = safeJsonParse<{ name: string }>(await jsonRes.text(),);
      expect(parsed.ok,).toBe(true,);
      if (!parsed.ok) {
        return;
      }

      expect(html,).toContain(escapeHtmlForTest(parsed.value.name,),);
    });

    test("anonymous JSON callers get the same denials as the htmx path", async () => {
      const detailRes = await makeApp(db,).handle(
        new Request("http://localhost/dynamic/worlds/world-elm/detail", {
          headers: { "Accept": "application/json", },
        },),
      );

      const editRes = await makeApp(db,).handle(
        new Request("http://localhost/dynamic/characters/actor-aria/edit-form", {
          headers: { "Accept": "application/json", },
        },),
      );

      expect(detailRes.status,).toBe(404,);
      expect(await detailRes.text(),).not.toContain("Elm",);
      expect(editRes.status,).toBe(401,);
    });

    test("a caller failing the access check gets 404 and never the data", async () => {
      const detailRes = await makeApp(db, "intruder", "user",).handle(
        new Request("http://localhost/dynamic/worlds/world-secret/detail", {
          headers: { "Accept": "application/json", },
        },),
      );

      expect(detailRes.status,).toBe(404,);
      const detailBody = await detailRes.text();
      expect(detailBody,).not.toContain("Secret",);
      expect(detailBody,).not.toContain("world-secret",);

      const editRes = await makeApp(db, "intruder", "user",).handle(
        new Request("http://localhost/dynamic/characters/actor-aria/edit-form", {
          headers: { "Accept": "application/json", },
        },),
      );

      expect(editRes.status,).toBe(404,);
      const editBody = await editRes.text();
      expect(editBody,).not.toContain("Aria",);
      expect(editBody,).not.toContain("actor-aria",);
    });

    test("unknown ids keep the JSON 404 on both routes", async () => {
      const detailRes = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/worlds/does-not-exist/detail", {
          headers: { "Accept": "application/json", },
        },),
      );

      const editRes = await makeApp(db, "owner", "user",).handle(
        new Request("http://localhost/dynamic/characters/missing/edit-form", {
          headers: { "Accept": "application/json", },
        },),
      );

      expect(detailRes.status,).toBe(404,);
      expect(editRes.status,).toBe(404,);
    });

    test("the htmx fragments keep the denial empty-states byte-for-byte", async () => {
      const detailRes = await makeApp(db, "intruder", "user",).handle(
        new Request("http://localhost/dynamic/worlds/world-secret/detail", {
          headers: { "HX-Request": "true", },
        },),
      );

      expect(detailRes.status,).toBe(200,);
      expect(await detailRes.text(),).toContain("World not found",);

      const editRes = await makeApp(db, "intruder", "user",).handle(
        new Request("http://localhost/dynamic/characters/actor-aria/edit-form", {
          headers: { "HX-Request": "true", },
        },),
      );

      expect(editRes.status,).toBe(200,);
      const html = await editRes.text();
      expect(html,).toContain("Character not found",);
      expect(html,).not.toContain("character-edit-form",);
    });
  });

  /**
   * Direct loader-module exports: the route tests above exercise them through
   * the negotiated endpoints; these assertions name each export and pin the
   * load contract (denial is a Response + message, never data).
   */
  describe("detail/edit-form loader modules — direct exports", () => {
    test("world detail loader denies an inaccessible world and loads the view-model otherwise", async () => {
      const denied = await loadWorldDetailAccessedViewModel("world-secret", db, "intruder", "user",);
      expect(denied.ok,).toBe(false,);
      if (denied.ok) { return; }
      expect(denied.message,).toBe("World not found",);
      expect(denied.response,).toBeInstanceOf(Response,);

      const loaded = await loadWorldDetailAccessedViewModel("world-elm", db, "owner", "user",);
      expect(loaded.ok,).toBe(true,);
      if (!loaded.ok) { return; }
      expect(loaded.viewModel.name,).toBe("Elm",);
      expect(renderWorldDetailContent(loaded.viewModel,),).toContain("<h2>Elm</h2>",);
    });

    test("character edit-form loader is owner-only and carries no HTML strings", async () => {
      const denied = await loadCharacterEditFormViewModel("actor-aria", db, { userId: "intruder", userRole: "user", },);
      expect(denied.ok,).toBe(false,);
      if (denied.ok) { return; }
      expect(denied.message,).toBe("Character not found",);
      expect(denied.response,).toBeInstanceOf(Response,);

      const loaded = await loadCharacterEditFormViewModel("actor-aria", db, { userId: "owner", userRole: "user", },);
      expect(loaded.ok,).toBe(true,);
      if (!loaded.ok) { return; }
      expect(loaded.viewModel.characterId,).toBe("actor-aria",);
      expect(Object.hasOwn(loaded.viewModel, "avatarHtml",),).toBe(false,);
      expect(Object.hasOwn(loaded.viewModel, "avatarRemoveBtn",),).toBe(false,);
    });

    test("search loaders project the same scoped rows the htmx path serves", async () => {
      const characters = await loadCharactersSearchViewModel({
        database: db,
        params: new URLSearchParams("q=aria",),
        viewer: { userId: "owner", userRole: "user", },
      },);

      expect(characters.some((c,) => c.id === "actor-aria" && c.name === "Aria"),).toBe(true,);

      const worlds = await loadWorldsSearchViewModel({
        database: db,
        params: new URLSearchParams("q=elm",),
        actorId: "owner",
        actorRole: "user",
      },);

      expect(worlds.some((w,) => w.id === "world-elm"),).toBe(true,);
    });
  });
});

/** The JSON shape the chats list serves. */
interface ChatsListBody {
  chats: Array<{ id: string; name: string; isPinned: boolean }>;
  page: number;
  pageSize: number;
  total: number;
  hasMore: boolean;
}

/** The JSON shape the gallery grid/search serve. */
interface GalleryBody {
  assets: Array<{ id: string; filename: string; thumbUrl: string | null }>;
}

/** The JSON shape the characters grid serves. */
interface CharactersGridBody {
  characters: Array<{
    id: string;
    displayName: string;
    description: string;
    avatarUrl: string | null;
    reviewState: string;
  }>;
}

/**
 * Minimal HTML escaping mirroring `escapeHtml` — the parity test asserts the
 * markup renders the view-model's raw text escaped, not echoed verbatim.
 * @param str
 */
function escapeHtmlForTest(str: string,): string {
  return str
    .replaceAll("&", "&amp;",)
    .replaceAll("<", "&lt;",)
    .replaceAll(">", "&gt;",)
    .replaceAll('"', "&quot;",);
}
