// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { setModelRoleOverride, } from "../../admin/model-roles";
import type { Config, } from "../../config/schema";
import { ModelRole, } from "../../db/enums-core";
import { registerProvider, unregisterProvider, } from "../../generation/providers/registry";
import { createLogger, } from "../../logger";
import { createTestDb, } from "../../test-utils/create-test-db";
import type { GenDeps, } from "./deps";
import { prepareGeneration, } from "./prepare-generation";

interface ResolveArgs {
  provider?: string;
  model?: string;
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
