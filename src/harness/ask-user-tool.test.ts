// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { GenerationStatus, } from "../db/enums";
import { askUserContract, } from "../generation/ask-user";
import {
  type ActiveGeneration,
  activeGenerations,
  chatToAttempt,
} from "../generation/cancellation-tracker";
import { getOrCreateBuffer, removeBuffer, } from "../generation/stream-buffer";
import { createLogger, } from "../logger";
import type { ToolExecutionContext, } from "../plugins/types";
import { ASK_USER, askUserTool, } from "./ask-user-tool";

createLogger({ level: "error", },);

function ctx(chatId: string,): ToolExecutionContext {
  return { chatId, actorId: "actor", db: {} as never, };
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
    const chatId = "ask-tool-pause";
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
});
