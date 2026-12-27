// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Regression: BUG-send-intake-side-effects-before-row.
 *
 * The proactive-messaging backoff reset moved from `send-intake.ts`
 * (pre-insert) to `send-message.ts` (post-insert, after
 * `insertUserMessageRow` succeeds and NOT on a race replay), so a rejected
 * insert (foreign parentId → 403, swipe exhaustion → 503) leaves the
 * anti-spam backoff untouched. GM tool execution stays pre-insert BY
 * DESIGN: `handled: true` returns a response WITHOUT a message row, so
 * deferring it past the insert would persist GM tool requests as rows.
 *
 * mock.module is gated to --isolate (process-global; leaks across files)
 * and the SUT is imported dynamically below on purpose: bun `mock.module`
 * must be registered BEFORE the module under test (and its collaborator
 * modules) are loaded — a static import would bind the real collaborators
 * first. Same pattern as merge-continue.test.ts.
 */
import { describe, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { ISOLATED, } from "../../test-utils/isolate-only";

// Minimal Kysely stub: the SUT queries `chats` (post-insert effects) and
// `messages` (context stats) inline; both resolve to undefined rows in tests.
const database = {
  selectFrom: () => ({
    select: () => ({
      where: () => ({ executeTakeFirst: async () => undefined, }),
    }),
  }),
  fn: { sum: () => ({ as: () => "total_tokens", }), },
} as unknown as Kysely<DB>;

const config = {} as Config;
const request = new Request("http://localhost/api/v1/chats/c/messages", { method: "POST", },);

// Mock targets (registered before dynamic import of the SUT).
const resetCalls: string[] = [];
let gmCalls = 0;
let insertCalls = 0;
let insertOutcome: { ok: boolean; response: Response; replayedId?: string } = {
  ok: true,
  response: new Response(null, { status: 201, },),
};

let attachmentRejection: Response | null = null;

if (ISOLATED) {
  // ── SUT collaborator stubs: intake must reach the GM step and storage
  // must reach the backoff reset without any real DB. ──
  mock.module("../../chat/proactive", () => {
    return {
      ProactiveMessagingService: class {
        async getChatConfigs(_chatId: string,) {
          return [
            { actorId: "actor-enabled", enabled: true, },
            { actorId: "actor-disabled", enabled: false, },
          ];
        }
        async resetBackoff(chatId: string, actorId: string,) {
          resetCalls.push(`${chatId}:${actorId}`,);
        }
      },
    };
  },);

  mock.module("../../assistant/gm-tool-execution", () => {
    return {
      executeGmToolRequest: async () => {
        gmCalls += 1;
        return { handled: false, };
      },
    };
  },);

  mock.module("./insert-message", () => {
    return {
      insertUserMessageRow: async () => {
        insertCalls += 1;
        return insertOutcome;
      },
    };
  },);

  mock.module("../../chat/service", () => {
    return {
      checkChatAccess: async () => ({ ok: true, }),
      isChatOwner: async () => true,
      updateMessageVisibility: async () => {},
    };
  },);

  mock.module("./guards", () => {
    return {
      enforceMuteGate: async () => null,
      enforceAgeGate: async () => null,
      enforceNsfwConsentGate: async () => null,
      enforceInjectionGate: async () => null,
      attachAttachmentsOrForbidden: async () => null,
      verifyAttachmentsOrForbidden: async () => attachmentRejection,
    };
  },);

  mock.module("./turn-send-gate", () => {
    return { enforceTurnSendGate: async () => null, };
  },);

  mock.module("./nsfw-user-flag", () => {
    return { flagNsfwUserMessage: async () => {}, };
  },);

  mock.module("../../admin/config", () => {
    return { getConfigValue: async () => "false", };
  },);

  mock.module("./command", () => {
    return { dispatchCommand: async () => ({ handled: false, }), };
  },);

  mock.module("./translate-inbound", () => {
    return {
      translateInboundContent: async (
        _database: unknown,
        _config: unknown,
        _chatId: string,
        _actorId: string,
        content: string,
      ) => content,
    };
  },);

  mock.module("./post", () => {
    return {
      prepareContentStorage: async () => ({
        storedContent: "stored",
        contentEncoding: "identity",
        storedKeyId: null,
        storedPlaintext: "stored",
      }),
      persistMentions: async () => {},
    };
  },);

  mock.module("./reply", () => {
    return { maybeAutoReply: async () => ({ replied: false, }), };
  },);

  mock.module("./post-insert", () => {
    return { runPostInsertChatEffects: async () => {}, };
  },);

  mock.module("./initiative", () => {
    return { persistInitiative: async () => {}, };
  },);

  mock.module("../../chat", () => {
    return { computeContextStats: () => ({ usedTokens: 0, }), };
  },);

  mock.module("./create-response", () => {
    return {
      createResponse: async () => new Response(null, { status: 201, },),
    };
  },);
}

const { sendUserMessage, } = await import("./send-message");

const BODY = {
  content: "hello",
  parentId: undefined,
  attachments: undefined,
} as unknown as Parameters<typeof sendUserMessage>[0]["body"];

const PARAMS = {
  database,
  config,
  userId: "user-1",
  userRole: null,
  chatId: "chat-1",
  body: BODY,
  request,
} as Parameters<typeof sendUserMessage>[0];

const describeIsolated = ISOLATED ? describe : describe.skip;

describeIsolated("sendUserMessage backoff reset ordering (BUG-send-intake-side-effects-before-row)", () => {
  test("rejected insert → no backoff reset; GM gate still ran once pre-insert (by design)", async () => {
    insertOutcome = { ok: false, response: new Response(null, { status: 403, },), };
    resetCalls.length = 0;
    gmCalls = 0;
    insertCalls = 0;

    const response = await sendUserMessage(PARAMS,);

    expect(response.status,).toBe(403,);
    expect(insertCalls,).toBe(1,);
    expect(resetCalls,).toEqual([],);
    // GM execution remains a pre-insert gate: handled → no row, so it cannot
    // be deferred past the insert without persisting tool requests.
    expect(gmCalls,).toBe(1,);
  });

  test("accepted insert → backoff reset once per enabled config; GM gate once", async () => {
    insertOutcome = { ok: true, response: new Response(null, { status: 201, },), };
    resetCalls.length = 0;
    gmCalls = 0;
    insertCalls = 0;

    const response = await sendUserMessage(PARAMS,);

    expect(response.status,).toBe(201,);
    expect(insertCalls,).toBe(1,);
    expect(resetCalls,).toEqual(["chat-1:actor-enabled",],);
    expect(gmCalls,).toBe(1,);
  });

  test("idempotency race replay → no backoff reset (winner already reset)", async () => {
    insertOutcome = {
      ok: true,
      response: new Response(null, { status: 201, },),
      replayedId: "winner-row",
    };

    resetCalls.length = 0;
    gmCalls = 0;
    insertCalls = 0;

    const response = await sendUserMessage(PARAMS,);

    expect(response.status,).toBe(201,);
    expect(resetCalls,).toEqual([],);
  });

  test("rejected attachment → no insert and no backoff reset", async () => {
    const rejection = new Response(JSON.stringify({ error: "forbidden", },), {
      status: 403,
      headers: { "Content-Type": "application/json", },
    },);

    attachmentRejection = rejection;
    insertOutcome = { ok: true, response: new Response(null, { status: 201, },), };
    resetCalls.length = 0;
    gmCalls = 0;
    insertCalls = 0;

    try {
      const response = await sendUserMessage({
        ...PARAMS,
        body: {
          ...BODY,
          attachments: [{ assetId: "foreign-asset", },],
        } as Parameters<typeof sendUserMessage>[0]["body"],
      },);

      expect(response.status,).toBe(403,);
      expect(insertCalls,).toBe(0,);
      expect(resetCalls,).toEqual([],);
    } finally {
      attachmentRejection = null;
    }
  });
},);
