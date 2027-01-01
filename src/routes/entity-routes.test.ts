/**
 * Tests for entity-routes factory (CRUD generator for child entities)
 *
 * Tests the generic factory using actor_notes as the concrete entity.
 * This covers the same code path used by actor_memories, actor_items,
 * actor_lore_entries, world_lore_entries, and story_items.
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { readdirSync, readFileSync, } from "node:fs";
import type { DB, } from "../db/schema";
import { createLogger, } from "../logger";
import { createTestDb, } from "../test-utils/create-test-db";
import { uid, } from "../utils";
import { createEntityRoutes, type EntityConfig, } from "./entity-routes";
import { checkOwnership, entityDb, entityPaths, readEntityAuth, readEntityParams, } from "./entity-routes/context";

const mockConfig = {} as any;

const NOTES_CONFIG: EntityConfig = {
  parentPrefix: "actors",
  parentParam: "actorId",
  entityPath: "notes",
  entityName: "Note",
  tableName: "actor_notes",
  parentFk: "actor_id",
  ownershipTable: "actors",
  ownershipFkColumn: "user_id",
  orderBy: [{ column: "created_at", dir: "desc", },],
  filterField: { param: "category", column: "category", },
  fieldMappings: {
    title: "title",
    content: "content",
    category: "category",
    pinned: "pinned",
    sortOrder: "sort_order",
  },
  jsonFields: [],
  defaults: { category: "general", pinned: "unpinned", sort_order: 0, },
  createRequired: ["title", "content",],
};

/**
 * @param db
 * @param userId
 * @param userRole
 */
function createApp(db: Kysely<DB>, userId: string | null, userRole: string | null = "user",): Elysia {
  return new Elysia({ name: "test-entity", },)
    .derive(() => ({ userId, userRole, }))
    .use(createEntityRoutes(NOTES_CONFIG, { database: db, config: mockConfig, },),) as unknown as Elysia;
}

