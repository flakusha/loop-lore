// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// Owner-scoped backup restore: the integrity check, the per-type apply and the
// audit row all run inside ONE transaction, so a failure anywhere leaves
// nothing written. A backup whose payload cannot be restored as-is is refused
// before the first write; success is reported only after the commit.

import { type Static, type TSchema, Type, } from "@sinclair/typebox";
import { Value, } from "@sinclair/typebox/value";
import type { Kysely, } from "kysely";
import type { DB, } from "../db/schema";
import { getChildLogger, } from "../logger";
import { jsonStringifyOr, safeJsonParse, } from "../utils";
import { MessageRoleSchema, } from "../validation/schemas/primitives";
import { GameStateSchema, } from "../validation/schemas/world-state";
import {
  BackupNotFoundError,
  HashMismatchError,
  verifyBackupIntegrity,
  writeBackup,
} from "./external-storage";

/** HTTP status a refusal maps to; the route owns the error envelope. */
export type RestoreRefusalStatus = 400 | 404 | 409 | 422 | 500;

/** Rows one restore wrote, per table. */
export interface RestoreRowCounts {
  inserted: number;
  updated: number;
}

export type RestoreApplied = Record<string, RestoreRowCounts>;

export type OwnerRestoreResult =
  | { restored: true; reason: string; resourceId: string; applied: RestoreApplied }
  | { restored: false; reason: string; status: RestoreRefusalStatus };

/** Options for {@link restoreBackupForOwner}. */
export interface RestoreBackupOpts {
  ownerId: string;
  backupId: string;
  confirmed: boolean;
}

const Key = Type.String({ minLength: 1, },);

/** Chat-end backup: the chat id plus the scheduler's message projection. */
const ChatBackupPayload = Type.Object({
  chatId: Key,
  messages: Type.Array(
    Type.Object({
      id: Key,
      actor_id: Key,
      role: MessageRoleSchema,
      content: Type.String(),
      created_at: Type.Optional(Type.String(),),
    },),
  ),
},);

type ChatBackupPayload = Static<typeof ChatBackupPayload>;

/** World-save backup: the chat id plus the stored `game_states.state` JSON. */
const WorldBackupPayload = Type.Object({ chatId: Key, state: Type.String(), },);
type WorldBackupPayload = Static<typeof WorldBackupPayload>;

/** Marker every restore audit row carries; such rows are not restorable. */
const RestoreAuditPayload = Type.Object({ restoredFrom: Type.String(), },);

interface Applied {
  resourceId: string;
  counts: RestoreApplied;
}

/** A payload that cannot be restored as-is; the transaction wrote nothing. */
class RestoreRefusedError extends Error {
  readonly status: 409 | 422;
  constructor(message: string, status: 409 | 422,) {
    super(message,);
    this.name = "RestoreRefusedError";
    this.status = status;
  }
}

function matches<T extends TSchema,>(schema: T, value: unknown,): value is Static<T> {
  return Value.Check(schema, value,);
}

async function assertOwnedChat(tx: Kysely<DB>, ownerId: string, chatId: string,): Promise<void> {
  const chat = await tx
    .selectFrom("chats",)
    .select("created_by",)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  if (!chat || chat.created_by !== ownerId) {
    throw new RestoreRefusedError("target chat is missing or not owned by the backup owner", 409,);
  }
}

async function applyChatBackup(
  tx: Kysely<DB>,
  ownerId: string,
  payload: ChatBackupPayload,
): Promise<Applied> {
  const chatId = payload.chatId;
  const backedUp = new Map<string, ChatBackupPayload["messages"][number]>();
  for (const message of payload.messages) { backedUp.set(message.id, message,); }
  await assertOwnedChat(tx, ownerId, chatId,);

  const ids = [...backedUp.keys(),];
  let inserted = 0;
  let updated = 0;
  if (ids.length > 0) {
    const elsewhere = await tx
      .selectFrom("messages",)
      .select("id",)
      .where("id", "in", ids,)
      .where("chat_id", "!=", chatId,)
      .execute();

    if (elsewhere.length > 0) {
      throw new RestoreRefusedError("chat backup references messages outside the target chat", 422,);
    }

    const actorIds = new Set<string>();
    for (const message of backedUp.values()) { actorIds.add(message.actor_id,); }
    const actors = await tx
      .selectFrom("actors",)
      .select("id",)
      .where("id", "in", [...actorIds,],)
      .execute();

    if (actors.length !== actorIds.size) {
      throw new RestoreRefusedError("chat backup references an actor that no longer exists", 409,);
    }

    const present = new Set<string>();
    const existing = await tx
      .selectFrom("messages",)
      .select("id",)
      .where("chat_id", "=", chatId,)
      .where("id", "in", ids,)
      .execute();

    for (const row of existing) { present.add(row.id,); }

    for (const message of backedUp.values()) {
      const columns = {
        actor_id: message.actor_id,
        role: message.role,
        content: message.content,
        ...(message.created_at !== undefined ? { created_at: message.created_at, } : {}),
      };

      await tx
        .insertInto("messages",)
        .values({ id: message.id, chat_id: chatId, ...columns, },)
        .onConflict((oc,) => oc.column("id",).doUpdateSet(columns,))
        .execute();

      if (present.has(message.id,)) { updated += 1; }
      else { inserted += 1; }
    }
  }

  return { resourceId: chatId, counts: { messages: { inserted, updated, }, }, };
}

