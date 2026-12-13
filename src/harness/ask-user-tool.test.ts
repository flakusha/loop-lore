// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterAll, beforeAll, describe, expect, it, } from "bun:test";
import type { Kysely, } from "kysely";
import { GenerationStatus, } from "../db/enums";
import type { DB, } from "../db/schema";
import { askUserContract, } from "../generation/ask-user";
import {
  type ActiveGeneration,
  activeGenerations,
  chatToAttempt,
} from "../generation/cancellation-tracker";
import { listPendingMessages, } from "../generation/pending-message-store";
import { getOrCreateBuffer, removeBuffer, } from "../generation/stream-buffer";
import { createLogger, } from "../logger";
import type { ToolExecutionContext, } from "../plugins/types";
import { createTestDb, destroyTestDb, type TestDb, } from "../test-utils/create-test-db";
import { ASK_USER, askUserTool, } from "./ask-user-tool";

createLogger({ level: "error", },);

let fixture: TestDb;

beforeAll(async () => {
  fixture = await createTestDb();
},);

afterAll(async () => {
  await destroyTestDb(fixture,);
},);

function ctx(chatId: string, database: Kysely<DB> = fixture.db,): ToolExecutionContext {
  return { chatId, actorId: "actor", db: database, };
}

function park(chatId: string, attemptId: string,): AbortController {
  const controller = new AbortController();
  activeGenerations.set(attemptId, {
    attemptId,
    chatId,
    status: GenerationStatus.Streaming,
    abortController: controller,
    repetitionDetector: { getBufferText: () => "", },
  } as unknown as ActiveGeneration,);

  chatToAttempt.set(chatId, attemptId,);
  return controller;
}

describe("ask_user builtin tool", () => {
  it("parks the question, aborts the live generation and publishes the pending control frame", async () => {
    const chatId = `ask-tool-pause-${crypto.randomUUID()}`;
    const controller = park(chatId, "att-pause",);
    const buffer = getOrCreateBuffer(chatId,);
    const frames: { type: string; html: string }[] = [];
    const unsub = buffer.subscribe((e,) => {
      frames.push({ type: e.type, html: e.html, },);
    },);

    const result = await askUserTool.handler({ question: "Which path?", }, ctx(chatId,),);
    unsub();
    removeBuffer(chatId,);

    expect(result.isError,).toBe(false,);
    const payload = JSON.parse(result.content,);
    expect(payload.awaiting,).toBe("inline_answer",);
    expect(payload.paused,).toBe(true,);
    expect(controller.signal.aborted,).toBe(true,);
    const control = frames.find((f,) => f.type === "pending_message:changed");
    expect(control,).toBeDefined();
    const state = JSON.parse(control!.html,);
    expect(state.chatId,).toBe(chatId,);
    expect(state.pending,).toMatchObject({ askId: payload.askId, question: "Which path?", },);
    expect(askUserContract.pendingFor(chatId,)?.question,).toBe("Which path?",);
    const rows = await listPendingMessages(fixture.db,);
    const row = rows.find((r,) => r.chatId === chatId);
    expect(row,).toBeDefined();
    expect(row,).toEqual(askUserContract.pendingFor(chatId,),);
    expect(typeof row!.createdAt,).toBe("string",);
    expect(payload.askId,).toBe(row!.askId,);
    expect(state.pending.askId,).toBe(row!.askId,);
  });

  it("refuses an empty question and an unbound context", async () => {
    const empty = await askUserTool.handler({ question: "  ", }, ctx("ask-tool-empty",),);
    expect(empty.isError,).toBe(true,);
    expect(JSON.parse(empty.content,).error,).toBe("question_required",);

    const unbound = await askUserTool.handler({ question: "Q?", }, undefined,);
    expect(unbound.isError,).toBe(true,);
    expect(JSON.parse(unbound.content,).error,).toBe("ask_user_unbound",);
  });

  it("refuses a second ask while one is pending for the chat", async () => {
    const chatId = "ask-tool-twice";
    const first = await askUserTool.handler({ question: "First?", }, ctx(chatId,),);
    const second = await askUserTool.handler({ question: "Second?", }, ctx(chatId,),);
    expect(first.isError,).toBe(false,);
    expect(second.isError,).toBe(true,);
    expect(JSON.parse(second.content,).error,).toBe("already_pending",);
    expect(ASK_USER,).toBe("ask_user",);
  });

  it("withdraws the ask and publishes nothing when persistence fails", async () => {
    const chatId = "ask-tool-persist-fail";
    const buffer = getOrCreateBuffer(chatId,);
    const frames: { type: string }[] = [];
    const unsub = buffer.subscribe((event,) => {
      frames.push({ type: event.type, },);
    },);

    const brokenDb = {
      insertInto: () => ({
        values: () => ({
          execute: async () => {
            throw new Error("db down",);
          },
        }),
      }),
    } as unknown as Kysely<DB>;

    const result = await askUserTool.handler({ question: "Q?", }, ctx(chatId, brokenDb,),);
    unsub();
    removeBuffer(chatId,);

    expect(result.isError,).toBe(true,);
    expect(JSON.parse(result.content,).error,).toBe("pending_message_persist_failed",);
    expect(askUserContract.pendingFor(chatId,),).toBeUndefined();
    expect(frames,).toEqual([],);
  });
});
