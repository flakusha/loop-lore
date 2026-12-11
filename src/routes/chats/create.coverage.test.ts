// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Coverage tests for chat creation variant wiring.
 *
 * Pins the trust boundary of the optional `variant` field on
 * `POST /api/chats`: an unknown variant is rejected, a supplied triple must
 * agree with `VARIANT_DEFAULTS`, and the variant default is what actually
 * lands in the `chats` row (`type`, `mode`, `gm_config`).
 */
import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { VARIANT_DEFAULTS, } from "../../chat/types/variants";
import type { Config, } from "../../config/schema";
import { initSmk, } from "../../crypto/smk";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActorMemories, insertActors, insertUsers, } from "../../test-utils/insert-helpers";
import { onValidationError, } from "../../validation";
import { chatsRoutes, } from "./index";

const testConfig = {
  assistant: { enabled: false, },
  encryption: { compressThreshold: 1024, compressAlgorithm: "gzip", },
  generation: { providers: { openaiCompatible: [], }, defaultProvider: null, },
  nsfw: { allowNsfw: true, nsfwMinAge: 18, },
} as unknown as Config;

const USER_ID = "variant-creator";

// New chats default to the `standard` tier, which needs the server master key.
const WITH_SMK = {
  serverEncryptionKey: "d".repeat(64,),
  required: false,
  compressThreshold: 1024,
  compressAlgorithm: "gzip" as const,
};

const WITHOUT_SMK = { required: false, compressThreshold: 1024, compressAlgorithm: "gzip" as const, };

beforeAll(async () => {
  await initSmk(WITH_SMK,);
},);

afterAll(async () => {
  await initSmk(WITHOUT_SMK,);
},);

/** Seed the session user plus its actor row (both are FKs on `chats`). */
async function seed(db: Kysely<DB>,): Promise<void> {
  await insertUsers(db, "variant-creator", "Creator", { id: USER_ID, } as never,);
  await insertActors(db, "Creator", { id: USER_ID, user_id: USER_ID, owner_id: USER_ID, } as never,);
}

/**
 * Build the chats plugin with a fixed session identity injected.
 * @param db
 * @param userId
 */
function makeApp(db: Kysely<DB>, userId: string | null,) {
  // Same error boundary as the root app (src/elysia-app.ts).
  return new Elysia()
    .onError((ctx: any,) => onValidationError("UNKNOWN", ctx.error, ctx.set,))
    .derive({ as: "scoped", }, () => ({ userId, userRole: "user", }),)
    .use(chatsRoutes({ database: db, config: testConfig, },),);
}

/** POST a chat-creation body and return the response. */
function postChat(
  app: { handle(request: Request,): Promise<Response> },
  body: Record<string, unknown>,
): Promise<Response> {
  return app.handle(
    new Request("http://localhost/api/chats", {
      method: "POST",
      headers: { "Content-Type": "application/json", },
      body: JSON.stringify(body,),
    },),
  );
}

/** Read the single chat row created by a request. */
async function loadChat(db: Kysely<DB>, name: string,) {
  return await db
    .selectFrom("chats",)
    .select(["type", "mode", "purpose", "gm_config", "max_turns", "auto_advance", "prompt_override",],)
    .where("name", "=", name,)
    .executeTakeFirst();
}

