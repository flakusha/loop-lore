// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import { GenerationStatus, } from "../../db/enums";
import type { DB, } from "../../db/schema";

/**
 * Check if a generation attempt with the given idempotency key
 * is in-flight (to prevent duplicate retries).
 * @param db
 * @param idempotencyKey
 * @returns {Promise<boolean>}
 */
export async function hasInFlightGeneration(db: Kysely<DB>, idempotencyKey: string,): Promise<boolean> {
  const existing = await db
    .selectFrom("generation_attempts",)
    .select("id",)
    .where("idempotency_key", "=", idempotencyKey,)
    .where("status", "in", [
      GenerationStatus.Pending,
      GenerationStatus.Processing,
      GenerationStatus.Streaming,
    ],)
    .executeTakeFirst();

  return existing !== undefined;
}

/**
 * Check if ANY generation attempt row exists with the given idempotency
 * key, including terminal ones. A completed key must not be reusable:
 * retrying after a lost response would re-run (and re-bill) the provider
 * call instead of surfacing the original outcome as a conflict.
 * @param db
 * @param idempotencyKey
 * @returns {Promise<boolean>}
 */
export async function hasGenerationWithIdempotencyKey(db: Kysely<DB>, idempotencyKey: string,): Promise<boolean> {
  const existing = await db
    .selectFrom("generation_attempts",)
    .select("id",)
    .where("idempotency_key", "=", idempotencyKey,)
    .executeTakeFirst();

  return existing !== undefined;
}
