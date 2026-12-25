// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat transitions: migrate an online chat to a new template-bound chat.
 */
import type { Kysely, } from "kysely";
import { sql, } from "kysely";
import type { DB, } from "../../db/schema";
import { getLogger, } from "../../logger";
import { jsonStringifyOr, safeJsonParse, } from "../../utils";
import { recordCarriage, } from "./carriage";
import { carryHistory, } from "./carry-history";
import { carryLocation, } from "./carry-location";
import { carryMemory, } from "./carry-memory";
import { carryParticipants, } from "./carry-participants";
import { carryPins, } from "./carry-pins";
import { carryState, } from "./carry-state";
import { carryWorldState, } from "./carry-world-state";
import { recordLocationChange, } from "./location-events";
import { isChatOwner, } from "./owners-core";
import { getChatSetupTemplate, } from "./template-queries";
import type { MigrateChatParams, MigrateChatResult, } from "./types";

/**
 * Migrate a chat to a new chat bound to a different template, carrying over
 * continuity. This is the sanctioned path for changing key mechanics once a
 * chat is online (the source's mechanics are immutable in place).
 *
 * Creates a new chat with `parent_chat_id = sourceChatId`, seeded from the new
 * template's key mechanics, optionally copying participants, memory, and
 * history. The source chat is left intact as a read-only branch.
 *
 * Idempotency: a source chat may only be migrated once — a second call returns
 * `bad_request` with a pointer to the existing migrated chat.
 * @param database
 * @param chatId
 * @param params
 * @returns void
 */
export async function migrateChat(
  database: Kysely<DB>,
  chatId: string,
  params: MigrateChatParams,
): Promise<MigrateChatResult> {
  const source = await database
    .selectFrom("chats",)
    .selectAll()
    .where("id", "=", chatId,)
    .executeTakeFirst();

  if (!source) {
    return { code: "not_found", message: "Chat not found", };
  }

  // Ownership guard — any member of the chat's owners set may migrate it.
  if (!(await isChatOwner(database, chatId, params.createdBy,))) {
    return { code: "forbidden", message: "You do not own this chat", };
  }

  // Idempotency: reject if this source already migrated. Scoped to migrated
  // children (`template_id IS NOT NULL`) so side-channels (which also carry
  // `parent_chat_id` but no template) never block a legitimate migrate.
  const existing = await database
    .selectFrom("chats",)
    .select("id",)
    .where("parent_chat_id", "=", chatId,)
    .where("template_id", "is not", null,)
    .executeTakeFirst();

  if (existing) {
    return { code: "bad_request", message: "This chat has already been migrated", };
  }

  const template = await getChatSetupTemplate(database, params.templateId,);
  if (!template) {
    return { code: "bad_request", message: "Template not found", };
  }

  const newChatId = crypto.randomUUID();
  // The template's VN-ness already lives in its own `gm_config.renderingOverride`
  // (see template-defaults.ts) — spread carries it into the new chat, so no
  // legacy `visual_novel` column read is needed (dropped in migration 076).
  const baseGmConfig = template.gm_config
    ? safeJsonParse<Record<string, unknown>>(template.gm_config,)
    : { ok: false as const, value: null, };

  const mergedGmConfig: Record<string, unknown> = {
    ...(baseGmConfig.ok && baseGmConfig.value ? baseGmConfig.value : {}),
  };

  const finalGmConfig = Object.keys(mergedGmConfig,).length > 0
    ? jsonStringifyOr(mergedGmConfig,)
    : null;

  await database
    .insertInto("chats",)
    .values({
      id: newChatId,
      name: params.name ?? `${source.name} (migrated)`,
      type: source.type,
      mode: (template.mode as never) ?? source.mode,
      created_by: params.createdBy,
      world_id: template.world_id ?? source.world_id,
      // Inherited: a migrated chat keeps its source tier (never silently plaintext).
      encryption_level: source.encryption_level,
      current_location_id: source.current_location_id,
      turn_strategy: (template.turn_strategy as never) ?? source.turn_strategy,
      gm_config: finalGmConfig,
      parent_chat_id: chatId,
      template_id: template.id,
    },)
    .execute();

  // Seed the owners set (epic-chat-multi-ownership cutover): carry the
  // source owners set forward so co-ownership survives migration — a
  // co-owner's migrate must not silently demote the other owners. Empty
  // source set (pre-cutover chat) falls back to the migrating user;
  // created_by stays the frozen creator record in all cases. Over-cap
  // source sets trim oldest-grant-first, keeping the migrating user.
  const { MAX_CHAT_OWNERS, } = await import("./owners-types");
  const sourceOwnerRows = await database
    .selectFrom("chat_owners",)
    .select(["user_id", "granted_by", "reason",],)
    .where("chat_id", "=", chatId,)
    .orderBy(sql`rowid`,)
    .execute();

  const sourceOwnerIds = sourceOwnerRows.map((o,) => o.user_id);
  const carried = sourceOwnerIds.length > 0 ? sourceOwnerIds : [params.createdBy,];
  const kept = carried.length > MAX_CHAT_OWNERS
    ? [params.createdBy, ...carried.filter((u,) => u !== params.createdBy),].slice(0, MAX_CHAT_OWNERS,)
    : carried;

  const grantById = new Map<string, { granted_by: string | null; reason: string | null }>();
  for (const row of sourceOwnerRows) {
    grantById.set(row.user_id, {
      granted_by: row.granted_by,
      reason: row.reason,
    },);
  }

  const seedRows = kept.map((userId,) => {
    const prior = grantById.get(userId,);
    return {
      chat_id: newChatId,
      user_id: userId,
      granted_by: prior?.granted_by ?? params.createdBy,
      reason: prior?.reason ?? null,
    };
  },);

  await database.insertInto("chat_owners",).values(seedRows,).execute();

  // Record migration event for the new chat's starting location.
  await recordLocationChange(database, {
    chatId: newChatId,
    fromLocationId: null,
    toLocationId: source.current_location_id,
    source: "migration",
  },);

  // Carry participants
  if (params.carry?.participants !== false) {
    await carryParticipants(database, chatId, newChatId,);
  }

  // Carry memory (actor_memories whose source_chat_id points at this chat)
  if (params.carry?.memory === true) {
    await carryMemory(database, chatId, newChatId,);
  }

  // Carry full history (message tree, preserving swipes)
  if (params.carry?.history === "full") {
    await carryHistory(database, chatId, newChatId,);
  }

  // Carry location context (chat_sections + message section links). Runs
  // after carryHistory so the section remap reaches carried messages.
  if (params.carry?.location === true) {
    await carryLocation(database, chatId, newChatId,);
  }

  // Carry party/game state: story_turns, quest_progress, group_initiatives.
  // These are chat-scoped so they re-point cleanly to the migrated chat.
  if (params.carry?.state === true) {
    await carryState(database, chatId, newChatId,);
  }

  // Carry chat pins + VN choice history.
  if (params.carry?.pins === true) {
    await carryPins(database, chatId, newChatId,);
  }

  // Carry world/npc/location state snapshots for the party's world.
  // These are world-scoped (not chat-scoped); when migrating to a template in
  // the same world they are already shared, so this only copies them when the
  // new chat's world differs from the source's.
  if (params.carry?.worldState === true && template.world_id && template.world_id !== source.world_id) {
    await carryWorldState(database, source.world_id ?? "", template.world_id,);
  }

  // Carriage record: dev/admin-visible evidence of this session carry
  // (never surfaced to participants). Best-effort — a carriage insert
  // failure must not fail the migration itself.
  try {
    await recordCarriage(database, {
      chatId: newChatId,
      sourceChatId: chatId,
      scope: "session",
      payload: { carry: params.carry ?? {}, },
    },);
  } catch (error: unknown) {
    getLogger()
      .child({ module: "chat.transitions", },)
      .warn("carriage record failed", { chatId, newChatId, error: String(error,), },);
  }

  return { ok: true, newChatId, sourceChatId: chatId, };
}