describe("chats/create — variant taxonomy wiring", () => {
  test("unauthenticated create is 401 and writes no chat row", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await postChat(makeApp(db, null,), { name: "No session", },);

    expect(res.status,).toBe(401,);
    expect(await loadChat(db, "No session",),).toBeUndefined();
    await db.destroy();
  });

  test("unknown variant is rejected before any write", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Bad variant",
      variant: "not_a_variant",
    },);

    expect(res.status,).toBe(400,);
    expect(await loadChat(db, "Bad variant",),).toBeUndefined();
    await db.destroy();
  });

  test("variant pins the canonical triple and seeds gm_config", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "RPG party",
      variant: "rpg_group",
    },);

    expect(res.status,).toBe(201,);
    const chat = await loadChat(db, "RPG party",);
    const def = VARIANT_DEFAULTS.rpg_group;
    expect(chat?.type,).toBe(def.chat_type,);
    expect(chat?.mode,).toBe(def.chat_mode,);
    expect(JSON.parse(chat!.gm_config!,),).toMatchObject(def.gm_config as object,);
    await db.destroy();
  });

  test("variant seeds max_turns, auto_advance, prompt_override, and participant talkativity", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Seeded",
      variant: "rpg_group",
    },);

    expect(res.status,).toBe(201,);
    const chat = await loadChat(db, "Seeded",);
    const def = VARIANT_DEFAULTS.rpg_group;
    expect(chat?.max_turns,).toBe(def.max_turns,);
    expect(chat?.auto_advance,).toBe(def.auto_advance,);
    expect(chat?.prompt_override,).toBe(def.prompt_override_default,);

    const participant = await db
      .selectFrom("chat_participants",)
      .select(["talkativity",],)
      .where(
        "chat_id",
        "=",
        (await db.selectFrom("chats",).select("id",).where("name", "=", "Seeded",).executeTakeFirst())!.id,
      )
      .executeTakeFirst();

    expect(participant!.talkativity === def.talkativity,).toBe(true,);
    await db.destroy();
  });

  test("a matching explicit triple is accepted", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const def = VARIANT_DEFAULTS.rpg;
    const res = await postChat(makeApp(db, USER_ID,), {
      name: "RPG solo",
      variant: "rpg",
      type: def.chat_type,
      mode: def.chat_mode,
      purpose: def.chat_purpose,
    },);

    expect(res.status,).toBe(201,);
    const chat = await loadChat(db, "RPG solo",);
    expect(chat?.type,).toBe(def.chat_type,);
    expect(chat?.mode,).toBe(def.chat_mode,);
    await db.destroy();
  });

  test("llm_only variant accepts an operator validation harness", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "LLM validation",
      variant: "llm_only",
      gmConfig: { validation: { harness: "stay in character", }, },
    },);

    expect(res.status,).toBe(201,);
    const chat = await loadChat(db, "LLM validation",);
    expect(
      (JSON.parse(chat!.gm_config!,) as { validation?: { harness?: string } }).validation?.harness,
    ).toBe("stay in character",);

    await db.destroy();
  });

  test("a conflicting explicit triple is rejected with the expected value", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Conflicting",
      variant: "rpg",
      mode: "direct",
    },);

    const body = await res.json() as { error?: string };

    expect(res.status,).toBe(400,);
    expect(body.error,).toContain("rpg",);
    expect(await loadChat(db, "Conflicting",),).toBeUndefined();
    await db.destroy();
  });

  test("no variant leaves the caller-supplied type and mode intact", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Free chat",
      type: "group",
      mode: "story",
    },);

    expect(res.status,).toBe(201,);
    const chat = await loadChat(db, "Free chat",);
    expect(chat?.type,).toBe("group",);
    expect(chat?.mode,).toBe("story",);
    expect(chat?.gm_config,).toBeNull();
    await db.destroy();
  });

  test("welcome messages are seeded for participants that declare one", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    await insertActors(db, "Greeter", {
      id: "greeter-actor",
      owner_id: USER_ID,
      welcome_message: "Hello!",
    } as never,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Welcomed",
      participantIds: ["greeter-actor",],
    },);

    const created = await res.json() as { id?: string };
    const messages = await db
      .selectFrom("messages",)
      .select(["actor_id", "content_plaintext as content",],)
      .where("chat_id", "=", created.id!,)
      .execute();

    expect(res.status,).toBe(201,);
    expect(messages,).toEqual([{ actor_id: "greeter-actor", content: "Hello!", },],);
    await db.destroy();
  });

  test("a chat without an explicit tier defaults to standard and its greeting is sealed", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    await insertActors(db, "Greeter", {
      id: "greeter-actor",
      owner_id: USER_ID,
      welcome_message: "Hello!",
    } as never,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Sealed",
      participantIds: ["greeter-actor",],
    },);

    const created = await res.json() as { id?: string };
    const chat = await db
      .selectFrom("chats",)
      .select("encryption_level",)
      .where("id", "=", created.id!,)
      .executeTakeFirstOrThrow();

    const greeting = await db
      .selectFrom("messages",)
      .select(["content", "content_plaintext", "key_id",],)
      .where("chat_id", "=", created.id!,)
      .executeTakeFirstOrThrow();

    expect(res.status,).toBe(201,);
    expect(chat.encryption_level,).toBe("standard",);
    expect(greeting.key_id,).not.toBeNull();
    expect(greeting.content,).not.toBe("Hello!",);
    expect(greeting.content_plaintext,).toBe("Hello!",);
    await db.destroy();
  });

  test("without the SMK a standard chat is refused (503) and no chat row is written", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    await initSmk(WITHOUT_SMK,);
    try {
      const res = await postChat(makeApp(db, USER_ID,), { name: "Refused", },);
      const body = await res.json() as { error?: string };
      const rows = await db.selectFrom("chats",).select("id",).where("name", "=", "Refused",).execute();

      expect(res.status,).toBe(503,);
      expect(body.error,).toContain("SERVER_ENCRYPTION_KEY",);
      expect(rows,).toHaveLength(0,);
    } finally {
      await initSmk(WITH_SMK,);
      await db.destroy();
    }
  });

  test("an explicit greeting index seeds the selected alternate", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    await insertActors(db, "Greeter", {
      id: "greeter-actor",
      owner_id: USER_ID,
      welcome_message: "Primary!",
      alternate_greetings: '["Hi!","Hello!"]',
    } as never,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Alternate greeting",
      participantIds: ["greeter-actor",],
      greetingIndex: 1,
    },);

    const created = await res.json() as { id?: string };
    const messages = await db
      .selectFrom("messages",)
      .select(["actor_id", "content_plaintext as content",],)
      .where("chat_id", "=", created.id!,)
      .execute();

    expect(res.status,).toBe(201,);
    expect(messages,).toEqual([{ actor_id: "greeter-actor", content: "Hello!", },],);
    await db.destroy();
  });

  test("absent and out-of-range indexes both fall back to primary", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    for (
      const [name, id, index,] of [
        ["Default greeting", "greeter-default", undefined,],
        ["Out of range", "greeter-range", 9,],
      ] as const
    ) {
      await insertActors(db, "Greeter", {
        id,
        owner_id: USER_ID,
        welcome_message: "Primary!",
        alternate_greetings: '["Hi!"]',
      } as never,);

      const res = await postChat(makeApp(db, USER_ID,), {
        name,
        participantIds: [id,],
        ...(index === undefined ? {} : { greetingIndex: index, }),
      },);

      const created = await res.json() as { id?: string };
      const messages = await db
        .selectFrom("messages",)
        .select("content_plaintext as content",)
        .where("chat_id", "=", created.id!,)
        .execute();

      expect(res.status,).toBe(201,);
      expect(messages,).toEqual([{ content: "Primary!", },],);
    }

    await db.destroy();
  });

  test("each character seeds its own selected-or-primary greeting", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    await insertActors(db, "Alice", {
      id: "alice",
      owner_id: USER_ID,
      welcome_message: "Alice primary",
      alternate_greetings: '["Alice alt"]',
    } as never,);

    await insertActors(db, "Bob", {
      id: "bob",
      owner_id: USER_ID,
      welcome_message: "Bob primary",
      alternate_greetings: '["Bob alt"]',
    } as never,);

    await insertActors(db, "Carol", {
      id: "carol",
      owner_id: USER_ID,
      welcome_message: "Carol primary",
    } as never,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Many greetings",
      participantIds: ["alice", "bob", "carol",],
      greetingIndex: 0,
    },);

    const created = await res.json() as { id?: string };
    const messages = await db
      .selectFrom("messages",)
      .select(["actor_id", "content_plaintext as content",],)
      .where("chat_id", "=", created.id!,)
      .orderBy("actor_id",)
      .execute();

    expect(res.status,).toBe(201,);
    expect(messages,).toEqual([
      { actor_id: "alice", content: "Alice alt", },
      { actor_id: "bob", content: "Bob alt", },
      { actor_id: "carol", content: "Carol primary", },
    ],);

    await db.destroy();
  });

  test("the variant talkativity seeds every participant, not just the owner", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    await insertActors(db, "Companion", {
      id: "companion-actor",
      owner_id: USER_ID,
    } as never,);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Cast",
      variant: "character",
      participantIds: ["companion-actor",],
    },);

    expect(res.status,).toBe(201,);
    const def = VARIANT_DEFAULTS.character;
    const chatId = (await db.selectFrom("chats",).select("id",).where("name", "=", "Cast",).executeTakeFirst())!.id;
    const participants = await db
      .selectFrom("chat_participants",)
      .select(["actor_id", "talkativity",],)
      .where("chat_id", "=", chatId,)
      .execute();

    expect(participants,).toHaveLength(2,);
    for (const participant of participants) {
      expect(participant.talkativity,).toBe(def.talkativity,);
    }

    await db.destroy();
  });

  test("a template preset mode never conflicts with the variant — the variant wins", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    await db
      .insertInto("chat_setup_templates",)
      .values({
        id: "template-battle",
        slug: "battle-arena",
        name: "Battle arena",
        mode: "battle",
      },)
      .execute();

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Variant beats template",
      variant: "rpg",
      templateId: "template-battle",
    },);

    expect(res.status,).toBe(201,);
    const chat = await loadChat(db, "Variant beats template",);
    expect(chat?.mode,).toBe(VARIANT_DEFAULTS.rpg.chat_mode,);
    await db.destroy();
  });

  test("every variant persists its full VARIANT_DEFAULTS column set", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    const app = makeApp(db, USER_ID,);

    for (const [variant, def,] of Object.entries(VARIANT_DEFAULTS,)) {
      const name = `Variant ${variant}`;
      const res = await postChat(app, { name, variant, },);
      expect(res.status,).toBe(201,);

      const chat = await loadChat(db, name,);
      expect(chat?.type,).toBe(def.chat_type,);
      expect(chat?.mode,).toBe(def.chat_mode,);
      expect(chat?.purpose,).toBe(def.chat_purpose,);
      expect(chat?.max_turns,).toBe(def.max_turns,);
      expect(chat?.auto_advance,).toBe(def.auto_advance,);
      expect(chat?.prompt_override,).toBe(def.prompt_override_default,);
      if (def.gm_config === null) {
        expect(chat?.gm_config,).toBeNull();
      } else {
        expect(JSON.parse(chat!.gm_config!,),).toMatchObject(def.gm_config as object,);
      }

      const participants = await db
        .selectFrom("chat_participants",)
        .select(["talkativity",],)
        .where(
          "chat_id",
          "=",
          (await db.selectFrom("chats",).select("id",).where("name", "=", name,).executeTakeFirst())!.id,
        )
        .execute();

      expect(participants.map((p,) => p.talkativity),).toEqual([def.talkativity,],);
    }

    await db.destroy();
  });

  test("viewer and custom roles get 403 and write no chat row", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    for (const userRole of ["viewer", "custom",]) {
      const app = new Elysia()
        .derive({ as: "scoped", }, () => ({ userId: USER_ID, userRole, }),)
        .use(chatsRoutes({ database: db, config: testConfig, },),);

      const res = await postChat(app, { name: `Denied ${userRole}`, },);

      expect(res.status,).toBe(403,);
      const body = await res.json() as { error?: string };
      expect(body.error,).toBe("Forbidden",);
      expect(await loadChat(db, `Denied ${userRole}`,),).toBeUndefined();
    }

    await db.destroy();
  });

  test("memoryCarry full duplicates the first participant\x27s memories into the new chat", async () => {
    const { db, } = await createTestDb();
    await seed(db,);
    await insertActors(db, "Companion", { id: "carry-actor", user_id: USER_ID, owner_id: USER_ID, } as never,);
    await insertActorMemories(db, "carry-actor", "remembers the old road",);
    await insertActorMemories(db, "carry-actor", "owes the innkeeper",);

    const res = await postChat(makeApp(db, USER_ID,), {
      name: "Carried chat",
      participantIds: ["carry-actor",],
      memoryCarry: "full",
    },);

    expect(res.status,).toBe(201,);
    const chatId =
      (await db.selectFrom("chats",).select("id",).where("name", "=", "Carried chat",).executeTakeFirst())!.id;

    const carried = await db
      .selectFrom("actor_memories",)
      .select("content",)
      .where("source_chat_id", "=", chatId,)
      .execute();

    expect(carried.map((m,) => m.content).sort(),).toEqual(["owes the innkeeper", "remembers the old road",],);
    expect(await loadChat(db, "Carried chat",),).toBeDefined();
    await db.destroy();
  });

  test("solo role still creates chats", async () => {
    const { db, } = await createTestDb();
    await seed(db,);

    const app = new Elysia()
      .derive({ as: "scoped", }, () => ({ userId: USER_ID, userRole: "solo", }),)
      .use(chatsRoutes({ database: db, config: testConfig, },),);

    const res = await postChat(app, { name: "Solo creates", },);

    expect(res.status,).toBe(201,);
    expect(await loadChat(db, "Solo creates",),).toBeDefined();
    await db.destroy();
  });
});
