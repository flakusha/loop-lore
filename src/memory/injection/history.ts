// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat-scoped memory-injection history derived from the persistent audit log.
 * Keeps the probabilistic cooldown live across assemblies and restarts
 * without a new table; histories we cannot order are ignored (fail open).
 */
import { type Kysely, sql, } from "kysely";
import type { DB, } from "../../db/schema";
import { isRecord, safeJsonParse, } from "../../utils";

/** Max audit rows scanned per assembly — bounds work for a hot chat. */
// ponytail: 200-row scan; page by (created_at, id) if a chat can exceed it.
const HISTORY_SCAN_LIMIT = 200;

/** How a memory entered a prompt. */
export type MemoryCitationKind = "semantic" | "keyphrase" | "injected";

/** One actor-memory citation derived from an inject audit row. */
export interface MemoryCitation {
  memoryId: string;
  kind: MemoryCitationKind;
  reason: string;
  sourceRef: string | null;
}

/** Options for {@link loadMemoryCitations}. */
export interface LoadMemoryCitationsOpts {
  turnNumber?: number;
  limit?: number;
}

const DEFAULT_CITATION_LIMIT = 50;
const MAX_CITATION_LIMIT = 200;
const CITATION_KIND_PRIORITY: Record<MemoryCitationKind, number> = {
  keyphrase: 3,
  semantic: 2,
  injected: 1,
};

type CitationEntry = { memoryId: string; kind: MemoryCitationKind; reason: string };
type CitationSeed = CitationEntry & { createdAt: string };
type ResolvedCitation = MemoryCitation & { createdAt: string };

/**
 * @param value
 * @returns the non-empty string, or null
 */
function nonEmptyString(value: unknown,): string | null {
  return typeof value === "string" && value.trim().length > 0 ? value : null;
}

/**
 * Strictly parse the additive `details.citations` metadata.
 * @param value
 * @returns citation entries, or null when absent/malformed (legacy fallback)
 */
function parseCitationMetadata(value: unknown,): CitationEntry[] | null {
  if (!Array.isArray(value,) || value.length === 0) { return null; }
  const entries: CitationEntry[] = [];
  for (const item of value) {
    if (!isRecord(item,)) { return null; }
    const memoryId = nonEmptyString(item.memoryId,);
    const kind = item.kind;
    const reason = nonEmptyString(item.reason,);
    if (memoryId === null || reason === null) { return null; }
    if (kind !== "semantic" && kind !== "keyphrase" && kind !== "injected") { return null; }
    entries.push({ memoryId, kind, reason, },);
  }

  return entries;
}

/**
 * Legacy inject rows only carry memoryIds/keyphraseIds; derive theirs without
 * guessing semantic evidence that was never persisted.
 * @param details
 * @param rowMemoryId
 * @returns derived citation entries
 */
function legacyCitationEntries(details: Record<string, unknown>, rowMemoryId: string,): CitationEntry[] {
  const keyphrase = details.keyphrase === true || details.keyphrase === 1 ||
    Array.isArray(details.keyphraseIds,);

  const raw = keyphrase
    ? (Array.isArray(details.keyphraseIds,) ? details.keyphraseIds : [rowMemoryId,])
    : (Array.isArray(details.memoryIds,) ? details.memoryIds : [rowMemoryId,]);

  const kind: MemoryCitationKind = keyphrase ? "keyphrase" : "injected";
  const reason = keyphrase ? "keyphrase match" : "injected";
  const entries: CitationEntry[] = [];
  for (const id of raw) {
    if (typeof id === "string" && id.length > 0) { entries.push({ memoryId: id, kind, reason, },); }
  }

  return entries;
}

/**
 * @param raw - JSON array string column
 * @returns first non-empty string member, or null
 */
function firstJsonString(raw: string | null,): string | null {
  if (!raw) { return null; }
  const parsed = safeJsonParse<unknown>(raw,);
  if (!parsed.ok || !Array.isArray(parsed.value,)) { return null; }
  for (const item of parsed.value) {
    const value = nonEmptyString(item,);
    if (value !== null) { return value; }
  }

  return null;
}

