// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Game state persistence service.
 *
 * Extracts fenced game-state blocks from assistant narration, validates
 * them, and stores snapshots per chat and location. Read APIs return the
 * latest snapshot with its diff against the previous one.
 * @module game-state/service
 */

import { Value, } from "@sinclair/typebox/value";
import { type Kysely, sql, } from "kysely";
import { isSpoilerScopeActive, type SpoilerScope, } from "../chat/spoiler-free";
import type { DB, } from "../db/schema";
import { getLogger, } from "../logger";
import { recordGameStateBlock, } from "../observability/canvas-counters";
import { extractGameStateBlock, } from "../regex/game-state";
import { scheduleWorldSaveBackup, } from "../resource/backup-scheduler";
import { jsonStringifyOr, safeJsonParse, } from "../utils";
import { GameStateEntitySchema, GameStateItemSchema, } from "../validation/schemas/world-state";
import { analyzeGameState, type GameState, type GameStateAnalysis, } from "./analyze";

/**
 * Game state persistence service.
 *
 * Extracts fenced game-state blocks from assistant narration, validates
 * them, and stores snapshots per chat and location. Read APIs return the
 * latest snapshot with its diff against the previous one.
 * @module game-state/service
 */

/** Shared options-object shape: a typed Kysely database handle. */
interface DbOptions {
  database: Kysely<DB>;
}

/** Arguments for {@link extractAndStore}. */
export interface ExtractAndStoreArgs extends DbOptions {
  chatId: string;
  messageId: string | null;
  content: string;
  /**
   * Location the snapshot was taken in. Stored as `location_id` so later
   * lookups can scope by location; null/undefined stores a legacy
   * chat-wide row visible to unscoped lookups only.
   */
  locationId?: string | null;
  /** Replay/swipe branch this snapshot belongs to; NULL = chat-wide main branch. */
  branchId?: string | null;
}

/** Arguments for {@link getLatestGameState} / {@link getGameStateHistory}. */
export interface ChatQueryArgs extends DbOptions {
  chatId: string;
  /**
   * Scope the latest-row lookup to one location. When set, only rows whose
   * `location_id` matches are considered (legacy NULL-location rows are
   * treated as unknown location and excluded). When null/undefined the
   * lookup stays chat-wide.
   */
  locationId?: string | null;
  /** Restrict the lookup to one replay/swipe branch; omitted = all branches. */
  branchId?: string | null;
  /** Active-branch spoiler scope (XG-36); omitted/off preserves legacy behavior. */
  spoilerScope?: SpoilerScope;
}

/** Latest snapshot with its diff against the previous persisted state. */
export interface LatestGameState {
  messageId: string | null;
  createdAt: string;
  state: GameState;
  analysis: GameStateAnalysis | null;
}

/** One row of {@link getGameStateHistory} output. */
export interface GameStateHistoryRow {
  id: string;
  messageId: string | null;
  createdAt: string;
}

/**
 * Extract the first fenced game-state block from `content`, validate it,
 * and persist it for the chat.
 *
 * Malformed JSON or a structurally invalid payload is logged (warn) and
 * reported as null — this function NEVER throws for bad content.
 * Validation: `grid.width`/`grid.height` positive integers, `entities`
 * matching `GameStateEntitySchema`, and optional `items` matching
 * `GameStateItemSchema`.
 * @param args - db handle plus chat/message ids, the narration content, and
 *   the optional location the snapshot was taken in
 * @returns the inserted row id, or null when no block is present or the
 *   payload is invalid
 */
export async function extractAndStore(
  args: ExtractAndStoreArgs,
): Promise<string | null> {
  const { database, chatId, messageId, content, locationId, branchId, } = args;
  const payload = extractGameStateBlock(content,);
  if (payload === null) { return null; }

  const state = safeParse(payload, chatId,);
  if (!state) {
    recordGameStateBlock("dropped",);
    return null;
  }

  const id = crypto.randomUUID();
  const stored = jsonStringifyOr(state, "{}",);
  await database
    .insertInto("game_states",)
    .values({
      id,
      chat_id: chatId,
      ...(messageId !== null ? { message_id: messageId, } : {}),
      ...(locationId != null ? { location_id: locationId, } : {}),
      ...(branchId != null ? { branch_id: branchId, } : {}),
      state: stored,
    },)
    .execute();

  recordGameStateBlock("stored",);

  // Backup scheduling: world-save snapshot after the row commits, keyed on
  // the chat owner. Persists `stored` (the canonical validated snapshot),
  // not `payload` (the raw fenced block). Quota forwards from the owner's
  // active endpoint (fail-open). Failure-safe: never throws into save.
  {
    const chat = await database.selectFrom("chats",).select("created_by",).where("id", "=", chatId,).executeTakeFirst();
    if (chat) {
      let quota: { storageQuotaBytes?: number } = {};
      try {
        const { listStorageResources, } = await import("../resource/external-storage");
        const stores = await listStorageResources(database, chat.created_by,);
        const active = stores.find((s,) => s.status === "active");
        if (active && active.storageQuotaBytes > 0) { quota = { storageQuotaBytes: active.storageQuotaBytes, }; }
      } catch { /* fail-open: schedule without a quota ceiling */ }

      await scheduleWorldSaveBackup(database, { ownerId: chat.created_by, chatId, payload: stored, ...quota, },);
    }
  }

  return id;
}

/**
 * Fetch the latest persisted game state for the chat plus its diff
 * against the previous persisted state.
 *
 * Ordering: `created_at` descending, ties broken by rowid descending.
 * When `locationId` is set, only rows whose `location_id` matches are
 * considered; rows from a different location (including legacy NULL-location
 * rows) are ignored so a location change never serves a stale grid.
 * @param args - db handle, chat id, and optional location scope to query
 * @returns the latest snapshot with `analysis` (null when there is no
 *   previous row — first-state semantics), or null when no rows exist
 */
