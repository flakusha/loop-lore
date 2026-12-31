// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Prompt/turn trace route tests.
 *
 * Covers seeded turn reconstruction, per-call vs cumulative usage semantics,
 * failure/cancel/retry/tool-result terminal outcomes, aux telemetry
 * correlation, bounded response lists, the owner/admin-chat authz matrix,
 * and the guarantee that unrelated aggregate endpoints never expose raw
 * prompt/message content.
 */
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { Elysia, } from "elysia";
import { auxTelemetryRoutes, } from "../routes/admin/aux-telemetry";
import { llmUsageRoutes, } from "../routes/telemetry-llm-usage";
import { hashId, } from "../telemetry/service";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import {
  insertActors,
  insertChatParticipants,
  insertChats,
  insertGenerationAttempts,
  insertMessages,
  insertTelemetryEvents,
  insertUsers,
} from "../test-utils/insert-helpers";
import { handleChatTrace, MAX_TRACE_ATTEMPTS, MAX_TRACE_AUX, MAX_TRACE_MESSAGES, } from "./trace-route";

const T0 = "2026-12-31T10:00:00.000Z";
const T1 = "2026-12-31T10:00:02.000Z";
const T2 = "2026-12-31T10:00:04.000Z";

interface Fixture {
  db: TestDb["db"];
  sqlite: TestDb["sqlite"];
  ownerId: string;
  otherId: string;
  ownerActorId: string;
  otherActorId: string;
  assistantActorId: string;
  chatId: string;
  parentId: string;
  targetId: string;
}

async function makeFixture(): Promise<Fixture> {
  const created = await createTestDb();
  const ownerId = `owner-${crypto.randomUUID()}`;
  const otherId = `other-${crypto.randomUUID()}`;
  const ownerActorId = `actor-user-${crypto.randomUUID()}`;
  const otherActorId = `actor-other-${crypto.randomUUID()}`;
  const assistantActorId = `actor-ai-${crypto.randomUUID()}`;
  const chatId = `chat-${crypto.randomUUID()}`;

  await insertUsers(created.db, `owner-${crypto.randomUUID()}`, "Owner", { id: ownerId, } as never,);
  await insertUsers(created.db, `other-${crypto.randomUUID()}`, "Other", { id: otherId, } as never,);
  await insertActors(created.db, "Owner", {
    id: ownerActorId,
    actor_type: "user",
    user_id: ownerId,
  },);

  await insertActors(created.db, "Other", {
    id: otherActorId,
    actor_type: "user",
    user_id: otherId,
  },);

  await insertActors(created.db, "Assistant", {
    id: assistantActorId,
    actor_type: "character",
    owner_id: ownerId,
    agent_type: "ai",
  },);

  // Public chat so the test proves public visibility does not open prompt
  // traces to non-owners through checkChatAccess-like semantics.
  await insertChats(created.db, "Trace Chat", ownerId, { id: chatId, visibility: "public", } as never,);
  await insertChatParticipants(created.db, chatId, ownerActorId, { role_in_chat: "owner", } as never,);
  await insertChatParticipants(created.db, chatId, otherActorId,);

  const parentId = await insertMessages(created.db, chatId, ownerActorId, "user", "Hello prompt marker", {
    id: `parent-${crypto.randomUUID()}`,
    created_at: T0,
    token_count_prompt: 11,
    token_count_completion: 0,
    token_count_total: 11,
  },);

  const targetId = await insertMessages(
    created.db,
    chatId,
    assistantActorId,
    "assistant",
    "Assistant output.",
    {
      id: `target-${crypto.randomUUID()}`,
      parent_id: parentId,
      created_at: T2,
      status: "confirmed",
      model_id: "gpt-test",
      provider: "openai",
      token_count_prompt: 999,
      token_count_completion: 888,
      token_count_total: 1887,
      generation_time_ms: 320,
      tokens_per_second: 40,
      tool_calls: JSON.stringify([
        { id: "call-1", type: "function", function: { name: "rollDice", arguments: '{"secret":"tool-arg-secret"}', }, },
      ],),
      metadata: JSON.stringify({
        quality: {
          repetitionRate: 0.1,
          finishReason: "stop",
          presetName: "default",
          insertKind: "generated",
          layerTrace: {
            sections: [
              { name: "system", chars: 10, tokens: 2, dropped: false, },
              { name: "history", chars: 20, tokens: 5, dropped: true, },
            ],
            compression: {
              droppedTokens: 3,
              droppedSections: ["lore",],
              compacted: true,
              compactedTokens: 7,
              overBudgetTokens: 9,
            },
          },
        },
      },),
    },
  );

  return {
    db: created.db,
    sqlite: created.sqlite,
    ownerId,
    otherId,
    ownerActorId,
    otherActorId,
    assistantActorId,
    chatId,
    parentId,
    targetId,
  };
}

