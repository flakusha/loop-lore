// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Memory section helpers — trust modifier, provision context, memory fetching. */
import { type Kysely, sql, } from "kysely";
import { isSpoilerScopeActive, type SpoilerScope, } from "../../../chat/spoiler-free";
import type { DB, } from "../../../db/schema";
import { parseEmotionImpact, } from "../../../memory/emotion-impact";
import type { ProvisionContext, } from "../../../memory/provision";
import type { MemoryEntry, } from "../../../memory/types";
import { NSFW_RATING_HIERARCHY, NSFWContentRating, } from "../../../schemas";
import { safeJsonParse, } from "../../../utils";
import { computeTrustModifier, } from "./memories-trust";

/**
 * Build a ProvisionContext from the prompt assembly context.
 * @param db
 * @param actorId
 * @param chatId
 * @param worldId
 * @param ownerId
 * @param opts - optional spoiler-free branch scope (XG-36)
 * @returns void
 */
export async function buildProvisionContext(
  db: Kysely<DB>,
  actorId: string,
  chatId: string,
  worldId: string | null,
  ownerId: string = actorId,
  opts?: { spoilerFree?: boolean; spoilerScope?: SpoilerScope },
): Promise<ProvisionContext> {
  const participants = await db
    .selectFrom("chat_participants",)
    .select("actor_id",)
    .where("chat_id", "=", chatId,)
    .execute();

  const participantIds = Array.from(participants, (p,) => p.actor_id,);
  const trustModifier = await computeTrustModifier(db, actorId, participantIds, worldId,);
  const scopeCtx = await resolveChatScopeContext(db, chatId,);
  const activeSpoilerScope = isSpoilerScopeActive(opts?.spoilerScope,) ? opts?.spoilerScope : null;

  // Snapshot key for memory restore: one world version per stored game-state
  // block, and the branch that wrote the latest one.
  // ponytail: chat-wide counter; add per-branch counters if branches diverge.
  const snapshot = await db
    .selectFrom("game_states",)
    .select("branch_id",)
    .where("chat_id", "=", chatId,)
    .orderBy("created_at", "desc",)
    .orderBy(sql`rowid`, "desc",)
    .limit(1,)
    .executeTakeFirst();

  const allowedSpoilerMessageIds = activeSpoilerScope ? [...activeSpoilerScope.allowedMessageIds,] : [];
  const version = activeSpoilerScope
    ? await db
      .selectFrom("game_states",)
      .select(db.fn.count<number>("id",).as("n",),)
      .where("chat_id", "=", chatId,)
      .where("branch_id", "=", activeSpoilerScope.branchId,)
      .where((eb,) =>
        eb.or([
          eb("message_id", "is", null,),
          ...(allowedSpoilerMessageIds.length > 0
            ? [eb("message_id", "in", allowedSpoilerMessageIds,),]
            : []),
        ],)
      )
      .executeTakeFirst()
    : await db
      .selectFrom("game_states",)
      .select(db.fn.count<number>("id",).as("n",),)
      .where("chat_id", "=", chatId,)
      .executeTakeFirst();

  // Consuming-chat rating ceiling for memory isolation: chat override wins
  // over world override; "disabled" means SFW. User preference is not
  // consulted here (no user id at this layer) - the override is the decisive
  // SFW signal, and the viewing actor rating is the weakest link below it.
  const chatRow = await db.selectFrom("chats",)
    .select(["nsfw_override", "world_id",],)
    .where("id", "=", chatId,)
    .executeTakeFirst();

  const worldOverride = chatRow?.world_id
    ? (await db.selectFrom("worlds",).select("nsfw_override",).where("id", "=", chatRow.world_id,).executeTakeFirst())
      ?.nsfw_override
    : null;

  const nsfwOverride = chatRow?.nsfw_override ?? worldOverride ?? null;
  const targetNsfwEnabled = nsfwOverride !== "disabled";
  const viewer = await db.selectFrom("actors",)
    .select("content_rating",)
    .where("id", "=", actorId,)
    .executeTakeFirst();

  const targetNsfwRating: NSFWContentRating = targetNsfwEnabled
    ? viewer?.content_rating as NSFWContentRating | undefined ?? NSFWContentRating.SFW
    : NSFWContentRating.SFW;

  return {
    viewerId: actorId,
    ownerId,
    chatId,
    worldId,
    participantIds,
    targetNsfwEnabled,
    targetNsfwRating,
    timelineId: scopeCtx.timelineId,
    partyChatIds: scopeCtx.partyChatIds,
    trustModifier,
    worldVersion: version?.n ?? 0,
    // Spoiler-free reads scope memories to the active branch chain, never a
    // latest snapshot written by another branch (no active branch keeps legacy).
    branchId: activeSpoilerScope ? activeSpoilerScope.branchId : snapshot?.branch_id ?? undefined,
    spoilerScope: opts?.spoilerScope,
  };
}