async function applyWorldBackup(
  tx: Kysely<DB>,
  ownerId: string,
  payload: WorldBackupPayload,
): Promise<Applied> {
  const parsed = safeJsonParse<unknown>(payload.state,);
  if (!parsed.ok || !Value.Check(GameStateSchema, parsed.value,)) {
    throw new RestoreRefusedError("world backup carries an invalid game state", 422,);
  }

  await assertOwnedChat(tx, ownerId, payload.chatId,);
  await tx.insertInto("game_states",).values({ chat_id: payload.chatId, state: payload.state, },).execute();
  return { resourceId: payload.chatId, counts: { game_states: { inserted: 1, updated: 0, }, }, };
}

async function applyBackup(
  tx: Kysely<DB>,
  ownerId: string,
  resourceType: string,
  data: unknown,
): Promise<Applied> {
  if (matches(RestoreAuditPayload, data,)) {
    throw new RestoreRefusedError("backup row is a restore audit record, not a restorable payload", 422,);
  }

  switch (resourceType) {
    case "chat":
      if (!matches(ChatBackupPayload, data,)) {
        throw new RestoreRefusedError("chat backup does not carry a chat id and restorable messages", 422,);
      }

      return applyChatBackup(tx, ownerId, data,);
    case "world":
      if (!matches(WorldBackupPayload, data,)) {
        throw new RestoreRefusedError("world backup does not carry a chat id and game state", 422,);
      }

      return applyWorldBackup(tx, ownerId, data,);
    case "asset":
      throw new RestoreRefusedError("asset backups carry a row reference, not restorable content", 422,);
    case "db":
      throw new RestoreRefusedError(
        "database snapshots are restored by an administrator via /api/admin/db/restore",
        422,
      );
    default:
      throw new RestoreRefusedError(`backups of type "${resourceType}" cannot be restored`, 422,);
  }
}

function logRestoreFailure(backupId: string, error: unknown,): void {
  try {
    getChildLogger("resource-backup",)?.error(
      "backup restore failed",
      error instanceof Error ? error : new Error(String(error,),),
      { backupId, },
    );
  } catch { /* logging must never mask the refusal */ }
}

function refusalFor(backupId: string, error: unknown,): OwnerRestoreResult {
  if (error instanceof BackupNotFoundError) { return { restored: false, reason: "backup not found", status: 404, }; }
  if (error instanceof HashMismatchError) {
    return { restored: false, reason: "integrity check failed: payload hash mismatch", status: 409, };
  }

  if (error instanceof RestoreRefusedError) {
    return { restored: false, reason: error.message, status: error.status, };
  }

  logRestoreFailure(backupId, error,);
  return { restored: false, reason: "restore failed; nothing was changed", status: 500, };
}

/**
 * Owner-scoped restore. An unknown or foreign backup and a missing
 * confirmation are refused after a single owner peek; everything else happens
 * inside one transaction — re-hash the payload against its stored content
 * hash, apply it to the owner's own rows (upsert the backed-up message rows by
 * id; append a world snapshot), then record the restore as a fresh backup row
 * carrying the applied counts. Never throws: a failure inside the transaction
 * rolls it back whole and comes back as `restored: false` with the HTTP status
 * the route should answer.
 */
export async function restoreBackupForOwner(
  db: Kysely<DB>,
  opts: RestoreBackupOpts,
): Promise<OwnerRestoreResult> {
  const { ownerId, backupId, confirmed, } = opts;
  const row = await db
    .selectFrom("backup_records",)
    .select("owner_id",)
    .where("id", "=", backupId,)
    .executeTakeFirst();

  if (!row) { return { restored: false, reason: "backup not found", status: 404, }; }
  if (row.owner_id !== ownerId) { return { restored: false, reason: "not owner", status: 404, }; }
  if (!confirmed) {
    return { restored: false, reason: "recovery requires explicit user confirmation", status: 400, };
  }

  try {
    return await db.transaction().execute(async (tx,): Promise<OwnerRestoreResult> => {
      const backup = await verifyBackupIntegrity(tx, backupId,);
      if (backup.ownerId !== ownerId) { return { restored: false, reason: "not owner", status: 404, }; }

      const parsed = safeJsonParse<unknown>(backup.payload,);
      if (!parsed.ok) { return { restored: false, reason: "backup payload is not valid JSON", status: 422, }; }

      const applied = await applyBackup(tx, ownerId, backup.resourceType, parsed.value,);
      await writeBackup(tx, {
        ownerId,
        resourceType: backup.resourceType,
        payload: jsonStringifyOr({
          restoredFrom: backup.id,
          resourceId: applied.resourceId,
          applied: applied.counts,
        },),
      },);

      return {
        restored: true,
        reason: `restored ${applied.resourceId} v${backup.version}`,
        resourceId: applied.resourceId,
        applied: applied.counts,
      };
    },);
  } catch (error) {
    return refusalFor(backupId, error,);
  }
}
