// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import type { Kysely, } from "kysely";
import { hashPassword, } from "../auth/password";
import type { Config, } from "../config/schema";
import { generateEncryptionSecret, } from "../crypto/user-secret";
import { getLogger, type Logger, } from "../logger";
import { ASSISTANT_SYSTEM_PROMPT, resolveSystemPrompt, } from "../prompts";
import { uid, } from "../utils";
import { ActorType, AgentType, UserRole, UserStatus, } from "./enums";
import type { DB, } from "./schema";

const ASSISTANT_ID = "assistant-default";

/**
 * Idempotently create the default Assistant actor and demo solo user if they do not exist.
 *
 * The Assistant is a system-owned actor that helps users with RPG-related
 * tasks: character/location/world description generation and refinement,
 * prompt refinement, text review, and general creative assistance.
 *
 * Safe to call on every startup — checks for existence first.
 * @param database - Kysely instance
 * @param config - resolved config; required so required-auth mode is never mistaken for solo mode
 * @returns {Promise<void>}
 */
export async function seedDefaultActors(database: Kysely<DB>, config: Config,): Promise<void> {
  const log = getLogger().child({ module: "seed", },);

  // Seed default Assistant actor
  const existingActor = await database
    .selectFrom("actors",)
    .select("id",)
    .where("id", "=", ASSISTANT_ID,)
    .executeTakeFirst();

  if (existingActor) {
    log.debug("Default Assistant actor already exists — skipping seed",);
  } else {
    await database
      .insertInto("actors",)
      .values({
        id: ASSISTANT_ID,
        actor_type: ActorType.Character,
        agent_type: AgentType.Ai,
        display_name: "Assistant",
        description:
          "Helps with character, location, and world generation; prompt refinement; text review; and general creative assistance.",
        system_prompt: resolveSystemPrompt(config.templates?.llm, "assistant",) || ASSISTANT_SYSTEM_PROMPT,
        user_id: null,
        owner_id: null,
        visibility: "public",
        settings: "{}",
        import_spec: "raw",
        data_source_format: "json",
        data_raw: null,
        row_version: 0,
      },)
      .execute();

    log.info("Default Assistant actor created",);
  }

  // Mode split: solo/demo mode seeds a demo solo user (admin-equivalent);
  // multi-user mode bootstraps a real admin from config/env when none exists.
  const soloMode = !config.auth.required;

  if (soloMode) {
    // Seed demo solo user (creates if no admin or solo user exists) — for demo mode admin access
    const hasAdmin = await database
      .selectFrom("users",)
      .select("id",)
      .where("status", "=", UserStatus.Active,)
      .where((eb,) => eb.or([eb("role", "=", UserRole.Admin,), eb("role", "=", UserRole.Solo,),],))
      .executeTakeFirst();

    if (!hasAdmin) {
      const soloId = uid();
      await database
        .insertInto("users",)
        .values({
          id: soloId,
          username: config.auth.demoUsername ?? "demo",
          display_name: "Demo User",
          role: UserRole.Solo,
          status: UserStatus.Active,
          settings: "{}",
          // Per-user blind-index key for the token search tier (TASK-019).
          encryption_secret: generateEncryptionSecret(),
        },)
        .execute();

      log.info("Demo solo user created (admin-equivalent in solo mode)",);
    }
  } else {
    await seedBootstrapAdmin(database, config, log,);
  }
}

/**
 * Create the first admin in multi-user mode from config/env credentials.
 *
 * Idempotent: skipped if any `UserRole.Admin` row already exists. When
 * `auth.required` is true but no admin username/password is configured, logs a
 * warning — without them the instance has no way to create its first admin
 * (registration never grants admin).
 * @param database - Kysely instance
 * @param config - Resolved config (auth.adminUsername / auth.adminPassword or env overrides)
 * @param log - Logger child
 */
async function seedBootstrapAdmin(database: Kysely<DB>, config: Config, log: Logger,): Promise<void> {
  // Only an active admin blocks bootstrap: a disabled admin cannot log
  // in, so counting one would strand the instance with no usable admin.
  const existingAdmin = await database
    .selectFrom("users",)
    .select("id",)
    .where("role", "=", UserRole.Admin,)
    .where("status", "=", UserStatus.Active,)
    .executeTakeFirst();

  if (existingAdmin) {
    log.debug("Admin user already exists — skipping bootstrap",);
    return;
  }

  const username = config.auth.adminUsername?.trim();
  const password = config.auth.adminPassword;
  if (!username || !password) {
    log.warn(
      "auth.required=true but no bootstrap admin configured (auth.adminUsername / auth.adminPassword " +
        "or AUTH_ADMIN_USERNAME / AUTH_ADMIN_PASSWORD). Instance has no admin — set credentials or enable registration.",
    );

    return;
  }

  const adminId = uid();
  try {
    // Both rows or neither: a user without its actor is unrecoverable because
    // the next seed sees the admin and skips.
    await database.transaction().execute(async (trx,) => {
      await trx
        .insertInto("users",)
        .values({
          id: adminId,
          username,
          display_name: username,
          secret_hash: await hashPassword(password,),
          role: UserRole.Admin,
          status: UserStatus.Active,
          settings: "{}",
          // Per-user blind-index key for the token search tier (TASK-019).
          encryption_secret: generateEncryptionSecret(),
        },)
        .execute();

      // Actor row so the admin can own chats/entities (chat_participants.actor_id → actors.id)
      await trx
        .insertInto("actors",)
        .values({
          id: adminId,
          actor_type: "user",
          display_name: username,
          user_id: adminId,
          owner_id: adminId,
          agent_type: "none",
          settings: "{}",
          import_spec: "raw",
          data_source_format: "json",
          data_raw: null,
          row_version: 0,
        },)
        .execute();
    },);

    log.info(`Bootstrap admin "${username}" created`,);
  } catch (error) {
    if (isDuplicateKeyError(error,)) {
      log.debug("Bootstrap admin creation skipped (race/duplicate)", { error: String(error,), },);
    } else {
      log.error("Bootstrap admin creation failed", error instanceof Error ? error : new Error(String(error,),),);
    }
  }
}

/**
 * Identify the only failure that means "someone else seeded it first".
 * @param error - caught insert error
 * @returns true for unique/constraint violations
 */
function isDuplicateKeyError(error: unknown,): boolean {
  return error instanceof Error &&
    /SQLITE_CONSTRAINT|unique constraint|duplicate key/i.test(error.message,);
}