export async function getLatestGameState(
  args: ChatQueryArgs,
): Promise<LatestGameState | null> {
  let query = args.database
    .selectFrom("game_states",)
    .select(["id", "message_id", "state", "created_at",],)
    .where("chat_id", "=", args.chatId,);

  // Branch isolation: a replay/swipe branch sees only its own snapshots.
  // Legacy NULL-branch rows stay chat-wide (the unscoped lookup) and are
  // deliberately excluded here so a fresh branch never inherits the main
  // timeline's RPG tracker state.
  if (args.branchId != null) {
    query = query.where("branch_id", "=", args.branchId,);
  }

  if (isSpoilerScopeActive(args.spoilerScope,)) {
    const scope = args.spoilerScope;
    query = query.where("branch_id", "=", scope.branchId,);
    const allowedMessageIds = [...scope.allowedMessageIds,];
    query = query.where((eb,) =>
      eb.or([
        eb("message_id", "is", null,),
        ...(allowedMessageIds.length > 0 ? [eb("message_id", "in", allowedMessageIds,),] : []),
      ],)
    );
  }

  const locationId = args.locationId;
  if (locationId != null) {
    // Scoped to the chat's current location: ignore rows from any other
    // location, including legacy NULL-location rows (their location is
    // unknown, so serving them after a move would leak stale state).
    // Historical rows remain in the table and are still returned by
    // getGameStateHistory().
    query = query
      .where("location_id", "=", locationId,)
      .orderBy("created_at", "desc",)
      .orderBy(sql`rowid`, "desc",);
  } else {
    query = query.orderBy("created_at", "desc",).orderBy(sql`rowid`, "desc",);
  }

  const rows = await query
    .limit(2,)
    .execute();

  if (rows.length === 0) { return null; }

  const latest = rows[0];
  if (!latest) { return null; }
  const previous = rows[1] ?? null;
  const state = safeParse(latest.state, args.chatId,);
  if (!state) { return null; }

  let priorState: GameState | null = null;
  if (previous) {
    // A corrupt historical row only degrades the diff - it must never hide
    // the latest valid state.
    priorState = safeParse(previous.state, args.chatId,);
  }

  return {
    messageId: latest.message_id,
    createdAt: latest.created_at,
    state,
    analysis: analyzeGameState(state, priorState,),
  };
}

/**
 * List persisted game-state rows for the chat, newest first.
 * @param args - chat query options; `limit` defaults to 20
 * @returns `{ id, messageId, createdAt }` rows in descending order
 */
export async function getGameStateHistory(
  args: ChatQueryArgs & { limit?: number },
): Promise<GameStateHistoryRow[]> {
  let query = args.database
    .selectFrom("game_states",)
    .select(["id", "message_id", "created_at",],)
    .where("chat_id", "=", args.chatId,)
    .$if(args.branchId != null, (qb,) => qb.where("branch_id", "=", args.branchId as string,),);

  if (isSpoilerScopeActive(args.spoilerScope,)) {
    const scope = args.spoilerScope;
    query = query.where("branch_id", "=", scope.branchId,);
    const allowedMessageIds = [...scope.allowedMessageIds,];
    query = query.where((eb,) =>
      eb.or([
        eb("message_id", "is", null,),
        ...(allowedMessageIds.length > 0 ? [eb("message_id", "in", allowedMessageIds,),] : []),
      ],)
    );
  }

  const rows = await query
    .orderBy("created_at", "desc",)
    .orderBy(sql`rowid`, "desc",)
    .limit(args.limit ?? 20,)
    .execute();

  return rows.map((row,) => ({
    id: row.id,
    messageId: row.message_id,
    createdAt: row.created_at,
  }));
}

/**
 * JSON.parse with structural validation: grid dimensions are positive
 * integers, every entity matches `GameStateEntitySchema`, optional
 * items match `GameStateItemSchema`, and an optional caption is a string.
 * Failures log a warn and return null.
 * @param payload - raw fenced-block payload to parse
 * @param chatId - chat the payload came from (for log context)
 * @returns the parsed state, or null when malformed/invalid
 */
function safeParse(payload: string, chatId: string,): GameState | null {
  const result = safeJsonParse<GameState | null>(payload,);
  if (!result.ok) {
    getLogger().warn("game-state: malformed JSON in game-state block", {
      chatId,
      error: result.error.message,
    },);

    return null;
  }

  const parsed = result.value;
  // JSON.parse("null") succeeds but is not a state: guard before any deref.
  if (parsed === null || typeof parsed !== "object") {
    getLogger().warn("game-state: payload is not an object", { chatId, },);
    return null;
  }

  const { width, height, } = parsed.grid ?? {};
  const dimensionsValid = Number.isInteger(width,) && width > 0 &&
    Number.isInteger(height,) && height > 0;

  const entitiesValid = Array.isArray(parsed.entities,) &&
    parsed.entities.every((entity,) => Value.Check(GameStateEntitySchema, entity,));

  const itemsValid = parsed.items === undefined ||
    (Array.isArray(parsed.items,) &&
      parsed.items.every((item,) => Value.Check(GameStateItemSchema, item,)));

  const captionValid = parsed.caption === undefined || typeof parsed.caption === "string";

  if (!dimensionsValid || !entitiesValid || !itemsValid || !captionValid) {
    getLogger().warn("game-state: payload failed sanity check", { chatId, },);
    return null;
  }

  return parsed;
}