// ── Narration injection ────────────────────────────────────────────────

/**
 * Inject a VN narration system message into a chat. Non-fatal.
 * Used by split/reunion to embed VN branching narration.
 * @param database
 * @param chatId
 * @param text
 * @returns void
 */
export async function injectNarration(
  database: Kysely<DB>,
  chatId: string,
  text: string,
): Promise<void> {
  try {
    // `messages.actor_id` is an FK to `actors.id` — "system" is not a real
    // actor row, so inserting it raised a FK violation that the old catch-all
    // silently swallowed (split/reunion narration was lost). Resolve the real
    // narrator actor instead; if none exists, skip (still non-fatal).
    const narrator = await database
      .selectFrom("actors",)
      .select("id",)
      .where("actor_type", "=", "narrator",)
      .where("agent_type", "=", "narrator",)
      .executeTakeFirst();

    if (!narrator) {
      getLogger().warn("injectNarration: no narrator actor found — skipping", { chatId, },);
      return;
    }

    await database
      .insertInto("messages",)
      .values({
        id: crypto.randomUUID(),
        chat_id: chatId,
        actor_id: narrator.id,
        role: "system" as never,
        content: text,
        content_plaintext: text,
        content_type: "narration" as never,
        content_format: "markdown" as never,
        content_encoding: "identity" as never,
        status: "confirmed" as never,
        visibility: "visible" as never,
      },)
      .execute();
  } catch (err) {
    // Keep non-fatal (split/reunion must not break the party flow), but stop
    // swallowing the error silently — surface it for operators.
    getLogger().error(
      "injectNarration failed",
      err instanceof Error ? err : new Error(String(err,),),
      { chatId, },
    );
  }
}
