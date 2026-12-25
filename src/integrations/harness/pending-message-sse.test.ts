// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { randomUUID, } from "node:crypto";
import { AskUserContract, } from "../../generation/ask-user";
import { getOrCreateBuffer, removeBuffer, } from "../../generation/stream-buffer";
import { createLogger, } from "../../logger";
import { PENDING_MESSAGE_CHANGED, publishPendingMessageChanges, } from "./pending-message-sse";

try {
  createLogger({ level: "error", },);
} catch { /* already initialized */ }

/** Subscribe to one chat's live buffer and collect control frames. */
function watch(chatId: string,) {
  const buffer = getOrCreateBuffer(chatId,);
  const frames: { type: string; html: string }[] = [];
  const unsub = buffer.subscribe((event,) => {
    frames.push({ type: event.type, html: event.html, },);
  },);

  return {
    frames,
    done: () => {
      unsub();
      removeBuffer(chatId,);
    },
  };
}

describe("pending_message:changed SSE transport", () => {
  it("publishes one control frame per state change and maps the outbox", () => {
    const chatId = `pm-sse-${randomUUID()}`;
    const contract = new AskUserContract();
    const watcher = watch(chatId,);
    try {
      expect(contract.ask({ chatId, question: "Which path?", },).ok,).toBe(true,);
      expect(publishPendingMessageChanges(contract,),).toBe(1,);
      expect(watcher.frames.length,).toBe(1,);
      expect(watcher.frames[0]!.type,).toBe(PENDING_MESSAGE_CHANGED,);
      const pending = JSON.parse(watcher.frames[0]!.html,);
      expect(pending.chatId,).toBe(chatId,);
      expect(pending.pending.question,).toBe("Which path?",);
      expect(pending.pending.askId,).toBe(contract.pendingFor(chatId,)?.askId,);

      const answered = contract.answer({ chatId, answer: "Left", },);
      expect(answered.ok,).toBe(true,);
      expect(publishPendingMessageChanges(contract,),).toBe(1,);
      expect(watcher.frames.length,).toBe(2,);
      expect(JSON.parse(watcher.frames[1]!.html,).pending,).toBeNull();

      // A replayed answer has no outbox event: it cannot fire twice.
      expect(contract.answer({ chatId, answer: "Left", },).ok,).toBe(false,);
      expect(publishPendingMessageChanges(contract,),).toBe(0,);
      expect(watcher.frames.length,).toBe(2,);
    } finally {
      watcher.done();
    }
  });

  it("publishes dismissal once and exposes a state view", () => {
    const chatId = `pm-dismiss-${randomUUID()}`;
    const contract = new AskUserContract();
    const watcher = watch(chatId,);
    try {
      contract.ask({ chatId, question: "Stay?", },);
      publishPendingMessageChanges(contract,);
      expect(contract.pendingMessageState(chatId,).pending?.question,).toBe("Stay?",);

      expect(contract.dismiss(chatId,),).toBe(true,);
      expect(publishPendingMessageChanges(contract,),).toBe(1,);
      expect(contract.pendingMessageState(chatId,).pending,).toBeNull();
      expect(contract.dismiss(chatId,),).toBe(false,);
      expect(publishPendingMessageChanges(contract,),).toBe(0,);
      expect(watcher.frames.length,).toBe(2,);
      expect(watcher.frames[1]!.type,).toBe(PENDING_MESSAGE_CHANGED,);
    } finally {
      watcher.done();
    }
  });
});
