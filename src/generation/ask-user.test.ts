// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { beforeEach, describe, expect, it, } from "bun:test";
import { GenerationStatus, } from "../db/enums";
import { createLogger, } from "../logger";
import { AskUserContract, } from "./ask-user";
import {
  type ActiveGeneration,
  activeGenerations,
  chatToAttempt,
} from "./cancellation-tracker";

createLogger({ level: "error", },);

function parkAttempt(chatId: string, attemptId: string,): AbortController {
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

beforeEach(() => {
  activeGenerations.clear();
  chatToAttempt.clear();
},);

describe("ask_user pause/resume contract", () => {
  it("parks a question, publishes a pending event, and aborts the in-flight attempt", () => {
    const controller = parkAttempt("chat-a", "att-1",);
    const contract = new AskUserContract();

    const result = contract.ask({ chatId: "chat-a", question: "Which path?", attemptId: "att-1", },);

    expect(result.ok,).toBe(true,);
    if (!result.ok) { return; }
    expect(result.paused,).toBe(true,);
    expect(controller.signal.aborted,).toBe(true,);
    expect(contract.pendingFor("chat-a",)?.question,).toBe("Which path?",);
    expect(contract.drainOutbox(),).toEqual([{ chatId: "chat-a", type: "ask_user:pending", askId: result.askId, },],);
  });

  it("resumes once with the answer; a replayed answer is a no-op", () => {
    const contract = new AskUserContract();
    const asked = contract.ask({ chatId: "chat-b", question: "Proceed?", },);
    if (!asked.ok) { throw new Error("ask failed",); }
    contract.drainOutbox(); // pending published

    const first = contract.answer({ chatId: "chat-b", answer: "yes, proceed", },);
    expect(first,).toEqual({
      ok: true,
      askId: asked.askId,
      chatId: "chat-b",
      steer: 'Answer to your question "Proceed?": yes, proceed',
    },);

    expect(contract.pendingFor("chat-b",),).toBeUndefined();

    const replay = contract.answer({ chatId: "chat-b", answer: "yes, proceed", },);
    expect(replay,).toEqual({ ok: false, code: "no_pending_ask", message: "no ask is pending for this chat", },);
    expect(contract.drainOutbox(),).toEqual([
      { chatId: "chat-b", type: "ask_user:answered", askId: asked.askId, },
    ],);
  });

  it("keeps one open ask per chat without re-aborting", () => {
    const controller = parkAttempt("chat-c", "att-c",);
    const contract = new AskUserContract();
    const first = contract.ask({ chatId: "chat-c", question: "One?", attemptId: "att-c", },);
    const second = contract.ask({ chatId: "chat-c", question: "Two?", attemptId: "att-c", },);
    expect(second,).toEqual({
      ok: false,
      code: "already_pending",
      message: "an ask is already pending for this chat",
    },);

    expect(contract.pendingFor("chat-c",)?.question,).toBe("One?",);
    expect(contract.drainOutbox(),).toHaveLength(1,);
    expect(controller.signal.aborted,).toBe(true,);
    if (!first.ok) { throw new Error("ask failed",); }
    expect(first.askId,).toBeTruthy();
  });

  it("isolates chats: answering one does not disturb another pending ask", () => {
    const contract = new AskUserContract();
    contract.ask({ chatId: "chat-d", question: "D?", },);
    contract.ask({ chatId: "chat-e", question: "E?", },);
    const answer = contract.answer({ chatId: "chat-e", answer: "e", },);
    expect(answer.ok,).toBe(true,);
    expect(contract.pendingFor("chat-e",),).toBeUndefined();
    expect(contract.pendingFor("chat-d",)?.question,).toBe("D?",);
  });

  it("holds auto-approval: an answer with no parked ask cannot resume", () => {
    const contract = new AskUserContract();
    const answer = contract.answer({ chatId: "chat-f", answer: "auto", },);
    expect(answer,).toEqual({ ok: false, code: "no_pending_ask", message: "no ask is pending for this chat", },);
    expect(contract.drainOutbox(),).toEqual([],);
  });

  it("rejects empty questions and answers", () => {
    const contract = new AskUserContract();
    expect(contract.ask({ chatId: "chat-g", question: "   ", },),).toEqual({
      ok: false,
      code: "empty_question",
      message: "ask_user needs a chatId and a question",
    },);

    const asked = contract.ask({ chatId: "chat-g", question: "Q?", },);
    if (!asked.ok) { throw new Error("ask failed",); }
    expect(contract.answer({ chatId: "chat-g", answer: "  ", },),).toEqual({
      ok: false,
      code: "empty_answer",
      message: "ask_user needs a non-empty answer",
    },);
  });
});