async function seedTurnDetails(f: Fixture,): Promise<{ attemptIds: string[]; auxIds: string[]; toolResultId: string }> {
  const toolResultId = await insertMessages(f.db, f.chatId, f.assistantActorId, "assistant", "Tool result content", {
    id: `tool-${crypto.randomUUID()}`,
    parent_id: null,
    content_type: "tool_result",
    created_at: T1,
    status: "confirmed",
    metadata: JSON.stringify({ tool_call_id: "call-1", tool_name: "rollDice", tool_error: true, },),
  },);

  const a1 = await insertGenerationAttempts(
    f.db,
    f.chatId,
    f.parentId,
    f.assistantActorId,
    `idem-${crypto.randomUUID()}`,
    "gpt-fail",
    "openai",
    {
      id: `att-${crypto.randomUUID()}`,
      status: "failed",
      started_at: "2026-12-31T10:00:00.500Z",
      completed_at: "2026-12-31T10:00:01.000Z",
      error_message: "provider exploded",
      prompt_tokens: 10,
      completion_tokens: 0,
      total_tokens: 10,
    },
  );

  const a2 = await insertGenerationAttempts(
    f.db,
    f.chatId,
    f.parentId,
    f.assistantActorId,
    `idem-${crypto.randomUUID()}`,
    "gpt-cancel",
    "openai",
    {
      id: `att-${crypto.randomUUID()}`,
      status: "cancelled",
      parent_attempt_id: a1,
      cancel_reason: "user_cancel",
      cancel_source: "user",
      cancel_reason_detail: "user pressed stop",
      started_at: "2026-12-31T10:00:01.200Z",
      completed_at: "2026-12-31T10:00:01.800Z",
      prompt_tokens: 20,
      completion_tokens: 5,
      total_tokens: 25,
    },
  );

  const a3 = await insertGenerationAttempts(
    f.db,
    f.chatId,
    f.parentId,
    f.assistantActorId,
    `idem-${crypto.randomUUID()}`,
    "gpt-test",
    "openai",
    {
      id: `att-${crypto.randomUUID()}`,
      status: "completed",
      parent_attempt_id: a2,
      started_at: "2026-12-31T10:00:02.500Z",
      completed_at: "2026-12-31T10:00:03.500Z",
      prompt_tokens: 30,
      completion_tokens: 15,
      total_tokens: 45,
      generation_time_ms: 500,
      streaming_chunks_received: 4,
      delivery_confirmed_at: T2,
    },
  );

  const auxIds: string[] = [];
  auxIds.push(
    await insertTelemetryEvents(f.db, "aux.call", "2026-12-31T10:00:02.200Z", {
      id: `aux-${crypto.randomUUID()}`,
      chat_id: hashId(f.chatId,),
      source: "server",
      event_data: JSON.stringify({
        task: "judge",
        role: "auxiliary",
        model: "aux-model",
        provider: "openai",
        latencyMs: 120,
        success: true,
        promptTokens: 5,
        completionTokens: 2,
        transport: "decision",
      },),
    },),
  );

  auxIds.push(
    await insertTelemetryEvents(f.db, "aux.call", "2026-12-31T10:00:03.000Z", {
      id: `aux-${crypto.randomUUID()}`,
      chat_id: hashId(f.chatId,),
      source: "server",
      event_data: JSON.stringify({
        task: "safety",
        role: "auxiliary",
        model: "aux-model",
        provider: "openai",
        latencyMs: 40,
        success: false,
        error: "Connection timeout: leaked prompt marker",
      },),
    },),
  );

  return { attemptIds: [a1, a2, a3,], auxIds, toolResultId, };
}

