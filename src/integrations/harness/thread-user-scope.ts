// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * thread-user-scope.ts — the DATA-LAYER scope of a harness thread.
 *
 * A thread may read exactly ONE user's rows: the user its principal is
 * bound to. The binding is enforced in the QUERY (every read filters on the
 * thread's user id), never by redacting what came back, and a caller that
 * asks for another user's rows is REFUSED — the scope carries no parameter
 * that can widen it.
 *
 * Secrets come from the encrypted per-user store (`user_api_keys`), never
 * from the plaintext `users.settings` blob (RA-09).
 */

import type { Kysely, } from "kysely";
import { decryptValue, deriveUserKek, kekAad, } from "../../crypto/byok";
import type { DB, } from "../../db/schema";
import { type ThreadPrincipal, } from "./thread-principal";

/** The thread-scoped data access: bound to ONE user id. */
export interface ThreadUserScope {
  /** The user this scope is bound to. */
  readonly userId: string;
  /**
   * The bound user's settings blob. A foreign subject id is REFUSED (null):
   * the scope never widens to another user's row.
   */
  loadSettings(subjectUserId?: string,): Promise<string | null>;
  /**
   * The bound user's stored provider keys, decrypted and keyed by provider. A
   * foreign subject id is REFUSED (null).
   */
  loadApiKeys(subjectUserId?: string,): Promise<Record<string, string> | null>;
}

/** The BYOK config the stored provider keys are decrypted with. */
export interface ThreadByokConfig {
  /** Whether BYOK is enabled at all. */
  readonly enabled?: boolean;
  /** The master key the user's rows are sealed with. */
  readonly encryptionKey?: string;
}

/**
 * Build the data scope of one thread, bound to the thread's user.
 * @param input - the database handle, the thread principal and the BYOK config
 * @returns the scope; every read is filtered on the principal's user id
 */
export function threadUserScope(input: {
  database: Kysely<DB>;
  principal: ThreadPrincipal;
  byoKey?: ThreadByokConfig;
},): ThreadUserScope {
  const { database, principal, } = input;
  const userId = principal.userId;
  return {
    userId,
    loadSettings: async (subjectUserId?: string,) => {
      if (subjectUserId !== undefined && subjectUserId !== userId) { return null; }
      const row = await database
        .selectFrom("users",)
        .select("settings",)
        .where("id", "=", userId,)
        .executeTakeFirst();

      return row?.settings ?? null;
    },
    loadApiKeys: async (subjectUserId?: string,) => {
      if (subjectUserId !== undefined && subjectUserId !== userId) { return null; }
      const byoKey = input.byoKey;
      if (!byoKey?.enabled || !byoKey.encryptionKey) { return {}; }
      const rows = await database
        .selectFrom("user_api_keys",)
        .select(["provider_name", "api_key_encrypted", "key_version",],)
        .where("user_id", "=", userId,)
        .execute();

      const keys: Record<string, string> = {};
      for (const row of rows) {
        // v3+ rows open under the per-user KEK with userId:provider AAD;
        // v1/v2 rows keep the legacy global-secret path (no AAD was sealed
        // then).
        if ((row.key_version ?? 1) >= 3) {
          const userKek = await deriveUserKek(byoKey.encryptionKey, userId,);
          keys[row.provider_name] = await decryptValue(
            row.api_key_encrypted,
            userKek,
            kekAad(userId, row.provider_name,),
          );

          continue;
        }

        keys[row.provider_name] = await decryptValue(row.api_key_encrypted, byoKey.encryptionKey,);
      }

      return keys;
    },
  };
}
