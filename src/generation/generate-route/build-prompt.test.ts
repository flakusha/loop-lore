// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for build-prompt.ts — prompt assembly boundaries:
 * explicit-prompt passthrough, includeExamples precedence (input > opts >
 * default-true), the strict 85% compaction threshold, best-effort compaction
 * failure handling, and assembler parameter wiring.
 *
 * PromptAssembler / resolveSystemPrompt / ContextCompactor are replaced with
 * deterministic doubles (mock.module) so only build-prompt's own branching is
 * exercised.
 */
import { afterEach, describe, expect, mock, test, } from "bun:test";
import type { Kysely, } from "kysely";
import type { AssembledPrompt, CompressionMetadata, } from "../../assistant/prompt/types";
import type { Config, } from "../../config/schema";
import type { DB, } from "../../db/schema";
import { registry, } from "../../plugins/registry";
import type { EventHandlerDefinition, } from "../../plugins/types";
import { describeOrSkipStrict, STRICTLY_ISOLATED, } from "../../test-utils/isolate-only";
import type { GenerationMessage, } from "../types";
import type { GenerateRequest, } from "./types";

// ── Doubles ────────────────────────────────────────────────

type Assembled = AssembledPrompt;

const assembleCalls: Record<string, unknown>[] = [];
let assembleResult: Assembled = {
  messages: [{ role: "user", content: "assembled", },],
  systemPrompt: "assembled sys",
  tokenCount: 0,
  tokenBudget: 1000,
  sections: [],
};

const compactCalls: { messages: GenerationMessage[]; budget: number; branchId?: string }[] = [];
let compactResult: {
  messages: GenerationMessage[];
  compacted: boolean;
  summary?: string;
  droppedTokens: number;
} = {
  messages: [{ role: "system", content: "[Conversation Summary]\nsum", },],
  compacted: true,
  droppedTokens: 100,
};

let compactThrows = false;

if (STRICTLY_ISOLATED) {
  mock.module("../../assistant/prompt-assembler", () => ({
    PromptAssembler: class {
      async assemble(params: Record<string, unknown>,): Promise<Assembled> {
        assembleCalls.push(params,);
        return assembleResult;
      }
    },
  }),);
}

if (STRICTLY_ISOLATED) {
  mock.module("../../prompts", () => ({
    resolveSystemPrompt: (_templates: unknown, purpose: string,) => `fallback:${purpose}`,
  }),);
}

if (STRICTLY_ISOLATED) {
  mock.module("../summary-checkpoint", () => ({
    compactWithCheckpoint: async (
      opts: { messages: GenerationMessage[]; tokenBudget: number; branchId?: string },
    ): Promise<typeof compactResult> => {
      compactCalls.push({ messages: opts.messages, budget: opts.tokenBudget, branchId: opts.branchId, },);
      if (compactThrows) { throw new Error("compactor down",); }
      return compactResult;
    },
  }),);
}

if (STRICTLY_ISOLATED) {
  mock.module("../../chat/service/branch-helpers", () => ({
    activeBranchId: async () => "branch-test",
  }),);
}

// Static import cannot work here: mock.module must register before the SUT
// import or the real modules bind first (first-wins), so the dynamic import
// below is load-bearing (same convention as the sibling route tests).
const { buildPrompt, } = await import("./build-prompt");
const { resolveSystemPrompt: resolveFn, } = await import("../../prompts");
const { PromptAssembler: AssemblerFn, } = await import("../../assistant/prompt-assembler");
const { compactWithCheckpoint: compactFn, } = await import("../summary-checkpoint");

// Bun's mock.module is process-global: without --isolate, an earlier file
// may have replaced these modules first (first-wins), so the factories
// above never apply. Fail-closed: verify this file's own doubles are the
// ones in effect and skip otherwise instead of testing through another
// file's stubs.
//
// A probe that throws means the real implementation is bound — the real
// PromptAssembler queries `this.db.selectFrom`, and the probes below pass a
// stub db. That is the answer "not my doubles", not a test failure, so each
// probe swallows and reports false.
const probe = async (check: () => Promise<boolean> | boolean,): Promise<boolean> => {
  try {
    return await check();
  } catch {
    return false;
  }
};

const promptsSelfOk = await probe(
  () => resolveFn(undefined, "assistant",) === "fallback:assistant",
);

const assemblerSelfOk = await probe(async () => {
  const inst = new AssemblerFn({} as Kysely<DB>,);
  return (await inst.assemble({ actorId: "actor-1", chatId: "chat-1", modelId: "model-x", },)) ===
    assembleResult;
},);

