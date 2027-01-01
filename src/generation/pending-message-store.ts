// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * pending-message-store.ts — restart persistence for parked ask_user questions.
 *
 * The shared in-memory AskUserContract remains the runtime source of truth;
 * these rows only let a parked question be restored after a process restart.
 */
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { getLogger, } from "../logger";
import { type AskUserContract, askUserContract, type PendingAsk, } from "./ask-user";

interface PendingMessageRow {
  chat_id: string;
  ask_id: string;
  question: string;
  attempt_id: string | null;
  created_at: string;
}

/** @param row - the persisted row @returns the runtime ask shape */
function toAsk(row: PendingMessageRow,): PendingAsk {
  return {
    askId: row.ask_id,
    chatId: row.chat_id,
    question: row.question,
    attemptId: row.attempt_id,
    createdAt: row.created_at,
  };
}

/**
 * Park one ask in the DB after the in-memory ask succeeds.
 * @param database
 * @param ask
 */
export async function insertPendingMessage(database: Kysely<DB>, ask: PendingAsk,): Promise<void> {
  await database
    .insertInto("pending_messages",)
    .values({
      chat_id: ask.chatId,
      ask_id: ask.askId,
      question: ask.question,
      attempt_id: ask.attemptId,
      created_at: ask.createdAt,
    },)
    .execute();
}

/** @param database @returns every parked ask, oldest rows first */
export async function listPendingMessages(database: Kysely<DB>,): Promise<PendingAsk[]> {
  const rows = await database
    .selectFrom("pending_messages",)
    .select(["chat_id", "ask_id", "question", "attempt_id", "created_at",],)
    .orderBy("created_at", "asc",)
    .execute();

  return rows.map(toAsk,);
}

/**
 * Drop the row after a successful answer/dismiss.
 * @param database
 * @param chatId
 */
export async function deletePendingMessage(database: Kysely<DB>, chatId: string,): Promise<void> {
  await database
    .deleteFrom("pending_messages",)
    .where("chat_id", "=", chatId,)
    .execute();
}

/**
 * Boot-time restore: parked rows become in-memory asks without re-aborting a
 * generation or publishing a control frame (no client is connected yet).
 * @param database
 * @param contract
 * @returns the number of rows restored
 */
export async function hydratePendingMessages(
  database: Kysely<DB>,
  contract: AskUserContract = askUserContract,
): Promise<number> {
  try {
    const asks = await listPendingMessages(database,);

    for (const ask of asks) { contract.restore(ask,); }
    return asks.length;
  } catch (error) {
    // Boot must not fail because one parked row is unreadable; log and move on.
    getLogger().error(
      "pending-message hydration failed",
      error instanceof Error ? error : new Error(String(error,),),
    );

    return 0;
  }
}
