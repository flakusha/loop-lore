// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * thread-binding.ts — the binding a NON-admin harness thread runs under.
 *
 * The binding is the thread's principal (one user, one chat, one actor) plus
 * the thread user's provider keys, resolved server-side. The keys are
 * returned, NOT mounted: the caller materializes the 0600 mount files only
 * once the isolation gate has allowed the turn, so a refused turn writes no
 * secret to disk.
 *
 * Every refusal is a VALUE, never a throw: an unknown user, a caller that
 * is not a participant of the chat, an unwritable thread dir or an
 * unreadable key store denies.
 */

import type { Kysely, } from "kysely";
import { loadConfig, } from "../../config/load";
import type { DB, } from "../../db/schema";
import { getChildLogger, } from "../../logger";
import { resolveThreadPrincipal, type ThreadPrincipal, } from "./thread-principal";
import { type ThreadByokConfig, threadUserScope, } from "./thread-user-scope";

/** The resolution result — denials are values, never throws. */
export type ThreadBindingResolution =
  | { ok: true; principal: ThreadPrincipal; keys: Record<string, string> }
  | {
    ok: false;
    code: "unknown_user" | "chat_not_owned" | "root_unresolved" | "keys_unreadable";
    message: string;
  };

/**
 * The BYOK config section, or undefined when no config is readable. A
 * missing config means no user keys to mount — the thread still runs, with
 * no secret in it.
 * @returns the BYOK config, or undefined when it cannot be read
 */
function readByoKeyConfig(): ThreadByokConfig | undefined {
  try {
    return loadConfig().byoKey;
  } catch (error) {
    getChildLogger("harness-acp",)?.warn("harness thread: the BYOK config is unreadable", {
      error: error instanceof Error ? error.message : String(error,),
    },);

    return undefined;
  }
}

/**
 * Resolve the thread binding of a non-admin caller: the principal and the
 * thread user's own provider keys (unmounted).
 * @param input - the database handle and the caller's chat binding
 * @returns the binding, or a typed refusal
 * @throws {Error} never — a refusal is a value
 */
export async function resolveThreadBinding(input: {
  database: Kysely<DB>;
  userId: string | null;
  chatId: string;
  actorId: string;
},): Promise<ThreadBindingResolution> {
  const principal = await resolveThreadPrincipal({
    database: input.database,
    binding: { userId: input.userId, chatId: input.chatId, actorId: input.actorId, },
  },);

  if (!principal.ok) { return principal; }

  // The thread's OWN user's provider keys, read through the data-layer
  // scope: it is bound to the principal's user id and refuses any other
  // user's rows.
  const scope = threadUserScope({
    database: input.database,
    principal: principal.principal,
    byoKey: readByoKeyConfig(),
  },);

  let keys: Record<string, string> | null;
  try {
    keys = await scope.loadApiKeys();
  } catch (error) {
    // A key row that does not open is a REFUSAL, not a crash: the turn is
    // denied instead of taking the whole dispatch down.
    return {
      ok: false,
      code: "keys_unreadable",
      message: `the thread's own provider keys are not readable: ${(error as Error).message}`,
    };
  }

  // null is the scope's REFUSAL value for a foreign subject; the thread asks
  // for its own rows, so the branch is unreachable - keep it a typed refusal.
  if (keys === null) {
    return {
      ok: false,
      code: "keys_unreadable",
      message: "the thread's own provider keys are not readable",
    };
  }

  return { ok: true, principal: principal.principal, keys, };
}