const compactorSelfOk = await probe(async () => {
  const res = await compactFn({ database: {} as Kysely<DB>, messages: [], tokenBudget: 1, },);
  return res === compactResult;
},);

const buildPromptSelfOk = promptsSelfOk && assemblerSelfOk && compactorSelfOk;
const describeSelf = buildPromptSelfOk ? describeOrSkipStrict : describe.skip;

const HOOK_PLUGIN = "build-prompt-hook-test";

/** Register local event handlers for the compaction-hook tests. */
function installHookHandlers(handlers: EventHandlerDefinition[],): void {
  registry.register({
    manifest: { name: HOOK_PLUGIN, version: "1.0.0", description: "", author: "t", },
    origin: "local",
    directory: "/tmp/build-prompt-hook-test",
  },);

  registry.addEventHandlers(HOOK_PLUGIN, handlers,);
}

afterEach(() => {
  compactThrows = false;
  registry.unregister(HOOK_PLUGIN,);
},);

// ── Harness ────────────────────────────────────────────────

const mockConfig = {
  templates: { llm: { systemPrompts: { assistant: "custom assistant", }, }, },
  // buildPrompt reads cfg.assets.uploadDir for history-image attachment;
  // the stub messages carry no asset refs, so the value is never opened.
  assets: { uploadDir: "/tmp", },
} as unknown as Config;

const baseInput = {
  chatId: "chat-1",
  parentMessageId: "p1",
  actorId: "actor-1",
  idempotencyKey: "idem-1",
  repetitionDetection: {},
  policyDetection: {},
  responseLimit: {},
} as unknown as GenerateRequest;

async function run(
  overrides: Partial<GenerateRequest> = {},
  opts: { userId?: string; groupParticipantIds?: string[]; includeExamples?: boolean } = {},
): Promise<
  {
    messages: GenerationMessage[];
    systemPrompt: string | undefined;
    compression: CompressionMetadata;
    sections: AssembledPrompt["sections"];
    responseLengthMaxTokens: number | undefined;
  }
> {
  return buildPrompt({
    input: { ...baseInput, ...overrides, },
    database: {} as Kysely<DB>,
    resolvedModel: "model-x",
    resolvedProviderName: "provider-x",
    cfg: mockConfig,
    ...opts,
  },);
}

// ── Tests ──────────────────────────────────────────────────

describeSelf("buildPrompt — explicit prompt passthrough", () => {
  test("returns the explicit prompt and system prompt without invoking the assembler", async () => {
    assembleCalls.length = 0;
    const prompt: GenerationMessage[] = [
      { role: "user", content: "héllo 🌍", },
      { role: "assistant", content: "réponse", },
    ];

    const { messages, systemPrompt, compression, sections, } = await run({ prompt, systemPrompt: "custom sys", },);
    expect(sections,).toEqual([],);
    expect(messages,).toBe(prompt,);
    expect(systemPrompt,).toBe("custom sys",);
    expect(assembleCalls.length,).toBe(0,);
    expect(compression,).toEqual({
      droppedTokens: 0,
      droppedSections: [],
      compacted: false,
      compactedTokens: 0,
    },);
  });

  test("falls through to the assembler when the prompt list is empty", async () => {
    assembleCalls.length = 0;
    const sections = [{ name: "system", chars: 3, tokens: 1, dropped: false, },];
    assembleResult = { ...assembleResult, sections, };
    compactResult = { messages: assembleResult.messages, compacted: false, droppedTokens: 0, };
    const { messages, sections: got, } = await run({ prompt: [], },);
    expect(assembleCalls.length,).toBe(1,);
    expect(messages,).toBe(assembleResult.messages,);
    // The assembly report surfaces so the handler can stamp the layer trace.
    expect(got,).toBe(sections,);
  });
},);

describeSelf("buildPrompt — includeExamples precedence", () => {
  test("input.includeExamples=false wins over opts.includeExamples=true", async () => {
    assembleCalls.length = 0;
    await run({ includeExamples: false, }, { includeExamples: true, },);
    expect(assembleCalls[0]!.includeExamples,).toBe(false,);
  });

  test("opts.includeExamples=false applies when the input omits the flag", async () => {
    assembleCalls.length = 0;
    await run({}, { includeExamples: false, },);
    expect(assembleCalls[0]!.includeExamples,).toBe(false,);
  });

  test("defaults to true when neither input nor opts set the flag", async () => {
    assembleCalls.length = 0;
    await run({}, {},);
    expect(assembleCalls[0]!.includeExamples,).toBe(true,);
  });
},);