describe("createEntityRoutes", () => {
  let db: Kysely<DB>;
  let actorId: string;
  const userId = uid();

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());

    // Seed user (required for actor FK)
    await db
      .insertInto("users",)
      .values({
        id: userId,
        username: `user-${userId}`,
        display_name: "Test User",
        role: "solo",
        status: "active",
        settings: "{}",
      },)
      .execute();

    // Seed actor (parent)
    actorId = uid();
    await db
      .insertInto("actors",)
      .values({
        id: actorId,
        actor_type: "character",
        display_name: "Test Actor",
        user_id: userId,
        owner_id: userId,
        agent_type: "ai",
        settings: "{}",
        import_spec: "{}",
      },)
      .execute();
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  // ── POST /api/actors/:id/notes ──────────────────────────────

  test("POST creates a note", async () => {
    const app = createApp(db, userId,);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ title: "My Note", content: "Body text", },),
      },),
    );

    expect(res.status,).toBe(201,);
    const body = (await res.json()) as { title: string; content: string; actor_id: string; id: string };
    expect(body.title,).toBe("My Note",);
    expect(body.content,).toBe("Body text",);
    expect(body.actor_id,).toBe(actorId,);
    expect(body.id,).toBeDefined();

    const row = await db
      .selectFrom("actor_notes",)
      .selectAll()
      .where("id", "=", body.id,)
      .executeTakeFirstOrThrow();

    expect(row.actor_id,).toBe(actorId,);
    expect(row.title,).toBe("My Note",);
    expect(row.content,).toBe("Body text",);
  });

  test("POST returns 400 when required field missing", async () => {
    const app = createApp(db, userId,);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ content: "No title", },),
      },),
    );

    expect(res.status,).toBe(400,);
  });

  test("POST returns 404 when parent not found", async () => {
    const app = createApp(db, userId,);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/nonexistent/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ title: "X", content: "Y", },),
      },),
    );

    expect(res.status,).toBe(404,);
  });

  test("POST returns 404 when user doesn't own parent", async () => {
    const app = createApp(db, "other-user-id",);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ title: "X", content: "Y", },),
      },),
    );

    expect(res.status,).toBe(404,);
  });

  // ── GET /api/actors/:id/notes ───────────────────────────────

  test("GET lists notes (paginated)", async () => {
    const app = createApp(db, userId,);
    const res = await app.handle(new Request(`http://localhost/api/actors/${actorId}/notes`,),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { data: unknown[]; pagination: { total: number; page: number } };
    expect(body.data,).toBeInstanceOf(Array,);
    expect(body.pagination,).toBeDefined();
    expect(body.pagination.total,).toBeGreaterThanOrEqual(1,);
    expect(body.pagination.page,).toBe(1,);
  });

  // Regression: the list route called `where()` on the immutable Kysely
  // builders and threw the returned builder away, so `?category=` was
  // silently ignored — the response carried every row of the parent while
  // the pagination total claimed the same unfiltered count.
  test("GET list applies the configured filterField query parameter", async () => {
    await db
      .insertInto("actor_notes",)
      .values([
        { id: uid(), actor_id: actorId, title: "combat note", content: "x", category: "combat", },
        { id: uid(), actor_id: actorId, title: "general note", content: "y", category: "general", },
      ],)
      .execute();

    const app = createApp(db, userId,);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes?category=combat`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as {
      data: Array<{ category: string }>;
      pagination: { total: number };
    };

    expect(body.data.length,).toBe(1,);
    expect(body.data[0]?.category,).toBe("combat",);
    expect(body.pagination.total,).toBe(1,);
  });

  test("GET returns 404 when parent not found", async () => {
    const app = createApp(db, userId,);
    const res = await app.handle(new Request(`http://localhost/api/actors/nonexistent/notes`,),);
    expect(res.status,).toBe(404,);
  });

  // ── GET /api/actors/:id/notes/:entityId ─────────────────────

  test("GET by ID returns specific note", async () => {
    // Create a note first
    const app = createApp(db, userId,);
    const noteCreate = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ title: "Find Me", content: "Here", },),
      },),
    );

    const created = (await noteCreate.json()) as { id: string };

    const res = await app.handle(new Request(`http://localhost/api/actors/${actorId}/notes/${created.id}`,),);
    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { title: string };
    expect(body.title,).toBe("Find Me",);
  });

  test("GET by ID returns 404 for nonexistent entity", async () => {
    const app = createApp(db, userId,);
    const res = await app.handle(new Request(`http://localhost/api/actors/${actorId}/notes/nonexistent`,),);
    expect(res.status,).toBe(404,);
  });

  // ── PUT /api/actors/:id/notes/:entityId ─────────────────────

  test("PUT updates a note", async () => {
    const app = createApp(db, userId,);
    const noteCreate = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ title: "Before", content: "Original", },),
      },),
    );

    const created = (await noteCreate.json()) as { id: string };

    // Use "content" field — EntityUpdateBody schema only allows name/content/type/data
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes/${created.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ content: "Updated content", },),
      },),
    );

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { content: string; title: string };
    expect(body.content,).toBe("Updated content",);
    expect(body.title,).toBe("Before",); // unchanged

    const row = await db
      .selectFrom("actor_notes",)
      .selectAll()
      .where("id", "=", created.id,)
      .executeTakeFirstOrThrow();

    expect(row.actor_id,).toBe(actorId,);
    expect(row.title,).toBe("Before",);
    expect(row.content,).toBe("Updated content",);
  });

  // Regression: `EntityUpdateBody` once lost `content`/`name`/`type`/`data`/`pinned`
  // to a botched edit. Elysia's `t.Object` ALLOWS extra properties but STRIPS
  // them, so the update silently no-ops and still answers 200 — the client's
  // edit is discarded with no error anywhere. Assert against the re-read ROW,
  // not the response echo, so the check cannot pass on a stale body.
  test("PUT does not silently drop a field the update schema omits", async () => {
    const app = createApp(db, userId,);
    const noteCreate = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ title: "Silent", content: "BEFORE", },),
      },),
    );

    expect(noteCreate.status,).toBe(201,);
    const { id, } = (await noteCreate.json()) as { id: string };

    const res = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ content: "AFTER", },),
      },),
    );

    expect(res.status,).toBe(200,);

    const row = await db.selectFrom("actor_notes",).select("content",).where("id", "=", id,)
      .executeTakeFirstOrThrow();

    expect(row.content,).toBe("AFTER",);
  });

  // Regression: the shared write schemas enumerate only a subset of the
  // columns the entity families map, and Elysia STRIPS everything else — so
  // actor-notes `title`/`category`/`sortOrder` (and item `quantity`, lore
  // `secondaryKeys`, …) could never be edited: the PUT answered 200 and
  // discarded the client's edit. Assert against the re-read ROW.
  test("PUT applies mapped fields the update schema does not enumerate", async () => {
    const app = createApp(db, userId,);
    const noteCreate = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ title: "Before", content: "Original", },),
      },),
    );

    expect(noteCreate.status,).toBe(201,);
    const { id, } = (await noteCreate.json()) as { id: string };

    const res = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes/${id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ title: "After", category: "story", sortOrder: 7, },),
      },),
    );

    expect(res.status,).toBe(200,);

    const row = await db
      .selectFrom("actor_notes",)
      .select(["title", "category", "sort_order",],)
      .where("id", "=", id,)
      .executeTakeFirstOrThrow();

    expect(row.title,).toBe("After",);
    expect(row.category,).toBe("story",);
    expect(row.sort_order,).toBe(7,);
  });

  test("PUT returns 404 for nonexistent entity", async () => {
    const app = createApp(db, userId,);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes/nonexistent`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ content: "X", },),
      },),
    );

    expect(res.status,).toBe(404,);
  });

  // ── DELETE /api/actors/:id/notes/:entityId ──────────────────

  test("DELETE removes a note", async () => {
    const app = createApp(db, userId,);
    const noteCreate = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ title: "Delete Me", content: "Gone", },),
      },),
    );

    const created = (await noteCreate.json()) as { id: string };

    const res = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes/${created.id}`, {
        method: "DELETE",
      },),
    );

    expect(res.status,).toBe(204,);

    // Verify gone
    const noteGet = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes/${created.id}`,),
    );

    expect(noteGet.status,).toBe(404,);
  });

  // NOTE: DELETE for nonexistent entity returns 204 (idempotent) — pre-existing
  // behavior in entity-routes factory: Kysely delete.execute() always returns
  // array of length 1, so the "not found" branch never triggers.
  test("DELETE is idempotent for nonexistent entity", async () => {
    const app = createApp(db, userId,);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes/nonexistent`, {
        method: "DELETE",
      },),
    );

    expect(res.status,).toBe(204,);
  });

  // ── GET pagination bounds ───────────────────────────────────

  test("GET rejects a negative page size with 400", async () => {
    const app = createApp(db, userId,);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes?pageSize=-1`,),
    );

    expect(res.status,).toBe(400,);
  });

  test("GET rejects a non-numeric page size with 400", async () => {
    const app = createApp(db, userId,);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes?pageSize=abc`,),
    );

    expect(res.status,).toBe(400,);
  });

  test("GET clamps an oversized page size and still paginates", async () => {
    const app = createApp(db, userId,);
    const res = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes?page=1&pageSize=999999`,),
    );

    expect(res.status,).toBe(200,);
    const body = (await res.json()) as { pagination: { page: number; pageSize: number } };
    expect(body.pagination.page,).toBe(1,);
    expect(body.pagination.pageSize,).toBe(100,);
  });

  // ── Ownership / Auth ────────────────────────────────────────

  test("all endpoints return 404 for non-owner user", async () => {
    const app = createApp(db, "unauthorized-user",);

    const list = await app.handle(new Request(`http://localhost/api/actors/${actorId}/notes`,),);
    expect(list.status,).toBe(404,);

    const create = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ title: "X", content: "Y", },),
      },),
    );

    expect(create.status,).toBe(404,);
  });

  test("admin role can access any parent's notes", async () => {
    const app = createApp(db, "some-other-user", "admin",);
    const res = await app.handle(new Request(`http://localhost/api/actors/${actorId}/notes`,),);
    expect(res.status,).toBe(200,);
  });

  test("all endpoints return 404 for an anonymous caller", async () => {
    const app = createApp(db, null, null,);

    const list = await app.handle(new Request(`http://localhost/api/actors/${actorId}/notes`,),);
    expect(list.status,).toBe(404,);

    const get = await app.handle(new Request(`http://localhost/api/actors/${actorId}/notes/nonexistent`,),);
    expect(get.status,).toBe(404,);

    const create = await app.handle(
      new Request(`http://localhost/api/actors/${actorId}/notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ title: "X", content: "Y", },),
      },),
    );

    expect(create.status,).toBe(404,);
  });

  test("entityDb exposes the config-driven table boundary", async () => {
    const rows = await entityDb(db,).selectFrom("actors",).selectAll().execute();
    expect(rows.length,).toBeGreaterThan(0,);
  });
});

describe("entityPaths", () => {
  test("uses the configured parentParam", () => {
    const paths = entityPaths(NOTES_CONFIG,);
    expect(paths.parentParam,).toBe("actorId",);
    expect(paths.basePath,).toBe("/api/actors/:actorId/notes",);
    expect(paths.withIdPath,).toBe("/api/actors/:actorId/notes/:entityId",);
  });

  test("defaults parentParam to id when omitted", () => {
    const paths = entityPaths({ ...NOTES_CONFIG, parentParam: undefined, },);
    expect(paths.parentParam,).toBe("id",);
    expect(paths.withIdPath.endsWith("/:entityId",),).toBe(true,);
    expect(paths.basePath,).toBe("/api/actors/:id/notes",);
  });

  test("threads basePathPrefix into basePath", () => {
    const paths = entityPaths(NOTES_CONFIG, "/api/v1",);
    expect(paths.basePath,).toBe("/api/v1/actors/:actorId/notes",);
    expect(paths.withIdPath,).toBe("/api/v1/actors/:actorId/notes/:entityId",);
  });
});

describe("checkOwnership", () => {
  let db: Kysely<DB>;
  let actorId: string;
  const ownerId = uid();
  const strangerId = uid();

  beforeAll(async () => {
    createLogger({ level: "error", },);
    ({ db, } = await createTestDb());

    for (const id of [ownerId, strangerId,]) {
      await db
        .insertInto("users",)
        .values({
          id,
          username: `user-${id}`,
          display_name: "Ownership User",
          role: "solo",
          status: "active",
          settings: "{}",
        },)
        .execute();
    }

    actorId = uid();
    await db
      .insertInto("actors",)
      .values({
        id: actorId,
        actor_type: "character",
        display_name: "Owned Actor",
        user_id: ownerId,
        owner_id: ownerId,
        agent_type: "ai",
        settings: "{}",
        import_spec: "{}",
      },)
      .execute();
  },);

  afterAll(async () => {
    await db.destroy();
  },);

  test("delegates to config.checkOwnership and returns its boolean", async () => {
    const captured: {
      parentId: string;
      _entityId: string | null;
      userId: string | null;
      userRole: string | null;
    }[] = [];

    const config: EntityConfig = {
      ...NOTES_CONFIG,
      checkOwnership: async (opts,) => {
        captured.push({
          parentId: opts.parentId,
          _entityId: opts._entityId,
          userId: opts.userId,
          userRole: opts.userRole,
        },);

        return true;
      },
    };

    const result = await checkOwnership(db, config, "parent-1", "user-1", "user",);

    expect(result,).toBe(true,);
    expect(captured,).toHaveLength(1,);
    expect(captured[0]!._entityId,).toBeNull();
    expect(captured[0]!.parentId,).toBe("parent-1",);
    expect(captured[0]!.userId,).toBe("user-1",);
    expect(captured[0]!.userRole,).toBe("user",);
  });

  test("returns false verbatim when the callback denies", async () => {
    const config: EntityConfig = {
      ...NOTES_CONFIG,
      checkOwnership: async () => false,
    };

    expect(await checkOwnership(db, config, "parent-1", "user-1", "user",),).toBe(false,);
  });

  test("owner passes the ownership check", async () => {
    expect(await checkOwnership(db, NOTES_CONFIG, actorId, ownerId, "user",),).toBe(true,);
  });

  test("non-owner non-admin fails the ownership check", async () => {
    expect(await checkOwnership(db, NOTES_CONFIG, actorId, strangerId, "user",),).toBe(false,);
  });

  test("admin bypasses ownership for a foreign row", async () => {
    expect(await checkOwnership(db, NOTES_CONFIG, actorId, strangerId, "admin",),).toBe(true,);
  });

  test("missing parent row fails the ownership check", async () => {
    expect(await checkOwnership(db, NOTES_CONFIG, "missing-parent", ownerId, "user",),).toBe(false,);
  });
});

describe("entity route boundary", () => {
  test("no entity route source file casts to `any`", () => {
    const offenders = readdirSync(new URL("./entity-routes/", import.meta.url,),)
      .filter((name,) => name.endsWith(".ts",))
      .filter((name,) =>
        readFileSync(new URL(`./entity-routes/${name}`, import.meta.url,), "utf8",).includes("as any",)
      );

    expect(offenders,).toEqual([],);
  });

  test("readEntityAuth narrows the context auth fields", () => {
    expect(readEntityAuth({ userId: "u1", userRole: "admin", },),).toEqual({ userId: "u1", userRole: "admin", },);
    expect(readEntityAuth({ userId: 42, userRole: null, },),).toEqual({ userId: null, userRole: null, },);
    expect(readEntityAuth({},),).toEqual({ userId: null, userRole: null, },);
  });

  test("readEntityParams keeps only the string params", () => {
    expect(readEntityParams({ actorId: "a1", entityId: "e1", },),).toEqual({ actorId: "a1", entityId: "e1", },);
    expect(readEntityParams({ actorId: 7, },),).toEqual({},);
  });
});