describe("handleChatTrace authorization", () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await makeFixture();
  },);

  afterEach(async () => {
    await destroyTestDb({ db: f.db, sqlite: f.sqlite, },);
  },);

  test("owner, admin with admin.chat, other user, admin without content permission", async () => {
    const unauthenticated = await handleChatTrace(f.db, f.chatId, f.targetId, null, null,);
    expect(unauthenticated.status,).toBe(401,);

    const missingChat = await handleChatTrace(f.db, "missing-chat", f.targetId, f.ownerId, "user",);
    expect(missingChat.status,).toBe(404,);

    const missingMessage = await handleChatTrace(f.db, f.chatId, "missing-message", f.ownerId, "user",);
    expect(missingMessage.status,).toBe(404,);

    const owner = await handleChatTrace(f.db, f.chatId, f.targetId, f.ownerId, "user",);
    expect(owner.status,).toBe(200,);

    // Participant + public chat visibility still cannot read the trace.
    const other = await handleChatTrace(f.db, f.chatId, f.targetId, f.otherId, "user",);
    expect(other.status,).toBe(403,);

    // Moderator is an admin-adjacent role without the explicit admin.chat cap.
    const adminWithoutContent = await handleChatTrace(f.db, f.chatId, f.targetId, f.otherId, "moderator",);
    expect(adminWithoutContent.status,).toBe(403,);

    const adminWithContent = await handleChatTrace(f.db, f.chatId, f.targetId, f.otherId, "admin",);
    expect(adminWithContent.status,).toBe(200,);
  });
});