/**
 * Derive a stable citation source reference from the memory row's provenance.
 * @param row - joined actor_memories provenance columns
 * @returns `message:<id>`, `chat:<id>`, or null
 */
function deriveSourceRef(row: {
  source_message_ids: string | null;
  source_message_id: string | null;
  source_chat_id: string | null;
  source_chat_ids: string | null;
},): string | null {
  const messageId = firstJsonString(row.source_message_ids,) ?? nonEmptyString(row.source_message_id,);
  if (messageId !== null) { return `message:${messageId}`; }
  const chatId = nonEmptyString(row.source_chat_id,) ?? firstJsonString(row.source_chat_ids,);
  return chatId !== null ? `chat:${chatId}` : null;
}

/**
 * Load chat-scoped citations for an actor's memories from the inject audit log.
 * Deduplicates by memory id (keyphrase > semantic > injected), drops memories
 * that no longer belong to the actor, and derives `sourceRef` from the row.
 * @param db
 * @param actorId
 * @param chatId
 * @param opts
 * @returns newest-first citations, capped by limit (default 50, max 200)
 */
export async function loadMemoryCitations(
  db: Kysely<DB>,
  actorId: string,
  chatId: string,
  opts: LoadMemoryCitationsOpts = {},
): Promise<MemoryCitation[]> {
  const requestedLimit = opts.limit === undefined ? DEFAULT_CITATION_LIMIT : Math.trunc(opts.limit,);
  const limit = Math.max(
    1,
    Math.min(MAX_CITATION_LIMIT, Number.isFinite(requestedLimit,) ? requestedLimit : DEFAULT_CITATION_LIMIT,),
  );

  let query = db
    .selectFrom("memory_audit_log",)
    .select(["memory_id", "details", "created_at",],)
    .where("action", "=", "inject",)
    .where("actor_id", "=", actorId,)
    .where(sql<boolean>`json_valid(details) AND json_extract(details, '$.chatId') = ${chatId}`,);

  if (opts.turnNumber !== undefined) {
    query = query.where(sql<boolean>`json_extract(details, '$.turnNumber') = ${opts.turnNumber}`,);
  }

  const rows = await query.orderBy("created_at", "desc",).limit(HISTORY_SCAN_LIMIT,).execute();
  const seeds = new Map<string, CitationSeed>();
  for (const row of rows) {
    const parsed = safeJsonParse<unknown>(row.details,);
    if (!parsed.ok || !isRecord(parsed.value,)) { continue; }
    const details = parsed.value;
    const entries = parseCitationMetadata(details.citations,) ?? legacyCitationEntries(details, row.memory_id,);
    for (const entry of entries) {
      const existing = seeds.get(entry.memoryId,);
      if (existing && CITATION_KIND_PRIORITY[existing.kind] >= CITATION_KIND_PRIORITY[entry.kind]) { continue; }
      seeds.set(entry.memoryId, {
        ...entry,
        createdAt: existing?.createdAt ?? row.created_at,
      },);
    }
  }

  if (seeds.size === 0) { return []; }
  const memoryRows = await db
    .selectFrom("actor_memories",)
    .select(["id", "source_message_ids", "source_message_id", "source_chat_id", "source_chat_ids",],)
    .where("id", "in", [...seeds.keys(),],)
    .where("actor_id", "=", actorId,)
    .execute();

  const memoryById = new Map(memoryRows.map((row,) => [row.id, row,] as const),);

  const citations: ResolvedCitation[] = [];
  for (const [memoryId, seed,] of seeds) {
    const memory = memoryById.get(memoryId,);
    if (!memory) { continue; }
    citations.push({ ...seed, sourceRef: deriveSourceRef(memory,), },);
  }

  citations.sort((a, b,) =>
    a.createdAt === b.createdAt
      ? a.memoryId.localeCompare(b.memoryId,)
      : (a.createdAt < b.createdAt ? 1 : -1)
  );

  return citations.slice(0, limit,).map(({ createdAt: _createdAt, ...citation },) => citation);
}

