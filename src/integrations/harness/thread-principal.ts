// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * thread-principal.ts — the security principal of ONE harness thread
 * (TASK-harness-per-thread-principal-and-secret-mount).
 *
 * A THREAD is one authenticated user's harness work in one chat, as one
 * actor. The thread id is DERIVED from that binding — never asserted by a
 * caller — so two users never land in the same thread, and one user in two
 * chats never shares a child process, an ACP session, a secret mount or a
 * permission FIFO.
 *
 * The principal is minted server-side and every refusal is a VALUE, never a
 * throw: an unknown user, a caller that is not a participant of the chat, or
 * an unwritable thread dir denies. Its kind is the closed vocabulary's
 * `user-worktree` (the worktree-scoped user session): the thread dir IS that
 * worktree — the child's cwd and the FS bridge root.
 */

import type { Kysely, } from "kysely";
import { createHash, } from "node:crypto";
import fs from "node:fs/promises";
import { join, } from "node:path";
import { OwnershipError, requireChatParticipant, } from "../../chat/ownership";
import { resolveInstanceDir, } from "../../config/state-dir";
import type { DB, } from "../../db/schema";
import { HARNESS_DIR, } from "../../harness/exec-log";
import { asError, } from "../../utils";
import type { Brand, } from "../../utils/brands";

/** The branded thread id — the subject a thread's work is attributed to. */
export type HarnessThreadId = Brand<string, "HarnessThreadId">;

/** The env var carrying the thread's subject to the child (never a secret). */
export const HARNESS_THREAD_ID_ENV = "HARNESS_THREAD_ID";

/** The binding a thread is derived from: the caller and the chat. */
export interface ThreadBinding {
  /** The authenticated user id; null denies (an unattributed turn has no principal). */
  readonly userId: string | null;
  /** The chat the turn's rows belong to. */
  readonly chatId: string;
  /** The actor the turn's rows are attributed to. */
  readonly actorId: string;
}

/** The resolved principal of one thread. */
export interface ThreadPrincipal {
  /** The thread id — the audit subject of everything the thread does. */
  readonly id: HarnessThreadId;
  /** The user the thread belongs to — the ONLY user its rows may reach. */
  readonly userId: string;
  /** The thread dir: the child's cwd and the FS bridge root. */
  readonly root: string;
}

/** The resolution result — denials are values, never throws. */
export type ThreadPrincipalResolution =
  | { ok: true; principal: ThreadPrincipal }
  | {
    ok: false;
    code: "unknown_user" | "chat_not_owned" | "root_unresolved";
    message: string;
  };

/**
 * Derive the thread id from the binding. Fail-closed: an empty user, chat or
 * actor has no thread.
 * @param binding - the authenticated user and the chat/actor binding
 * @returns the thread id, or null when the binding is incomplete
 */
export function harnessThreadId(binding: ThreadBinding,): HarnessThreadId | null {
  const userId = binding.userId?.trim() ?? "";
  const chatId = binding.chatId.trim();
  const actorId = binding.actorId.trim();
  if (userId === "" || chatId === "" || actorId === "") { return null; }
  return `${userId}:${chatId}:${actorId}` as HarnessThreadId;
}

/**
 * The thread's dir under the instance dir: one private directory per (user,
 * thread). The FS root of the thread is this directory.
 * @param instanceDir - the instance-scoped root
 * @param userId - the thread's user
 * @param threadId - the thread id
 * @returns the absolute thread dir
 */
export function threadDirFor(
  instanceDir: string,
  userId: string,
  threadId: HarnessThreadId,
): string {
  const userSegment = userId.replace(/[^A-Za-z0-9_-]/g, "_",);
  const threadSegment = createHash("sha256",).update(threadId,).digest("hex",).slice(0, 32,);
  return join(instanceDir, HARNESS_DIR, "threads", userSegment, threadSegment,);
}

/**
 * Resolve the thread principal. Fail-closed: the user must exist, the caller
 * must be a participant of the chat, and the thread dir must be creatable.
 * @param input - the database handle and the chat binding
 * @returns the principal, or a typed refusal
 */
export async function resolveThreadPrincipal(input: {
  database: Kysely<DB>;
  binding: ThreadBinding;
},): Promise<ThreadPrincipalResolution> {
  const userId = input.binding.userId?.trim() ?? "";
  if (userId === "") {
    return {
      ok: false,
      code: "unknown_user",
      message: "a harness thread needs an authenticated user",
    };
  }

  const id = harnessThreadId({ ...input.binding, userId, },);
  if (id === null) {
    return {
      ok: false,
      code: "unknown_user",
      message: "a harness thread needs a chat and an actor",
    };
  }

  const user = await input.database
    .selectFrom("users",)
    .select("id",)
    .where("id", "=", userId,)
    .executeTakeFirst();

  if (!user) {
    return { ok: false, code: "unknown_user", message: `unknown user "${userId}"`, };
  }

  try {
    // The CALLER must be a participant of the chat: the thread belongs to the
    // USER, so chat ownership is the user's own participant row. The ACTOR
    // only attributes the rows the turn writes — a character the caller
    // impersonates carries no participant row of its own
    // (`chat_participants.impersonate_actor_id`), so requiring one would
    // refuse every persona turn.
    await requireChatParticipant(input.database, input.binding.chatId, userId,);
  } catch (error) {
    if (error instanceof OwnershipError) {
      return { ok: false, code: "chat_not_owned", message: error.message, };
    }

    throw error;
  }

  const root = threadDirFor(resolveInstanceDir(process.env,), userId, id,);
  try {
    await fs.mkdir(root, { recursive: true, mode: 0o700, },);
  } catch (error) {
    return {
      ok: false,
      code: "root_unresolved",
      message: `the thread dir could not be created: ${asError(error,).message}`,
    };
  }

  return { ok: true, principal: { id, userId, root, }, };
}