describe("handleChatTrace reconstruction", () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await makeFixture();
  },);

  afterEach(async () => {
    await destroyTestDb({ db: f.db, sqlite: f.sqlite, },);
  },);

  test("reconstructs seeded turn, attempts/usage, layer trace, tool result, and aux trail", async () => {
    const seeded = await seedTurnDetails(f,);

    // Unrelated aux rows: another chat and an out-of-window row must not leak.
    await insertTelemetryEvents(f.db, "aux.call", "2026-12-31T09:00:00.000Z", {
      id: `aux-old-${crypto.randomUUID()}`,
      chat_id: hashId(f.chatId,),
      source: "server",
      event_data: JSON.stringify({ task: "old", model: "old-model", provider: "openai", success: true, },),
    },);

    await insertTelemetryEvents(f.db, "aux.call", "2026-12-31T10:00:02.200Z", {
      id: `aux-other-chat-${crypto.randomUUID()}`,
      chat_id: hashId("another-chat",),
      source: "server",
      event_data: JSON.stringify({ task: "foreign", model: "foreign-model", provider: "openai", success: true, },),
    },);

    await insertTelemetryEvents(f.db, "generation.completed", "2026-12-31T10:00:02.200Z", {
      id: `gen-${crypto.randomUUID()}`,
      chat_id: hashId(f.chatId,),
      source: "server",
      event_data: JSON.stringify({ model: "gpt-test", provider: "openai", },),
    },);

    const res = await handleChatTrace(f.db, f.chatId, f.targetId, f.ownerId, "user",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      traceId: string;
      targetMessageId: string;
      turnParentMessageId: string;
      messages: {
        id: string;
        role: string;
        toolResult: { toolCallId: string | null; toolName: string | null; toolError: boolean } | null;
        toolCalls: { id: string; name: string }[];
        contentPreview: string | null;
      }[];
      attempts: {
        id: string;
        parentAttemptId: string | null;
        status: string;
        modelId: string;
        provider: string;
        cancelReason: string | null;
        cancelDetail: string | null;
        errorMessage: string | null;
        usage: { promptTokens: number | null; completionTokens: number | null; totalTokens: number | null };
      }[];
      usage: {
        basis: string;
        perCall: { attemptId: string; promptTokens: number | null; totalTokens: number | null }[];
        cumulative: { promptTokens: number; completionTokens: number; totalTokens: number; attemptsWithUsage: number };
        message: { promptTokens: number | null; completionTokens: number | null; totalTokens: number | null };
      };
      layerTrace: {
        sections: { name: string; tokens: number; dropped: boolean }[];
        compression: {
          droppedTokens: number;
          droppedSections: string[];
          compacted: boolean;
          compactedTokens: number;
          overBudgetTokens: number;
        };
      };
      auxTrail: { id: string; task: string; success: boolean; errorCategory: string | null; error?: string }[];
      auxTruncated: boolean;
      correlation: { traceId: string; attemptIds: string[]; toolCallIds: string[]; auxEventIds: string[] };
    };

    expect(body.traceId,).toBe(`${f.chatId}:${f.targetId}`,);
    expect(body.targetMessageId,).toBe(f.targetId,);
    expect(body.turnParentMessageId,).toBe(f.parentId,);

    const ids = body.messages.map((m,) => m.id);
    expect(ids,).toContain(f.targetId,);
    expect(ids,).toContain(f.parentId,);
    expect(ids,).toContain(seeded.toolResultId,);
    const targetMsg = body.messages.find((m,) => m.id === f.targetId)!;
    expect(targetMsg.toolCalls,).toEqual([{ id: "call-1", name: "rollDice", },],);
    expect(targetMsg.contentPreview,).toBe("Assistant output.",);
    const toolMsg = body.messages.find((m,) => m.id === seeded.toolResultId)!;
    expect(toolMsg.toolResult?.toolCallId,).toBe("call-1",);
    expect(toolMsg.toolResult?.toolError,).toBe(true,);

    // Attempts preserve failure/cancel/retry ordering and parent links.
    expect(body.attempts.map((a,) => a.id),).toEqual(seeded.attemptIds,);
    expect(body.attempts.map((a,) => a.status),).toEqual(["failed", "cancelled", "completed",],);
    expect(body.attempts[0]!.errorMessage,).toBe("provider exploded",);
    expect(body.attempts[1]!.cancelReason,).toBe("user_cancel",);
    expect(body.attempts[1]!.cancelDetail,).toBe("user pressed stop",);
    expect(body.attempts[1]!.parentAttemptId,).toBe(seeded.attemptIds[0]!,);
    expect(body.attempts[2]!.parentAttemptId,).toBe(seeded.attemptIds[1]!,);
    expect(body.attempts[2]!.modelId,).toBe("gpt-test",);
    expect(body.attempts[2]!.provider,).toBe("openai",);

    // Per-call vs cumulative usage: cumulative sums attempts only; message
    // totals (999/888/1887) are presented separately and never added.
    expect(body.usage.basis,).toBe("attempts",);
    expect(body.usage.perCall.length,).toBe(3,);
    expect(body.usage.cumulative,).toEqual({
      promptTokens: 60,
      completionTokens: 20,
      totalTokens: 80,
      attemptsWithUsage: 3,
    },);

    expect(body.usage.message,).toEqual({ promptTokens: 999, completionTokens: 888, totalTokens: 1887, },);

    expect(body.layerTrace.sections.map((s,) => s.name),).toEqual(["system", "history",],);
    expect(body.layerTrace.sections[1]!.dropped,).toBe(true,);
    expect(body.layerTrace.compression,).toEqual({
      droppedTokens: 3,
      droppedSections: ["lore",],
      compacted: true,
      compactedTokens: 7,
      overBudgetTokens: 9,
    },);

    // Aux trail: correlated rows only, raw error hidden behind category.
    expect(body.auxTrail.map((a,) => a.task),).toEqual(["judge", "safety",],);
    expect(body.auxTrail.map((a,) => a.id),).toEqual(seeded.auxIds,);
    expect(body.auxTrail[0]!.success,).toBe(true,);
    expect(body.auxTrail[1]!.success,).toBe(false,);
    expect(body.auxTrail[1]!.errorCategory,).toBe("timeout",);
    expect(body.auxTrail[1]!.error,).toBeUndefined();
    expect(JSON.stringify(body,),).not.toContain("leaked prompt marker",);
    expect(body.auxTruncated,).toBe(false,);

    // Stable correlation identifiers span attempts, tool calls, and aux rows.
    expect(body.correlation.traceId,).toBe(body.traceId,);
    expect(body.correlation.attemptIds,).toEqual(seeded.attemptIds,);
    expect(body.correlation.toolCallIds,).toContain("call-1",);
    expect(body.correlation.auxEventIds,).toEqual(seeded.auxIds,);
  });

  test("bounds messages, attempts, and aux rows with explicit truncated flags", async () => {
    for (let i = 0; i < MAX_TRACE_MESSAGES + 6; i++) {
      await insertMessages(f.db, f.chatId, f.assistantActorId, "assistant", `Sibling ${i}`, {
        id: `sib-${i}-${crypto.randomUUID()}`,
        parent_id: f.parentId,
        created_at: `2026-12-31T10:00:05.${String(i,).padStart(3, "0",)}Z`,
        status: "confirmed",
      },);
    }

    for (let i = 0; i < MAX_TRACE_ATTEMPTS + 3; i++) {
      await insertGenerationAttempts(
        f.db,
        f.chatId,
        f.parentId,
        f.assistantActorId,
        `idem-bound-${i}`,
        `model-${i}`,
        "openai",
        {
          id: `bound-att-${String(i,).padStart(2, "0",)}`,
          status: "failed",
          started_at: new Date(Date.UTC(2026, 11, 31, 10, 0, 0, i,),).toISOString(),
        },
      );
    }

    for (let i = 0; i < MAX_TRACE_AUX + 3; i++) {
      await insertTelemetryEvents(f.db, "aux.call", `2026-12-31T10:00:02.${String(i,).padStart(3, "0",)}Z`, {
        id: `bound-aux-${String(i,).padStart(2, "0",)}`,
        chat_id: hashId(f.chatId,),
        source: "server",
        event_data: JSON.stringify({ task: `task-${i}`, model: "m", provider: "openai", success: true, },),
      },);
    }

    const res = await handleChatTrace(f.db, f.chatId, f.targetId, f.ownerId, "user",);
    expect(res.status,).toBe(200,);
    const body = await res.json() as {
      messages: { id: string }[];
      attempts: unknown[];
      auxTrail: unknown[];
      messagesTruncated: boolean;
      attemptsTruncated: boolean;
      auxTruncated: boolean;
    };

    expect(body.messages.length,).toBe(MAX_TRACE_MESSAGES,);
    expect(body.messages.some((m,) => m.id === f.targetId),).toBe(true,);
    expect(body.attempts.length,).toBe(MAX_TRACE_ATTEMPTS,);
    expect(body.auxTrail.length,).toBe(MAX_TRACE_AUX,);
    expect(body.messagesTruncated,).toBe(true,);
    expect(body.attemptsTruncated,).toBe(true,);
    expect(body.auxTruncated,).toBe(true,);
  });
});