/**
 * Derive the current turn number from the chat's message count.
 * @param db
 * @param chatId
 * @returns message count (0 for an empty chat)
 */
export async function resolveChatTurnNumber(
  db: Kysely<DB>,
  chatId: string,
): Promise<number> {
  const row = await db
    .selectFrom("messages",)
    .select(db.fn.count<number>("id",).as("n",),)
    .where("chat_id", "=", chatId,)
    .executeTakeFirst();

  return row?.n ?? 0;
}

/**
 * Load recent keyphrase-triggered injections for one chat so the
 * process-local keyphrase cooldown ledger survives restarts: the audit log is
 * the durable store, the Map is only a cache.
 * @param db
 * @param chatId
 * @param ttlMs - cooldown window
 * @param now - injectable clock (ms since epoch)
 * @returns one entry per memory id with its last keyphrase injection time
 */
export async function loadKeyphraseCooldownHistory(
  db: Kysely<DB>,
  chatId: string,
  ttlMs: number,
  now: number = Date.now(),
): Promise<{ chatId: string; memoryId: string; at: number }[]> {
  const rows = await db
    .selectFrom("memory_audit_log",)
    .select([
      "memory_id",
      "details",
      sql<number>`(julianday('now') - julianday(created_at)) * 86400000`.as("age_ms",),
    ],)
    .where("action", "=", "inject",)
    .where(sql<boolean>`json_valid(details)
      AND json_extract(details, '$.chatId') = ${chatId}
      AND json_extract(details, '$.keyphrase') = 1`,)
    .where(sql<boolean>`julianday('now') - julianday(created_at) <= ${ttlMs / 86_400_000}`,)
    .orderBy("created_at", "desc",)
    .limit(HISTORY_SCAN_LIMIT,)
    .execute();

  const history: { chatId: string; memoryId: string; at: number }[] = [];
  for (const row of rows) {
    const at = now - Number(row.age_ms ?? 0,);
    const parsed = safeJsonParse<unknown>(row.details,);
    const details = parsed.ok && parsed.value && typeof parsed.value === "object" && !Array.isArray(parsed.value,)
      ? parsed.value as Record<string, unknown>
      : {};

    const raw = Array.isArray(details.keyphraseIds,) ? details.keyphraseIds : [row.memory_id,];
    for (const id of raw) {
      if (typeof id === "string") { history.push({ chatId, memoryId: id, at, },); }
    }
  }

  return history;
}

/**
 * Load the last injected turn per memory for one chat from the audit log.
 * Rows without a numeric `turnNumber` are skipped so legacy history never
 * starts a cooldown on data we cannot order.
 * @param db
 * @param chatId
 * @returns map of memoryId → last injected turn
 */
export async function loadInjectionHistory(
  db: Kysely<DB>,
  chatId: string,
): Promise<Map<string, number>> {
  const rows = await db
    .selectFrom("memory_audit_log",)
    .select(["memory_id", "details",],)
    .where("action", "=", "inject",)
    // ponytail: filter in SQL so a busy instance's 200 newest rows cannot
    // hide this chat's history from the cooldown.
    .where(sql<boolean>`json_valid(details) AND json_extract(details, '$.chatId') = ${chatId}`,)
    .orderBy("created_at", "desc",)
    .limit(HISTORY_SCAN_LIMIT,)
    .execute();

  const history = new Map<string, number>();
  for (const row of rows) {
    let details: Record<string, unknown>;
    const parsed = safeJsonParse<unknown>(row.details,);
    if (!parsed.ok || !parsed.value || typeof parsed.value !== "object" || Array.isArray(parsed.value,)) {
      continue;
    }

    details = parsed.value as Record<string, unknown>;
    const turn = details.turnNumber;
    if (typeof turn !== "number" || !Number.isFinite(turn,)) { continue; }

    const ids = Array.isArray(details.memoryIds,)
      ? details.memoryIds
      : Array.isArray(details.keyphraseIds,)
      ? details.keyphraseIds
      : [row.memory_id,];

    for (const id of ids) {
      if (typeof id === "string" && !history.has(id,)) { history.set(id, turn,); }
    }
  }

  return history;
}