/** Conventional slug for the prime timeline (timeline_id fallback). */
const DEFAULT_TIMELINE = "prime";

/** Timeline + party-lineage context of a chat (epic-memory-propagation). */
export interface ChatScopeContext {
  /** The chat's `timeline_id`, 'prime' fallback. */
  timelineId: string;
  /** The chat + its ancestor chain via `chats.parent_chat_id` — the party
   * lineage party-scoped memories must originate in. */
  partyChatIds: string[];
}

/**
 * Resolve a chat's timeline and party lineage: the chat itself plus every
 * ancestor reachable through `parent_chat_id` (party-split branches inherit
 * the party's memories; branch-formed memories do not flow back up until a
 * merge happens). Cycle-safe via a visited set.
 * @param db
 * @param chatId
 * @returns the chat's scope context
 */
export async function resolveChatScopeContext(
  db: Kysely<DB>,
  chatId: string,
): Promise<ChatScopeContext> {
  const partyChatIds: string[] = [];
  const visited = new Set<string>();
  let timelineId: string | undefined;
  let current: string | null = chatId;
  while (current !== null && !visited.has(current,)) {
    visited.add(current,);
    partyChatIds.push(current,);
    const row = await db
      .selectFrom("chats",)
      .select(["timeline_id", "parent_chat_id",],)
      .where("id", "=", current,)
      .executeTakeFirst();

    if (!row) { break; }
    timelineId ??= row.timeline_id;
    current = row.parent_chat_id;
  }

  return { timelineId: timelineId ?? DEFAULT_TIMELINE, partyChatIds, };
}

/**
 * Fetch memories for the actor from the database.
 * @param db
 * @param opts options object
 * @returns the actor's committed memories, optionally limited to one chat / timeline
 */
export interface FetchMemoriesOpts {
  actorId: string;
  /** Max rows (default 50). */
  limit?: number;
  /** When set, only memories carried into this chat. */
  onlyChatId?: string;
  /** Timeline slug of the consuming chat. Keeps timeline-agnostic rows
   * (`timeline_id` NULL) and rows bound to this timeline; drops rows from
   * other timelines (epic-memory-propagation injection isolation). */
  timelineId?: string;
  /** Viewer's world-state head version; hides future-version rows. */
  worldVersion?: number;
  /** Viewer's replay/swipe branch; keeps branch-agnostic rows plus this branch. */
  branchId?: string;
}
/** Parse the namespaced NSFW stamp out of a memory row context JSON. */
function parseNsfwStamp(context: string | null,): Pick<MemoryEntry, "sourceNsfwEnabled" | "sourceNsfwRating"> {
  const parsed = safeJsonParse<{ nsfw?: { enabled?: boolean; rating?: string } }>(context ?? "",);
  const nsfw = parsed.ok ? parsed.value.nsfw : undefined;
  const rating = typeof nsfw?.rating === "string" && (NSFW_RATING_HIERARCHY as readonly string[]).includes(nsfw.rating,)
    ? nsfw.rating as MemoryEntry["sourceNsfwRating"]
    : undefined;

  return {
    sourceNsfwEnabled: typeof nsfw?.enabled === "boolean" ? nsfw.enabled : undefined,
    sourceNsfwRating: rating,
  };
}

