// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Gate tests for routes/vn-generate/choices.ts#choicesRoutes: age refusal,
 * NSFW consent refusal, and the allowed case once consent is recorded.
 * Mirrors chat-sections/narrative.test.ts.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import type { Kysely, } from "kysely";
import { initAgeGate, } from "../../age-gate/controller";
import type { Config, } from "../../config/schema";
import { createConfigSchema, } from "../../config/schema-class";
import { AgeGateMode, } from "../../db/enums";
import type { DB, } from "../../db/schema";
import { registerProvider, unregisterProvider, } from "../../generation/providers/registry";
import type { GenerateRequest, LLMProvider, } from "../../generation/providers/types";
import { createLogger, } from "../../logger";
import { recordNsfwConsent, } from "../../middleware/nsfw-gate/consent-ledger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChatParticipants, insertChats, insertUsers, } from "../../test-utils/insert-helpers";
import { choicesRoutes, } from "./choices";

const PROVIDER_NAME = "vn-choices-gate-provider";
let capturedRequest: GenerateRequest | null = null;

/** Stub provider returning a valid choices payload; records the request. */
function makeProvider(): LLMProvider {
  return {
    capabilities: { label: "VN Choices Gate Provider", streaming: false, },
    complete: (req: GenerateRequest,) => {
      capturedRequest = req;
      return Promise.resolve({
        content: JSON.stringify({
          choices: [
            { label: "Open the door", description: "See what is behind it", },
            { label: "Walk away", description: "Leave it alone", },
          ],
        },),
        finishReason: "stop",
        usage: { promptTokens: 1, completionTokens: 1, totalTokens: 2, },
      },);
    },
    stream: () => Promise.reject(new Error("stream unused",),),
    healthCheck: () => Promise.resolve({ status: "ok" as const, },),
    listModels: () => Promise.resolve([] as never[],),
  } as unknown as LLMProvider;
}

describe("choicesRoutes — send-time gates", () => {
  let db: Kysely<DB>;
  let ownerId: string;
  let chatId: string;

  function makeApp(config: Config,) {
    return new Elysia({ name: "test-vn-choices-gates", },)
      .derive(() => ({ userId: ownerId, userRole: "member", }))
      .group("/api/chats", (app,) => app.use(choicesRoutes({ database: db, config, },),),);
  }

  /** POST a generation request for the seeded chat. */
  function post(app: { handle: (request: Request,) => Promise<Response> },) {
    return app.handle(
      new Request(`http://localhost/api/chats/${chatId}/vn/generate-choices`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ sceneIndex: 0, },),
      },),
    );
  }

  beforeEach(async () => {
    createLogger({ level: "error", },);
    capturedRequest = null;
    registerProvider(PROVIDER_NAME, makeProvider(),);
    ({ db, } = await createTestDb());

    ownerId = await insertUsers(db, "choices-gate-owner", "Owner", {} as never,);
    // chat_participants.actor_id must match an actors row, so pin the id.
    await insertActors(db, "Owner", {
      id: ownerId,
      user_id: ownerId,
      owner_id: ownerId,
    } as never,);

    chatId = await insertChats(db, "VN gate chat", ownerId, { type: "group", mode: "vn", } as never,);
    await insertChatParticipants(db, chatId, ownerId, {} as never,);
    // A character participant: the consent gate now rates participating
    // characters, and the prompt assembler needs one to generate against.
    await insertActors(db, "Ada", { id: "vn-char-ada", owner_id: ownerId, agent_type: "ai", } as never,);
    await insertChatParticipants(db, chatId, "vn-char-ada", {} as never,);
  },);

  afterEach(async () => {
    unregisterProvider(PROVIDER_NAME,);
    await db.destroy();
  },);

  function providerConfig(): Config {
    const config = createConfigSchema().defaults as Config;
    config.generation.defaultProvider = PROVIDER_NAME;
    config.generation.defaultModels[PROVIDER_NAME] = "stub-model";
    return config;
  }

  test("an unpassed minor is refused by the age gate before generation", async () => {
    initAgeGate({ enabled: true, minimumAge: 18, mode: AgeGateMode.SelfDeclaration, },);
    try {
      const res = await post(makeApp(providerConfig(),),);

      expect(res.status,).toBe(403,);
      const body = await res.json() as { error: string };
      expect(body.error,).toBe("Age gate not passed",);
      expect(capturedRequest,).toBeNull();
    } finally {
      initAgeGate({ enabled: false, minimumAge: 18, mode: AgeGateMode.None, },);
    }
  });

  test("NSFW consent gate denies missing consent with consent_required", async () => {
    const config = providerConfig();
    config.nsfw.allowNsfw = true;
    config.nsfw.consentRequired = true;

    // NSFW-rated character participant, so the consent verdict is consulted.
    await db.updateTable("actors",)
      .set({ content_rating: "nsfw_mild", },)
      .where("id", "=", "vn-char-ada",)
      .execute();

    const res = await post(makeApp(config,),);

    expect(res.status,).toBe(403,);
    const body = await res.json() as { code?: string };
    expect(body.code,).toBe("consent_required",);
    expect(capturedRequest,).toBeNull();
  });

  test("allows generation and persists choices once consent is recorded", async () => {
    const config = providerConfig();
    config.nsfw.allowNsfw = true;
    config.nsfw.consentRequired = true;

    await db.updateTable("actors",)
      .set({ content_rating: "nsfw_mild", },)
      .where("id", "=", "vn-char-ada",)
      .execute();

    await recordNsfwConsent({ database: db, chatId, userId: ownerId, action: "given", },);

    const res = await post(makeApp(config,),);

    expect(res.status,).toBe(200,);
    expect(capturedRequest,).not.toBeNull();

    const rows = await db
      .selectFrom("vn_choices",)
      .select("id",)
      .where("chat_id", "=", chatId,)
      .execute();

    expect(rows.length,).toBe(2,);
  });

  test("a chat with no character participants answers 400 before generating", async () => {
    const emptyChatId = await insertChats(db, "Empty chat", ownerId, { type: "group", mode: "vn", } as never,);
    const app = makeApp(providerConfig(),);
    const res = await app.handle(
      new Request(`http://localhost/api/chats/${emptyChatId}/vn/generate-choices`, {
        method: "POST",
        headers: { "Content-Type": "application/json", },
        body: JSON.stringify({ sceneIndex: 0, },),
      },),
    );

    expect(res.status,).toBe(400,);
    const body = await res.json() as { error: string };
    expect(body.error,).toBe("Chat has no participants",);
    expect(capturedRequest,).toBeNull();
  });
});
