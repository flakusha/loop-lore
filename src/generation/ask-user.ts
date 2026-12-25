// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ask-user.ts — the small native `ask_user` contract: pause a running
 * generation for an inline answer, then resume it through the steer seam.
 *
 * Two shipped seams are reused, not reimplemented:
 *  - harness abort: `cancelGeneration` stops the in-flight attempt (the
 *    pause half); the pending ask is the outbox entry that survives the stop.
 *  - XG-04 steer seam: asks are keyed by chatId and published as control
 *    events; an inline answer on that chatId is handed back as a steer
 *    instruction so generation resumes with the answer.
 *
 * Auto-approval is HELD: there is no auto-allow path. The only way out of a
 * parked ask is an explicit inline answer (user or tool result).
 *
 * Native loop-lore code from described behavior only. Comparator (pattern
 * only): ask the user, pause, continue with the answer — no upstream code,
 * schema, spec or manifest is vendored.
 */

import { randomUUID, } from "node:crypto";
import { CancelReason, CancelSource, } from "../db/enums";
import { cancelGeneration, } from "./cancellation-manager";

/** One question parked for an inline answer, keyed by chatId. */
export interface PendingAsk {
  readonly askId: string;
  readonly chatId: string;
  readonly question: string;
  readonly attemptId: string | null;
  readonly createdAt: string;
}

/** The control events published on the outbox (XG-04 pending-message SSE seam). */
export interface AskUserControlEvent {
  readonly chatId: string;
  readonly type: "ask_user:pending" | "ask_user:answered" | "ask_user:dismissed";
  readonly askId: string;
}

/** Serializable view of a chat's pending message — null when nothing is parked. */
export interface PendingMessageState {
  readonly chatId: string;
  readonly pending: {
    readonly askId: string;
    readonly question: string;
    readonly createdAt: string;
  } | null;
}

/** Outcome of parking a question. */
export type AskResult =
  | { ok: true; askId: string; paused: boolean }
  | { ok: false; code: "already_pending" | "empty_question"; message: string };

/** Outcome of an inline answer; `steer` is injected to resume generation. */
export type AnswerResult =
  | { ok: true; askId: string; chatId: string; steer: string }
  | { ok: false; code: "no_pending_ask" | "empty_answer"; message: string };

/** Build the steer instruction that resumes a generation with the answer. */
function steerInstruction(question: string, answer: string,): string {
  return `Answer to your question "${question}": ${answer}`;
}

/**
 * Runtime-owned `ask_user` contract — the source of truth while the process
 * runs. The pending map and outbox are the in-memory half of the steer seam;
 * `pending-message-store` persists one row per ask so a parked question can
 * be restored on boot.
 */
export class AskUserContract {
  private readonly pending = new Map<string, PendingAsk>();
  private readonly outbox: AskUserControlEvent[] = [];

  /**
   * Park a question for the chat and abort its in-flight attempt (if any).
   * @param opts.chatId - the chat whose generation is paused
   * @param opts.question - the inline question shown to the user
   * @param opts.attemptId - the in-flight generation attempt to abort
   * @returns the parked ask id and whether an attempt was actually paused
   */
  ask(opts: { chatId: string; question: string; attemptId?: string },): AskResult {
    const question = opts.question?.trim() ?? "";
    if (!opts.chatId || !question) {
      return { ok: false, code: "empty_question", message: "ask_user needs a chatId and a question", };
    }

    if (this.pending.has(opts.chatId,)) {
      return { ok: false, code: "already_pending", message: "an ask is already pending for this chat", };
    }

    const askId = randomUUID();
    this.pending.set(opts.chatId, {
      askId,
      chatId: opts.chatId,
      question,
      attemptId: opts.attemptId ?? null,
      createdAt: new Date().toISOString(),
    },);

    const paused = opts.attemptId
      ? cancelGeneration({
        attemptId: opts.attemptId,
        reason: CancelReason.UserCancel,
        source: CancelSource.User,
        detail: `ask_user:${askId}`,
      },)
      : false;

    this.outbox.push({ chatId: opts.chatId, type: "ask_user:pending", askId, },);

    return { ok: true, askId, paused, };
  }

  /**
   * Resolve a parked ask with an inline answer. Consumes the ask so a replayed
   * answer cannot resume the same generation twice (idempotent outbox replay).
   * @param opts.chatId - the chat the answer belongs to
   * @param opts.answer - the inline answer text
   * @returns the steer instruction to inject, or a refusal
   */
  answer(opts: { chatId: string; answer: string },): AnswerResult {
    const answer = opts.answer?.trim() ?? "";
    if (!answer) {
      return { ok: false, code: "empty_answer", message: "ask_user needs a non-empty answer", };
    }

    const ask = this.pending.get(opts.chatId,);
    if (!ask) {
      // Auto-approval is held: an answer with no parked ask cannot resume.
      return { ok: false, code: "no_pending_ask", message: "no ask is pending for this chat", };
    }

    this.pending.delete(opts.chatId,);
    this.outbox.push({ chatId: ask.chatId, type: "ask_user:answered", askId: ask.askId, },);
    return {
      ok: true,
      askId: ask.askId,
      chatId: ask.chatId,
      steer: steerInstruction(ask.question, answer,),
    };
  }

  /**
   * Dismiss a parked ask without answering it — no steer is produced and a
   * replayed dismissal publishes nothing.
   * @param chatId - the chat whose ask is dropped
   * @returns whether an ask was actually removed
   */
  dismiss(chatId: string,): boolean {
    const ask = this.pending.get(chatId,);
    if (!ask) { return false; }
    this.pending.delete(chatId,);
    this.outbox.push({ chatId, type: "ask_user:dismissed", askId: ask.askId, },);
    return true;
  }

  /** The parked ask for a chat, or undefined. */
  pendingFor(chatId: string,): PendingAsk | undefined {
    return this.pending.get(chatId,);
  }

  /** Serializable state for the chat's pending-message banner. */
  pendingMessageState(chatId: string,): PendingMessageState {
    const ask = this.pending.get(chatId,);
    return {
      chatId,
      pending: ask
        ? { askId: ask.askId, question: ask.question, createdAt: ask.createdAt, }
        : null,
    };
  }

  /**
   * Restore a persisted ask on boot: no abort, no control event.
   * @param ask
   */
  restore(ask: PendingAsk,): void {
    if (this.pending.has(ask.chatId,)) { return; }
    this.pending.set(ask.chatId, ask,);
  }

  /**
   * Withdraw an ask whose persistence failed, including its outbox event.
   * @param chatId
   * @param askId
   */
  withdraw(chatId: string, askId: string,): void {
    if (this.pending.get(chatId,)?.askId !== askId) { return; }
    this.pending.delete(chatId,);
    this.outbox.splice(
      0,
      this.outbox.length,
      ...this.outbox.filter((event,) => event.chatId !== chatId || event.askId !== askId),
    );
  }

  /** Drain the control-event outbox (SSE publish); replay-safe once drained. */
  drainOutbox(): AskUserControlEvent[] {
    return this.outbox.splice(0,);
  }
}

/** The process-owned instance shared by the tool handler and answer delivery. */
export const askUserContract = new AskUserContract();
