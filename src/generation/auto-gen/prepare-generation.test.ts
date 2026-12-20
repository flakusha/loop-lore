// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { setModelRoleOverride, } from "../../admin/model-roles";
import type { Config, } from "../../config/schema";
import { ModelRole, } from "../../db/enums-core";
import { registerProvider, unregisterProvider, } from "../../generation/providers/registry";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertUsers, } from "../../test-utils/insert-helpers";
import type { GenDeps, } from "./deps";
import { prepareGeneration, } from "./prepare-generation";

interface ResolveArgs {
  provider?: string;
  model?: string;
  pinned?: boolean;
}

/** Stub only the dependency this test observes; the role chain runs for real. */
function makeDeps(seen: ResolveArgs[],): GenDeps {
  return {
    resolveProvider: async (opts: ResolveArgs,) => {
      seen.push(opts,);
      return {
        resolvedProviderName: opts.provider ?? "provider-a",
        resolvedModel: opts.model ?? "default-model",
        resolveApiKey: async () => undefined,
        provider: { capabilities: { streaming: false, }, },
      };
    },
    createPromptAssembler: () => ({
      assemble: async () => ({
        messages: [],
        tokenBudget: 4096,
        sections: [{ name: "system", chars: 3, tokens: 1, dropped: false, },],
        compression: { droppedTokens: 0, droppedSections: [], compacted: false, compactedTokens: 0, },
      }),
    }),
    startGenerationTracking: async () => ({
      attemptId: "attempt",
      abortSignal: new AbortController().signal,
    }),
  } as unknown as GenDeps;
}

function makeConfig(): Config {
  return {
    generation: {
      defaultProvider: "provider-a",
      defaultModels: { "provider-a": "default-model", "provider-b": "override-model", },
    },
  } as unknown as Config;
}

describe("prepareGeneration model-role precedence", () => {
  beforeEach(() => {
    createLogger({ level: "warn", },);
    registerProvider("provider-b", {
      capabilities: { label: "Test Role Provider", streaming: false, },
    } as never,);
  },);

  afterEach(() => {
    unregisterProvider("provider-b",);
  },);

  it("uses a DB main-role override instead of the provider default", async () => {
    const { db, sqlite, } = await createTestDb();
    const seen: ResolveArgs[] = [];
    try {
      await setModelRoleOverride(ModelRole.Main, "provider-b", "override-model", db,);

      const prepared = await prepareGeneration({
        d: makeDeps(seen,),
        database: db,
        config: makeConfig(),
        chatId: "chat-a",
        parentMessageId: null,
        userId: "user-a",
        actorId: "actor-a",
        isGroupChat: false,
      },);

      expect(prepared.resolved.resolvedProviderName,).toBe("provider-b",);
      expect(prepared.resolved.resolvedModel,).toBe("override-model",);
      expect(seen[0]?.provider,).toBe("provider-b",);
      expect(seen[0]?.model,).toBe("override-model",);
    } finally {
      sqlite.close();
    }
  });

  it("keeps the provider default when no role override exists", async () => {
    const { db, sqlite, } = await createTestDb();
    const seen: ResolveArgs[] = [];
    try {
      const prepared = await prepareGeneration({
        d: makeDeps(seen,),
        database: db,
        config: makeConfig(),
        chatId: "chat-b",
        parentMessageId: null,
        userId: "user-b",
        actorId: "actor-b",
        isGroupChat: false,
      },);

      expect(prepared.resolved.resolvedProviderName,).toBe("provider-a",);
      expect(prepared.resolved.resolvedModel,).toBe("default-model",);
      // The assembly report rides along so auto-generation can stamp the
      // persisted layer trace from it.
      expect(prepared.prompt.sections,).toEqual([{ name: "system", chars: 3, tokens: 1, dropped: false, },],);
      expect(prepared.prompt.compression?.compacted,).toBe(false,);
    } finally {
      sqlite.close();
    }
  });
});

describe("prepareGeneration group cascade pins (Slice 10)", () => {
  beforeEach(() => {
    createLogger({ level: "warn", },);
  },);

  /** Seed user + chat (+ optional chat pin) + actors with optional settings pins. */
  async function seed(
    db: Awaited<ReturnType<typeof createTestDb>>["db"],
    opts: {
      chatId: string;
      chatPin?: { provider: string; model: string };
      actors: { id: string; pin?: { provider: string; model: string } }[];
    },
  ): Promise<void> {
    await insertUsers(db, `u-${opts.chatId}`, opts.chatId, { id: "user-s10", } as never,);
    await insertChats(db, "Group S10", "user-s10", {
      id: opts.chatId,
      type: "group",
      gm_config: opts.chatPin ? JSON.stringify(opts.chatPin,) : null,
    } as never,);

    for (const actor of opts.actors) {
      await insertActors(db, actor.id, {
        id: actor.id,
        user_id: "user-s10",
        owner_id: "user-s10",
        settings: actor.pin ? JSON.stringify(actor.pin,) : "{}",
      } as never,);
    }
  }

  async function prepareFor(
    db: Awaited<ReturnType<typeof createTestDb>>["db"],
    seen: ResolveArgs[],
    chatId: string,
    actorId: string,
  ) {
    return prepareGeneration({
      d: makeDeps(seen,),
      database: db,
      config: makeConfig(),
      chatId,
      parentMessageId: null,
      userId: "user-s10",
      actorId,
      isGroupChat: true,
    },);
  }

  it("group cascade routes each participant by own pin", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await seed(db, {
        chatId: "chat-s10-pins",
        chatPin: { provider: "chat-p", model: "chat-m", },
        actors: [
          { id: "actor-s10-a", pin: { provider: "pin-a", model: "m-a", }, },
          { id: "actor-s10-b", pin: { provider: "pin-b", model: "m-b", }, },
        ],
      },);

      const seenA: ResolveArgs[] = [];
      const preparedA = await prepareFor(db, seenA, "chat-s10-pins", "actor-s10-a",);
      const seenB: ResolveArgs[] = [];
      const preparedB = await prepareFor(db, seenB, "chat-s10-pins", "actor-s10-b",);

      // Participant pin beats the chat pin, per participant — no uniformity.
      expect(seenA[0],).toMatchObject({ provider: "pin-a", model: "m-a", pinned: true, },);
      expect(preparedA.resolved.resolvedProviderName,).toBe("pin-a",);
      expect(seenB[0],).toMatchObject({ provider: "pin-b", model: "m-b", pinned: true, },);
      expect(preparedB.resolved.resolvedProviderName,).toBe("pin-b",);
    } finally {
      sqlite.close();
    }
  });

  it("group cascade auto participants route independently", async () => {
    const { db, sqlite, } = await createTestDb();
    try {
      await seed(db, {
        chatId: "chat-s10-auto",
        actors: [{ id: "actor-s10-c", }, { id: "actor-s10-d", },],
      },);

      const seenC: ResolveArgs[] = [];
      await prepareFor(db, seenC, "chat-s10-auto", "actor-s10-c",);
      const seenD: ResolveArgs[] = [];
      await prepareFor(db, seenD, "chat-s10-auto", "actor-s10-d",);

      // No participant pin and no chat pin: each falls through to the
      // role/auto chain on its own (unpinned), never a uniform cascade pin.
      expect(seenC[0]?.pinned,).toBe(false,);
      expect(seenC[0]?.provider,).toBe("provider-a",); // role-chain/default, unpinned
      expect(seenD[0]?.pinned,).toBe(false,);
      expect(seenD[0]?.provider,).toBe("provider-a",);
    } finally {
      sqlite.close();
    }
  });
});
