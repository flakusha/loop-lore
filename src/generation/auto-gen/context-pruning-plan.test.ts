// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import type { Kysely, } from "kysely";
import { upsertModelCapabilities, } from "../../admin/model-capabilities";
import type { DB, } from "../../db/schema";
import { createTestDb, } from "../../test-utils/create-test-db";
import { insertActors, insertChats, insertMessages, insertUsers, } from "../../test-utils/insert-helpers";
import { uid, } from "../../utils";
import type { ModelInfo, } from "../providers/types";
import {
  contextTokensForPin,
  matchRows,
  probeContext,
  resolveContextTokens,
} from "./context-pruning-plan";
import type { ContextMessageRow, } from "./context-pruning-plan";

let db: Kysely<DB>;
let chatId: string;
let actorId: string;

async function freshChat(): Promise<void> {
  ({ db, } = await createTestDb());
  const userId = uid();
  await insertUsers(db, "user", "User", { id: userId, } as never,);
  actorId = uid();
  await insertActors(db, "Actor", { id: actorId, user_id: userId, owner_id: userId, } as never,);
  chatId = uid();
  await insertChats(db, "Plan chat", userId, { id: chatId, } as never,);
}

afterEach(async () => {
  await db?.destroy();
},);

function makeModel(overrides: Partial<ModelInfo> = {},): ModelInfo {
  return {
    id: "gpt-4o",
    contextWindow: 128_000,
    maxOutput: 16_384,
    toolCalling: true,
    thinking: false,
    modalities: ["text", "image",],
    paramSize: undefined,
    ownedBy: "openai",
    ...overrides,
  };
}

function row(overrides: Partial<ContextMessageRow> = {},): ContextMessageRow {
  return {
    id: "m1",
    role: "user",
    content: "hello",
    created_at: "2024-01-01T00:00:00Z",
    token_count_total: null,
    actor_id: "a1",
    provider: null,
    model_id: null,
    ...overrides,
  };
}

describe("matchRows", () => {
  test("matches candidates to rows in candidate order, consuming duplicates once", () => {
    const rows = [
      row({ id: "r1", content: "same", },),
      row({ id: "r2", content: "same", },),
      row({ id: "r3", role: "assistant", content: "answer", },),
    ];

    const matched = matchRows([
      { role: "assistant", content: "answer", } as never,
      { role: "user", content: "same", } as never,
      { role: "user", content: "same", } as never,
      { role: "user", content: "same", } as never,
      { role: "user", content: "missing", } as never,
    ], rows,);

    expect(matched.map((m,) => m.id),).toEqual(["r3", "r1", "r2",],);
  });

  test("empty candidates match nothing", () => {
    expect(matchRows([], [row(),],),).toEqual([],);
  });
});

describe("contextTokensForPin / resolveContextTokens", () => {
  test("null provider or model resolves to null without a registry hit", async () => {
    await freshChat();
    expect(await contextTokensForPin(db, null, "gpt-4o",),).toBeNull();
    expect(await contextTokensForPin(db, "openai", null,),).toBeNull();
    expect(await resolveContextTokens(db, [row(),],),).toBeNull();
  });

  test("registered window wins for the newest pinned message", async () => {
    await freshChat();
    await upsertModelCapabilities(db, "openai", [makeModel(),],);
    expect(await contextTokensForPin(db, "openai", "gpt-4o",),).toBe(128_000,);
    expect(await contextTokensForPin(db, "openai", "unknown",),).toBeNull();

    // Newest pin is scanned from the end; a trailing unpinned row is skipped.
    const messages = [
      row({ id: "old", provider: "openai", model_id: "unknown", },),
      row({ id: "pinned", provider: "openai", model_id: "gpt-4o", },),
      row({ id: "tail", },),
    ];

    expect(await resolveContextTokens(db, messages,),).toBe(128_000,);
  });
});

describe("probeContext", () => {
  test("bounds token totals and reports the newest pin", async () => {
    await freshChat();
    await insertMessages(db, chatId, actorId, "user", "abcd", {
      id: "m-uncounted",
      created_at: "2024-01-01T00:00:00Z",
    },);

    await insertMessages(db, chatId, actorId, "assistant", "hi", {
      id: "m-counted",
      token_count_total: 100,
      provider: "openai",
      model_id: "gpt-4o",
      created_at: "2024-01-02T00:00:00Z",
    },);

    const probe = await probeContext(db, chatId,);
    expect(probe.count,).toBe(2,);
    // "abcd": lo=(4+3)/4=1 (sqlite int division), hi=(4+1)/2=2; plus fixed 100.
    expect(probe.tokensLo,).toBe(101,);
    expect(probe.tokensHi,).toBe(102,);
    expect(probe.provider,).toBe("openai",);
    expect(probe.modelId,).toBe("gpt-4o",);
    expect(probe.ambiguousPinned,).toBe(false,);
  });

  test("flags ambiguous newest pins sharing one timestamp", async () => {
    await freshChat();
    const ts = "2024-01-02T00:00:00Z";
    await insertMessages(db, chatId, actorId, "assistant", "a", {
      id: "m-a1",
      provider: "openai",
      model_id: "gpt-4o",
      created_at: ts,
    },);

    await insertMessages(db, chatId, actorId, "assistant", "b", {
      id: "m-a2",
      provider: "anthropic",
      model_id: "claude",
      created_at: ts,
    },);

    const probe = await probeContext(db, chatId,);
    expect(probe.ambiguousPinned,).toBe(true,);
  });

  test("empty chat probes to zero with no pin", async () => {
    await freshChat();
    const probe = await probeContext(db, chatId,);
    expect(probe,).toMatchObject({
      count: 0,
      tokensLo: 0,
      tokensHi: 0,
      provider: null,
      modelId: null,
      ambiguousPinned: false,
    },);
  });
});