export async function fetchActorMemories(
  db: Kysely<DB>,
  { actorId, limit = 50, onlyChatId, timelineId, worldVersion, branchId, }: FetchMemoriesOpts,
): Promise<MemoryEntry[]> {
  const rows = await db
    .selectFrom("actor_memories",)
    .selectAll()
    .where("actor_id", "=", actorId,)
    .where("review_status", "=", "committed",)
    .$if(!!onlyChatId, (qb,) => qb.where("source_chat_id", "=", onlyChatId as string,),)
    // Timeline isolation (epic-memory-propagation), mirroring the lore-load
    // convention: `timeline_id IS NULL OR = :timelineId`.
    .$if(!!timelineId, (qb,) =>
      qb.where((eb,) =>
        eb.or([
          eb("timeline_id", "is", null,),
          eb("timeline_id", "=", timelineId as string,),
        ],)
      ),)
    .$if(worldVersion !== undefined, (qb,) => qb.where("world_version", "<=", worldVersion as number,),)
    // Branch restore: NULL rows are inherited by every branch; bound rows
    // stay on their own branch.
    .$if(branchId !== undefined, (qb,) =>
      qb.where((eb,) =>
        eb.or([
          eb("branch_id", "is", null,),
          eb("branch_id", "=", branchId as string,),
        ],)
      ),)
    // Deterministic candidate ordering. `limit` is a WINDOW over the actor's
    // rows, not the final ranking, so it must not silently prefer the oldest
    // rows (SQLite's default rowid order). Pinned rows come first because the
    // downstream budget/injection stages treat pins as always-keep; then
    // newest-first by creation, with id as a stable tie-break.
    //
    // Importance is deliberately NOT the primary key: callers re-rank after
    // provision (semantic similarity, then emotion-weighted importance in
    // `selectWithinBudget`), so sorting by importance here would only narrow
    // the candidate pool to old high-importance rows and keep dropping new
    // ones. `created_at` (not `updated_at`) is the stable recency proxy -
    // access touches `last_accessed_at` only.
    .orderBy(sql`case when pinned = 'pinned' then 0 else 1 end`, "asc",)
    .orderBy("created_at", "desc",)
    .orderBy("id", "asc",)
    .limit(limit,)
    .execute();

  return Array.from(rows, (r,) => ({
    id: r.id,
    actorId: r.actor_id,
    userId: r.user_id ?? undefined,
    worldId: r.world_id ?? undefined,
    content: r.content,
    memoryType: r.memory_type,
    confidence: r.confidence,
    importance: r.importance,
    // The column is a JSON blob, so "parses" is not the same as "is a list".
    // `findKeyphraseMatches` calls `.some()` on this, so a valid-JSON non-array
    // (`"foo"`, `123`, `{…}`) would throw out of prompt assembly. Only the
    // array shape survives; everything else degrades to "no triggers".
    keywords: (() => {
      const parsed = safeJsonParse<string[]>(r.keywords ?? "[]",);
      return parsed.ok && Array.isArray(parsed.value,) ? parsed.value : [];
    })(),
    sourceChatId: r.source_chat_id ?? undefined,
    sourceMessageId: r.source_message_id ?? undefined,
    sourceMessageIds: (() => {
      const parsed = safeJsonParse<string[]>(r.source_message_ids ?? "",);
      if (parsed.ok) { return parsed.value; }
      return r.source_message_id ? [r.source_message_id,] : undefined;
    })(),
    sourceChatIds: (() => {
      const parsed = safeJsonParse<string[]>(r.source_chat_ids ?? "",);
      if (parsed.ok) { return parsed.value; }
      return r.source_chat_id ? [r.source_chat_id,] : undefined;
    })(),
    extractionKind: (r.extraction_kind ?? undefined) as MemoryEntry["extractionKind"],
    contextWindowStart: r.context_window_start ?? undefined,
    contextWindowEnd: r.context_window_end ?? undefined,
    pinned: r.pinned === "pinned",
    scope: (r.scope ?? "character") as MemoryEntry["scope"],
    privacy: (r.privacy ?? "shared") as MemoryEntry["privacy"],
    timelineId: r.timeline_id ?? undefined,
    worldVersion: r.world_version,
    branchId: r.branch_id ?? undefined,
    shareability: r.shareability,
    // Rating stamp lives in the existing `context` JSON (namespaced), written
    // at extraction; legacy rows have no stamp and stay injectable.
    ...parseNsfwStamp(r.context,),
    emotionImpact: parseEmotionImpact(r.emotion_impact,),
    expiresAt: r.expires_at ?? undefined,
    createdAt: r.created_at,
    updatedAt: r.updated_at,
  }),);
}

/**
 * Whether the chat carries chat-scoped copies of the actor's memories
 * (created by the memory-carry flow). When true, prompt assembly injects
 * only the chat-scoped copies so the carry mode (full/selective) is honored.
 * @param db
 * @param actorId
 * @param chatId
 * @returns whether the chat holds chat-scoped copies for the actor
 */
export async function chatHasMemoryCopies(
  db: Kysely<DB>,
  actorId: string,
  chatId: string,
): Promise<boolean> {
  const row = await db
    .selectFrom("actor_memories",)
    .select("id",)
    .where("actor_id", "=", actorId,)
    .where("source_chat_id", "=", chatId,)
    .limit(1,)
    .executeTakeFirst();

  return !!row;
}