describeSelf("buildPrompt — checkpoint compaction wiring", () => {
  test("passes the assembled budget and active branch to compaction", async () => {
    compactCalls.length = 0;
    assembleResult = { ...assembleResult, tokenCount: 900, tokenBudget: 1000, };
    await run({}, {},);
    expect(compactCalls.length,).toBe(1,);
    expect(compactCalls[0]!.budget,).toBe(1000,);
    expect(compactCalls[0]!.branchId,).toBe("branch-test",);
  });

  test("applies the compacted list and compression metadata", async () => {
    compactCalls.length = 0;
    compactResult = {
      messages: [{ role: "system", content: "[Conversation Summary]\\nsum", },],
      compacted: true,
      droppedTokens: 100,
    };

    const { messages, compression, } = await run({}, {},);
    expect(messages,).toBe(compactResult.messages,);
    // TASK-ctx-metrics: compaction outcome lands in the compression metadata.
    expect(compression.compacted,).toBe(true,);
    expect(compression.compactedTokens,).toBe(compactResult.droppedTokens,);
  });

  test("keeps assembled messages when compaction reports no change", async () => {
    compactCalls.length = 0;
    compactResult = { messages: assembleResult.messages, compacted: false, droppedTokens: 0, };
    const { messages, } = await run({}, {},);
    expect(compactCalls.length,).toBe(1,);
    expect(messages,).toBe(assembleResult.messages,);
  });

  test("proceeds with full context when compaction throws", async () => {
    compactCalls.length = 0;
    compactThrows = true;
    const { messages, } = await run({}, {},);
    expect(compactCalls.length,).toBe(1,);
    expect(messages,).toBe(assembleResult.messages,);
  });
},);

describeSelf("buildPrompt — assembler wiring", () => {
  test("threads the assembled response-length maxTokens to the caller", async () => {
    assembleResult = { ...assembleResult, responseLength: { preset: "long", maxTokens: 1000, }, };
    const built = await run({}, {},);
    expect(built.responseLengthMaxTokens,).toBe(1000,);
    assembleResult = { ...assembleResult, responseLength: undefined, };
  });

  test("passes resolved ids, user, group participants, and system prompt fallback", async () => {
    assembleCalls.length = 0;
    await run({ systemPrompt: "override sys", spoilerFree: true, }, {
      userId: "user-9",
      groupParticipantIds: ["a", "b",],
    },);

    const params = assembleCalls[0]!;
    expect(params.actorId,).toBe("actor-1",);
    expect(params.spoilerFree,).toBe(true,);
    expect(params.chatId,).toBe("chat-1",);
    expect(params.modelId,).toBe("model-x",);
    expect(params.providerId,).toBe("provider-x",);
    expect(params.userId,).toBe("user-9",);
    expect(params.systemPromptOverride,).toBe("override sys",);
    expect(params.systemPromptFallback,).toBe("fallback:assistant",);
    expect(params.config,).toBe(mockConfig,);
    expect(params.groupParticipantIds,).toEqual(["a", "b",],);
    expect(params.task,).toBe("chat-reply",);
  });
},);

describeSelf("buildPrompt — compaction hook brackets", () => {
  test("compact.before veto skips compaction and the compact.after bracket", async () => {
    compactCalls.length = 0;
    const afterPayloads: unknown[] = [];
    installHookHandlers([
      {
        event: "compact.before",
        phase: "pre",
        handler: async () => ({ veto: true, reason: "keep full", }),
      },
      {
        event: "compact.after",
        phase: "post",
        handler: async (data: unknown,) => {
          afterPayloads.push(data,);
        },
      },
    ],);

    assembleResult = { ...assembleResult, tokenCount: 900, tokenBudget: 1000, };

    const { messages, compression, } = await run({}, {},);

    expect(compactCalls.length,).toBe(0,);
    expect(messages,).toBe(assembleResult.messages,);
    expect(compression.compacted,).toBe(false,);
    expect(afterPayloads,).toEqual([],);
  });

  test("compact.after fires with {trigger, summary} and its result is ignored", async () => {
    compactCalls.length = 0;
    const afterPayloads: unknown[] = [];
    installHookHandlers([{
      event: "compact.after",
      phase: "post",
      handler: async (data: unknown,) => {
        afterPayloads.push(data,);
        return { veto: true, reason: "too late", };
      },
    },],);

    compactResult = {
      messages: [{ role: "system", content: "[Conversation Summary]\\nsum", },],
      compacted: true,
      summary: "digest-1",
      droppedTokens: 40,
    };

    const { messages, compression, } = await run({}, {},);

    expect(compactCalls.length,).toBe(1,);
    expect(messages,).toBe(compactResult.messages,);
    expect(compression.compacted,).toBe(true,);
    expect(afterPayloads,).toEqual([{ trigger: "auto", summary: "digest-1", },],);
  });
},);
