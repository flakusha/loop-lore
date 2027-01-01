/**
 * Unit tests for gm-notes routes (whitenotes + shadow notes CRUD).
 *
 * Covers auth (401), access control (403), create/list/reveal/delete,
 * and validation (400).
 */
import { OptionalKind, } from "@sinclair/typebox";
import { Value, } from "@sinclair/typebox/value";
import { describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import { type Kysely, sql, } from "kysely";
import {
  MessageRole,
  ShadowNoteType,
  ShadowNoteVisibility,
  WhiteneoteType,
} from "../db/enums";
import type { DB, } from "../db/schema";
import { createTestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChats,
  insertMessages,
  insertShadowNotes,
  insertUsers,
  insertWorlds,
} from "../test-utils/insert-helpers";
import { gmNotesRoutes, } from "./gm-notes";
import { injectShadowRevealNarration, } from "./gm-notes/narration";
import { RevealBody, } from "./gm-notes/schemas";

const BASE = "http://localhost";

/** Full-schema test DB with a chat owned by owner-1. */
async function setup(): Promise<Kysely<DB>> {
  const { db, } = await createTestDb();
  await insertUsers(db, "owner", "Owner", { id: "owner-1", } as any,);
  await insertUsers(db, "other", "Other", { id: "other-1", } as any,);
  await insertWorlds(db, "owner-1", "Test World", { id: "world-1", } as any,);
  await insertChats(
    db,
    "GM Chat",
    "owner-1",
    { id: "11111111-1111-4111-8111-111111111111", world_id: "world-1", } as any,
  );

  return db;
}

/**
 * Bare app (no auth context) or with derived userId/userRole.
 * @param db
 * @param userId
 * @param userRole
 */
function makeApp(db: Kysely<DB>, userId?: string, userRole?: string,) {
  const app = new Elysia();
  if (userId) {
    app.derive(() => ({ userId, userRole, }));
  }

  return app.use(gmNotesRoutes({ database: db, config: {} as any, },),);
}

/**
 * @param res
 */
function getJson<T,>(res: Response,): Promise<T> {
  return res.json() as Promise<T>;
}

describe("gmNotesRoutes", () => {
  test("requires auth for all endpoints", async () => {
    const db = await setup();
    const app = makeApp(db,);

    const paths = [
      ["GET", "/api/chats/11111111-1111-4111-8111-111111111111/whitenotes", undefined,],
      ["POST", "/api/chats/11111111-1111-4111-8111-111111111111/whitenotes", { type: "tone", content: "Eerie", },],
      ["GET", "/api/chats/11111111-1111-4111-8111-111111111111/shadow-notes", undefined,],
      ["POST", "/api/chats/11111111-1111-4111-8111-111111111111/shadow-notes", {
        type: "foreshadowing",
        content: "Secret",
      },],
      [
        "POST",
        "/api/chats/11111111-1111-4111-8111-111111111111/shadow-notes/00000000-0000-4000-8000-000000000000/reveal",
        undefined,
      ],
      [
        "DELETE",
        "/api/chats/11111111-1111-4111-8111-111111111111/shadow-notes/00000000-0000-4000-8000-000000000000",
        undefined,
      ],
    ] as const;

    for (const [method, path, body,] of paths) {
      const res = await app.handle(
        new Request(`${BASE}${path}`, {
          method,
          headers: body ? { "Content-Type": "application/json", } : undefined,
          body: body ? JSON.stringify(body,) : undefined,
        },),
      );

      expect(res.status, `expected 401 for ${method} ${path}`,).toBe(401,);
    }
  });

  test("non-member without admin role gets 403", async () => {
    const db = await setup();
    const app = makeApp(db, "other-1",);

    const res = await app.handle(
      new Request(`${BASE}/api/chats/11111111-1111-4111-8111-111111111111/whitenotes`,),
    );

    expect(res.status,).toBe(403,);
  });

  test("fractional pagination on note lists is floored instead of 500ing", async () => {
    const db = await setup();
    const app = makeApp(db, "owner-1", "admin",);
    for (const path of ["whitenotes", "shadow-notes",]) {
      const res = await app.handle(
        new Request(`${BASE}/api/chats/11111111-1111-4111-8111-111111111111/${path}?page=1.5&pageSize=2.5`,),
      );

      expect(res.status,).toBe(200,);
      const body = await getJson<{ page: number; pageSize: number }>(res,);
      expect(body.page,).toBe(1,);
      expect(body.pageSize,).toBe(2,);
    }
  });

  test("shadow note create → list → reveal → delete lifecycle", async () => {
    const db = await setup();
    const app = makeApp(db, "owner-1",);

    // Create
    const created = await app.handle(
      new Request(`${BASE}/api/chats/11111111-1111-4111-8111-111111111111/shadow-notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ type: "world_secret", content: "The king is a lich.", },),
      },),
    );

    expect(created.status,).toBe(201,);
    const { id, } = await getJson<{ id: string }>(created,);
    expect(id,).toBeTruthy();

    // List
    const listed = await app.handle(
      new Request(`${BASE}/api/chats/11111111-1111-4111-8111-111111111111/shadow-notes`,),
    );

    expect(listed.status,).toBe(200,);
    const list = await getJson<{ items: { id: string; status: string; content: string }[]; total: number }>(listed,);
    expect(list.total,).toBe(1,);
    expect(list.items[0]!.content,).toBe("The king is a lich.",);
    expect(list.items[0]!.status,).toBe("hidden",);

    // Reveal
    const revealed = await app.handle(
      new Request(`${BASE}/api/chats/11111111-1111-4111-8111-111111111111/shadow-notes/${id}/reveal`, {
        method: "POST",
      },),
    );

    expect(revealed.status,).toBe(204,);

    const after = await getJson<{ items: { status: string }[] }>(
      await app.handle(
        new Request(`${BASE}/api/chats/11111111-1111-4111-8111-111111111111/shadow-notes`,),
      ),
    );

    expect(after.items[0]!.status,).toBe("revealed",);

    // Delete
    const del = await app.handle(
      new Request(`${BASE}/api/chats/11111111-1111-4111-8111-111111111111/shadow-notes/${id}`, { method: "DELETE", },),
    );

    expect(del.status,).toBe(204,);

    // Delete again → 404
    const delAgain = await app.handle(
      new Request(`${BASE}/api/chats/11111111-1111-4111-8111-111111111111/shadow-notes/${id}`, { method: "DELETE", },),
    );

    expect(delAgain.status,).toBe(404,);
  });

  test("shadow note create honors visibility (hidden reachable, default user_visible)", async () => {
    const db = await setup();
    const app = makeApp(db, "owner-1",);
    const url = `${BASE}/api/chats/11111111-1111-4111-8111-111111111111/shadow-notes`;

    const hidden = await app.handle(
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ type: "world_secret", content: "GM only.", visibility: "hidden", },),
      },),
    );

    expect(hidden.status,).toBe(201,);

    const shared = await app.handle(
      new Request(url, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ type: "foreshadowing", content: "Shared one.", },),
      },),
    );

    expect(shared.status,).toBe(201,);

    const listed = await app.handle(new Request(url,),);
    const list = await getJson<{ items: { content: string; visibility: string }[] }>(listed,);
    const byContent = new Map(list.items.map((i,) => [i.content, i.visibility,] as const),);
    expect(byContent.get("GM only.",),).toBe("hidden",);
    expect(byContent.get("Shared one.",),).toBe("user_visible",);
  });

  test("whitenote create with priority + list ordering", async () => {
    const db = await setup();
    const app = makeApp(db, "owner-1",);

    for (
      const [priority, content,] of [
        [3, "Low priority.",],
        [8, "High priority.",],
      ] as const
    ) {
      const res = await app.handle(
        new Request(`${BASE}/api/chats/11111111-1111-4111-8111-111111111111/whitenotes`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ type: "tone", content, priority, scope: "scene", },),
        },),
      );

      expect(res.status,).toBe(201,);
    }

    const listed = await app.handle(
      new Request(`${BASE}/api/chats/11111111-1111-4111-8111-111111111111/whitenotes`,),
    );

    const list = await getJson<{ items: { priority: number; content: string }[] }>(listed,);
    expect(list.items[0]!.content,).toBe("High priority.",);
    expect(list.items[1]!.content,).toBe("Low priority.",);
  });

  test("rejects invalid body (empty content, bad type) with 422", async () => {
    const db = await setup();
    const app = makeApp(db, "owner-1",);

    const empty = await app.handle(
      new Request(`${BASE}/api/chats/11111111-1111-4111-8111-111111111111/whitenotes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ type: "tone", content: "", },),
      },),
    );

    expect(empty.status,).toBe(422,);

    const badType = await app.handle(
      new Request(`${BASE}/api/chats/11111111-1111-4111-8111-111111111111/shadow-notes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ type: "not-a-type", content: "x", },),
      },),
    );

    expect(badType.status,).toBe(422,);
  });

  test("404 for unknown chat and unknown note id", async () => {
    const db = await setup();
    const app = makeApp(db, "owner-1",);

    const unknownChat = await app.handle(
      new Request(`${BASE}/api/chats/00000000-0000-4000-8000-000000000000/whitenotes`,),
    );

    expect(unknownChat.status,).toBe(403,); // checkChatAccess maps missing chat → forbidden

    const missing = await app.handle(
      new Request(
        `${BASE}/api/chats/11111111-1111-4111-8111-111111111111/whitenotes/00000000-0000-4000-8000-000000000000`,
        { method: "DELETE", },
      ),
    );

    expect(missing.status,).toBe(404,);
  });

  test("shadow note trigger_condition round-trips verbatim", async () => {
    const db = await setup();
    const app = makeApp(db, "owner-1",);
    const chatPath = `${BASE}/api/chats/11111111-1111-4111-8111-111111111111/shadow-notes`;

    const withTrigger = await app.handle(
      new Request(chatPath, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          type: "foreshadowing",
          content: "The well whispers at midnight.",
          triggerCondition: "when the player enters the crypt",
        },),
      },),
    );

    expect(withTrigger.status,).toBe(201,);

    const withoutTrigger = await app.handle(
      new Request(chatPath, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ type: "consequence", content: "Bare note.", },),
      },),
    );

    expect(withoutTrigger.status,).toBe(201,);

    const list = await getJson<{
      items: { content: string; trigger_condition: string | null }[];
    }>(await app.handle(new Request(chatPath,),),);

    const whispered = list.items.find((n,) => n.content === "The well whispers at midnight.")!;
    expect(whispered.trigger_condition,).toBe("when the player enters the crypt",);

    const bare = list.items.find((n,) => n.content === "Bare note.")!;
    expect(bare.trigger_condition,).toBeNull();
  });

  test("whitenote message_id scoping rejects dangling references", async () => {
    const db = await setup();
    await insertActors(
      db,
      "Narrator",
      { id: "narrator-1", actor_type: "narrator", agent_type: "narrator", } as never,
    );

    const messageId = await insertMessages(
      db,
      "11111111-1111-4111-8111-111111111111",
      "narrator-1",
      MessageRole.System,
      "The door creaks open.",
    );

    const app = makeApp(db, "owner-1",);
    const chatPath = `${BASE}/api/chats/11111111-1111-4111-8111-111111111111/whitenotes`;

    const anchored = await app.handle(
      new Request(chatPath, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          type: "tone",
          content: "Eerie near the door.",
          messageId,
        },),
      },),
    );

    expect(anchored.status,).toBe(201,);

    const dangling = await app.handle(
      new Request(chatPath, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          type: "tone",
          content: "Dangling anchor.",
          messageId: "00000000-0000-4000-8000-000000000009",
        },),
      },),
    );

    expect(dangling.status,).toBe(404,);

    // A real message from ANOTHER chat is not a valid anchor either.
    await insertChats(
      db,
      "Other Chat",
      "owner-1",
      { id: "22222222-2222-4222-8222-222222222222", world_id: "world-1", } as any,
    );

    const foreignMessageId = await insertMessages(
      db,
      "22222222-2222-4222-8222-222222222222",
      "narrator-1",
      MessageRole.System,
      "Belongs elsewhere.",
    );

    const foreign = await app.handle(
      new Request(chatPath, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          type: "tone",
          content: "Cross-chat anchor.",
          messageId: foreignMessageId,
        },),
      },),
    );

    expect(foreign.status,).toBe(404,);

    const list = await getJson<{
      items: { content: string; message_id: string | null }[];
    }>(await app.handle(new Request(chatPath,),),);

    const anchoredRow = list.items.find((n,) => n.content === "Eerie near the door.")!;
    expect(anchoredRow.message_id,).toBe(messageId,);

    const unscoped = list.items.find((n,) => n.content === "High priority.");
    expect(unscoped,).toBeUndefined();
  });

  test("whitenote without messageId stays chat-scoped (null)", async () => {
    const db = await setup();
    const app = makeApp(db, "owner-1",);

    const created = await app.handle(
      new Request(`${BASE}/api/chats/11111111-1111-4111-8111-111111111111/whitenotes`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ type: "tone", content: "Chat-scoped.", },),
      },),
    );

    expect(created.status,).toBe(201,);

    const list = await getJson<{ items: { message_id: string | null }[] }>(
      await app.handle(
        new Request(`${BASE}/api/chats/11111111-1111-4111-8111-111111111111/whitenotes`,),
      ),
    );

    expect(list.items[0]!.message_id,).toBeNull();
  });

  test("reveal appends revealed_to ids with dedupe (empty body tolerated)", async () => {
    const db = await setup();
    const app = makeApp(db, "owner-1",);
    const chatPath = `${BASE}/api/chats/11111111-1111-4111-8111-111111111111/shadow-notes`;

    const created = await app.handle(
      new Request(chatPath, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ type: "world_secret", content: "The king is a lich.", },),
      },),
    );

    const { id, } = await getJson<{ id: string }>(created,);

    const reveal = (revealedTo?: string[],): Request =>
      new Request(`${chatPath}/${id}/reveal`, {
        method: "POST",
        headers: revealedTo ? { "Content-Type": "application/json", } : undefined,
        body: revealedTo ? JSON.stringify({ revealedTo, },) : undefined,
      },);

    expect((await app.handle(reveal(),)).status,).toBe(204,);
    expect((await app.handle(reveal(["char-1", "char-2",],),)).status,).toBe(204,);
    expect((await app.handle(reveal(["char-2", "char-3",],),)).status,).toBe(204,);

    const list = await getJson<{
      items: { id: string; revealed_to: string[] | null }[];
    }>(await app.handle(new Request(chatPath,),),);

    const note = list.items.find((n,) => n.id === id)!;
    expect(note.revealed_to,).toEqual(["char-1", "char-2", "char-3",],);
  });

  test("gm_only reveal updates the row but emits NO narration message", async () => {
    const db = await setup();
    // Real narrator actor so any narration call would actually insert.
    await insertActors(
      db,
      "Narrator",
      { id: "narrator-1", actor_type: "narrator", agent_type: "narrator", } as never,
    );

    const noteId = await insertShadowNotes(
      db,
      "11111111-1111-4111-8111-111111111111",
      ShadowNoteType.WorldSecret,
      "GM-only: the king is a lich.",
      "2026-08-01T00:00:00Z",
      { visibility: ShadowNoteVisibility.Hidden, },
    );

    const app = makeApp(db, "owner-1",);
    const chatId = "11111111-1111-4111-8111-111111111111";

    const revealed = await app.handle(
      new Request(`${BASE}/api/chats/${chatId}/shadow-notes/${noteId}/reveal`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ revealedTo: ["char-1",], },),
      },),
    );

    expect(revealed.status,).toBe(204,);

    const row = await db
      .selectFrom("shadow_notes",)
      .select(["status", "visibility", "revealed_to",],)
      .where("id", "=", noteId,)
      .executeTakeFirst();

    expect(row?.status,).toBe("revealed",);
    // Invariant: revealed notes sit on the user-visible surface.
    expect(row?.visibility,).toBe("user_visible",);
    expect(JSON.parse(row?.revealed_to ?? "[]",),).toEqual(["char-1",],);

    // The leak: gm_only content must never reach the player-visible surface.
    const messages = await db
      .selectFrom("messages",)
      .select("id",)
      .where("chat_id", "=", chatId,)
      .execute();

    expect(messages,).toHaveLength(0,);
  });

  test("user_visible reveal emits a narration message", async () => {
    const db = await setup();
    await insertActors(
      db,
      "Narrator",
      { id: "narrator-1", actor_type: "narrator", agent_type: "narrator", } as never,
    );

    const app = makeApp(db, "owner-1",);
    const chatId = "11111111-1111-4111-8111-111111111111";
    const chatPath = `${BASE}/api/chats/${chatId}/shadow-notes`;

    const created = await app.handle(
      new Request(chatPath, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          type: "world_secret",
          content: "The well whispers at midnight.",
        },),
      },),
    );

    const { id, } = await getJson<{ id: string }>(created,);

    const revealed = await app.handle(new Request(`${chatPath}/${id}/reveal`, { method: "POST", },),);
    expect(revealed.status,).toBe(204,);

    const narration = await db
      .selectFrom("messages",)
      .selectAll()
      .where("chat_id", "=", chatId,)
      .execute();

    expect(narration,).toHaveLength(1,);
    expect(narration[0]!.content,).toContain("The well whispers at midnight.",);
  });

  test("narration failure rolls the reveal back and the note stays hidden", async () => {
    const db = await setup();
    await insertActors(
      db,
      "Narrator",
      { id: "narrator-1", actor_type: "narrator", agent_type: "narrator", } as never,
    );

    const chatId = "11111111-1111-4111-8111-111111111111";
    const chatPath = `${BASE}/api/chats/${chatId}/shadow-notes`;
    const noteId = await insertShadowNotes(
      db,
      chatId,
      ShadowNoteType.WorldSecret,
      "The well whispers at midnight.",
      "2026-08-01T00:00:00Z",
      { visibility: ShadowNoteVisibility.UserVisible, },
    );

    await sql`CREATE TRIGGER fail_narration BEFORE INSERT ON messages BEGIN SELECT RAISE(ABORT, 'injected narration failure'); END`
      .execute(db,);

    const app = makeApp(db, "owner-1",);
    const revealed = await app.handle(
      new Request(`${chatPath}/${noteId}/reveal`, { method: "POST", },),
    );

    expect(revealed.status,).toBe(500,);

    const row = await db
      .selectFrom("shadow_notes",)
      .select(["status", "visibility",],)
      .where("id", "=", noteId,)
      .executeTakeFirst();

    expect(row?.status,).toBe("hidden",);
    expect(row?.visibility,).toBe("user_visible",);

    const messages = await db
      .selectFrom("messages",)
      .select("id",)
      .where("chat_id", "=", chatId,)
      .execute();

    expect(messages,).toHaveLength(0,);

    // Once narration can succeed again, the retried reveal completes.
    await sql`DROP TRIGGER fail_narration`.execute(db,);
    const retried = await app.handle(
      new Request(`${chatPath}/${noteId}/reveal`, { method: "POST", },),
    );

    expect(retried.status,).toBe(204,);
    const narrated = await db
      .selectFrom("messages",)
      .select("id",)
      .where("chat_id", "=", chatId,)
      .execute();

    expect(narrated,).toHaveLength(1,);
  });

  test("RevealBody schema: revealedTo is an optional array of strings", () => {
    // The body itself is optional (bare reveal without payload is valid;
    // Elysia enforces that at the body layer — the marker lives on the
    // schema, and raw Value.Check treats top-level undefined as invalid).
    const schema = RevealBody as unknown as Record<symbol, unknown>;
    expect(schema[OptionalKind],).toBe("Optional",);

    expect(Value.Check(RevealBody, {},),).toBe(true,);
    expect(Value.Check(RevealBody, { revealedTo: ["char-1", "char-2",], },),).toBe(true,);
    expect(Value.Check(RevealBody, { revealedTo: [], },),).toBe(true,);
    // Shape violations.
    expect(Value.Check(RevealBody, { revealedTo: "char-1", },),).toBe(false,);
    expect(Value.Check(RevealBody, { revealedTo: [1,], },),).toBe(false,);
    expect(Value.Check(RevealBody, { revealedTo: ["",], },),).toBe(false,);
  });

  test("reveal survives hostile revealed_to JSON already in the DB", async () => {
    const db = await setup();
    const app = makeApp(db, "owner-1",);
    const chatPath = `${BASE}/api/chats/11111111-1111-4111-8111-111111111111/shadow-notes`;

    const created = await app.handle(
      new Request(chatPath, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ type: "world_secret", content: "Hostile json.", },),
      },),
    );

    const { id, } = await getJson<{ id: string }>(created,);

    // An object where an array belongs must not 500 (uncatched spread of a
    // non-iterable) — it is treated as no prior audience.
    await db
      .updateTable("shadow_notes",)
      .set({ revealed_to: JSON.stringify({ a: 1, },), },)
      .where("id", "=", id,)
      .execute();

    const revealed = await app.handle(
      new Request(`${chatPath}/${id}/reveal`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ revealedTo: ["char-9",], },),
      },),
    );

    expect(revealed.status,).toBe(204,);

    // A bare string must not silently char-split into an audience of
    // single characters either.
    await db
      .updateTable("shadow_notes",)
      .set({ revealed_to: JSON.stringify("solo",), },)
      .where("id", "=", id,)
      .execute();

    const revealedAgain = await app.handle(
      new Request(`${chatPath}/${id}/reveal`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ revealedTo: ["char-8",], },),
      },),
    );

    expect(revealedAgain.status,).toBe(204,);

    const row = await db
      .selectFrom("shadow_notes",)
      .select("revealed_to",)
      .where("id", "=", id,)
      .executeTakeFirst();

    expect(JSON.parse(row?.revealed_to ?? "[]",),).toEqual(["char-8",],);
  });

  test("trigger_condition is bounded and control characters are stripped", async () => {
    const db = await setup();
    const app = makeApp(db, "owner-1",);
    const chatPath = `${BASE}/api/chats/11111111-1111-4111-8111-111111111111/shadow-notes`;

    // > 512 chars -> rejected at the schema.
    const tooLong = await app.handle(
      new Request(chatPath, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          type: "foreshadowing",
          content: "Bounded trigger.",
          triggerCondition: "x".repeat(513,),
        },),
      },),
    );

    expect(tooLong.status,).toBe(422,);

    // Control characters (C0 + DEL) are stripped before storage.
    const sanitized = await app.handle(
      new Request(chatPath, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          type: "foreshadowing",
          content: "Sanitized trigger.",
          triggerCondition: "when\u0001the\u0007bell\u007Frings",
        },),
      },),
    );

    expect(sanitized.status,).toBe(201,);

    const list = await getJson<{
      items: { content: string; trigger_condition: string | null }[];
    }>(await app.handle(new Request(chatPath,),),);

    const row = list.items.find((n,) => n.content === "Sanitized trigger.")!;
    expect(row.trigger_condition,).toBe("whenthebellrings",);
  });

  test("re-revealing an already-revealed note does not re-narrate", async () => {
    const db = await setup();
    await insertActors(
      db,
      "Narrator",
      { id: "narrator-1", actor_type: "narrator", agent_type: "narrator", } as never,
    );

    const app = makeApp(db, "owner-1",);
    const chatId = "11111111-1111-4111-8111-111111111111";
    const chatPath = `${BASE}/api/chats/${chatId}/shadow-notes`;

    const created = await app.handle(
      new Request(chatPath, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({
          type: "world_secret",
          content: "Narrate once only.",
        },),
      },),
    );

    const { id, } = await getJson<{ id: string }>(created,);

    const revealPath = `${chatPath}/${id}/reveal`;
    await app.handle(new Request(revealPath, { method: "POST", },),);
    await app.handle(
      new Request(revealPath, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ revealedTo: ["char-2",], },),
      },),
    );

    const narration = await db
      .selectFrom("messages",)
      .select("id",)
      .where("chat_id", "=", chatId,)
      .execute();

    expect(narration,).toHaveLength(1,);

    // The re-reveal still appended the new audience id.
    const row = await db
      .selectFrom("shadow_notes",)
      .select("revealed_to",)
      .where("id", "=", id,)
      .executeTakeFirst();

    expect(JSON.parse(row?.revealed_to ?? "[]",),).toEqual(["char-2",],);
  });

  test("enum values accepted for both note types", async () => {
    const db = await setup();
    const app = makeApp(db, "owner-1",);

    for (const type of Object.values(ShadowNoteType,)) {
      const res = await app.handle(
        new Request(`${BASE}/api/chats/11111111-1111-4111-8111-111111111111/shadow-notes`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ type, content: `note ${type}`, },),
        },),
      );

      expect(res.status,).toBe(201,);
    }

    for (const type of Object.values(WhiteneoteType,)) {
      const res = await app.handle(
        new Request(`${BASE}/api/chats/11111111-1111-4111-8111-111111111111/whitenotes`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: JSON.stringify({ type, content: `note ${type}`, },),
        },),
      );

      expect(res.status,).toBe(201,);
    }
  });
});

describe("injectShadowRevealNarration", () => {
  test("no narrator actor -> no-op (no messages rows)", async () => {
    const db = await setup();

    await injectShadowRevealNarration(
      db,
      "11111111-1111-4111-8111-111111111111",
      "Unheard narration.",
    );

    const messages = await db
      .selectFrom("messages",)
      .select("id",)
      .execute();

    expect(messages,).toHaveLength(0,);
  });

  test("with narrator actor -> inserts a narration message", async () => {
    const db = await setup();
    await insertActors(
      db,
      "Narrator",
      { id: "narrator-1", actor_type: "narrator", agent_type: "narrator", } as never,
    );

    const chatId = "11111111-1111-4111-8111-111111111111";

    await injectShadowRevealNarration(db, chatId, "The secret is out.",);

    const messages = await db
      .selectFrom("messages",)
      .selectAll()
      .where("chat_id", "=", chatId,)
      .execute();

    expect(messages,).toHaveLength(1,);
    expect(messages[0]!.content,).toContain("[Shadow Revealed] The secret is out.",);
    expect(messages[0]!.content_type,).toBe("narration",);
    expect(messages[0]!.visibility,).toBe("visible",);
  });
});
