// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * thread-binding.ts — the binding a NON-admin harness thread runs under.
 *
 * The binding is TWO things, resolved server-side: the thread's principal
 * (one user, one chat, one actor) and the secret mount inside the thread
 * dir. The mount holds the thread user's provider keys as 0600 files — the
 * child receives the mount PATH only; a secret value never leaves the
 * server.
 *
 * Every refusal is a VALUE, never a throw: an unknown user, a caller that
 * is not a participant of the chat, an unwritable thread dir or an
 * unreadable key store denies.
 */

import type { Kysely, } from "kysely";
import { loadConfig, } from "../../config/load";
import type { DB, } from "../../db/schema";
import { getChildLogger, } from "../../logger";
import { type HarnessThreadBinding, } from "./isolation-gate";
import { resolveThreadPrincipal, } from "./thread-principal";
import { mountThreadSecrets, type ThreadSecretMount, } from "./thread-secret-mount";
import { type ThreadByokConfig, threadUserScope, } from "./thread-user-scope";

/** The resolution result — denials are values, never throws. */
export type ThreadBindingResolution =
  | { ok: true; binding: HarnessThreadBinding }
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
 * secret mount inside the thread dir.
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

  const keys = await scope.loadApiKeys();
  if (keys === null) {
    return {
      ok: false,
      code: "keys_unreadable",
      message: "the thread's own provider keys are not readable",
    };
  }

  let mount: ThreadSecretMount;
  try {
    mount = await mountThreadSecrets({ root: principal.principal.root, secrets: keys, },);
  } catch (error) {
    return {
      ok: false,
      code: "root_unresolved",
      message: `the thread's secret mount could not be created: ${(error as Error).message}`,
    };
  }

  return { ok: true, binding: { principal: principal.principal, mount, }, };
}