describe("aggregate analytics content separation", () => {
  let f: Fixture;
  beforeEach(async () => {
    f = await makeFixture();
  },);

  afterEach(async () => {
    await destroyTestDb({ db: f.db, sqlite: f.sqlite, },);
  },);

  test("raw prompt/message content never appears in unrelated aggregate endpoints", async () => {
    const secret = "RAW-MESSAGE-CONTENT-MARKER-7f3a";
    await insertMessages(f.db, f.chatId, f.assistantActorId, "assistant", secret, {
      id: `secret-${crypto.randomUUID()}`,
      parent_id: f.parentId,
      created_at: T2,
      metadata: JSON.stringify({ quality: { finishReason: "stop", }, },),
    },);

    const now = new Date().toISOString();
    await insertTelemetryEvents(f.db, "aux.call", now, {
      id: `agg-aux-${crypto.randomUUID()}`,
      chat_id: hashId(f.chatId,),
      source: "server",
      event_data: JSON.stringify({
        task: "judge",
        model: "m1",
        provider: "openai",
        latencyMs: 10,
        success: false,
        error: `${secret} timeout`,
        content: secret,
      },),
    },);

    await insertTelemetryEvents(f.db, "generation.completed", now, {
      id: `agg-gen-${crypto.randomUUID()}`,
      chat_id: hashId(f.chatId,),
      source: "server",
      event_data: JSON.stringify({
        model: "m1",
        provider: "openai",
        promptTokens: 3,
        completionTokens: 4,
        totalTokens: 7,
        latencyMs: 20,
        content: secret,
        prompt: secret,
      },),
    },);

    const auxApp = new Elysia()
      .derive(() => ({ userId: f.ownerId, userRole: "admin", }))
      .use(auxTelemetryRoutes({ database: f.db, config: {} as never, }, "",),);

    const auxRes = await auxApp.handle(
      new Request("http://localhost/admin/telemetry/aux?aggregate_only=true",),
    );

    expect(auxRes.status,).toBe(200,);
    const auxText = await auxRes.text();
    expect(auxText,).not.toContain(secret,);
    expect(auxText,).not.toContain("content",);

    const usageApp = new Elysia()
      .derive(() => ({ userId: f.ownerId, userRole: "admin", }))
      .use(llmUsageRoutes({ database: f.db, }, "",),);

    const usageRes = await usageApp.handle(
      new Request("http://localhost/telemetry/analytics/llm-usage",),
    );

    const usageText = await usageRes.text();
    expect(usageText,).not.toContain(secret,);
    expect(usageText,).not.toContain("RAW-MESSAGE",);
  });
});
