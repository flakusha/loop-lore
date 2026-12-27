// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * /lore-list, /lore-search, /lore-show — read-only assistant access to the
 * existing lorebook tables (world + actor lore entries).
 *
 * Access model:
 * - world entries: the caller needs world access (`requireWorldAccess`, same
 *   guard the lore routes use) for the entry's world;
 * - actor entries: owner-scoped WHERE clause on `actors.owner_id` — another
 *   user's character lore is never fetched into this process, mirroring the
 *   `/char-get` ownership rule.
 *
 * All queries live in `../lore/query`; this file only parses arguments,
 * enforces access and formats output. Registered opt-in (`available: false`)
 * with the read-only `read-lore` capability tag.
 */

import { requireWorldAccess, } from "../../routes/worlds/access";
import {
  getLoreEntry,
  getLoreEntryRef,
  listLoreEntries,
  type LoreSource,
  searchLoreEntries,
} from "../lore/query";
import { type CommandResult, registerCommand, } from "./registry";

const MAX_QUERY_LENGTH = 200;

function missingDb(): CommandResult {
  return { systemMessage: "**Lorebook unavailable:** command context missing database.", handled: true, };
}

function missingUser(): CommandResult {
  return { systemMessage: "**Lorebook unavailable:** command context has no user.", handled: true, };
}

/** Parse `[world|char] <id>`; falls back to the active chat's world. */
function parseScope(
  args: string[],
  defaultWorldId: string | undefined,
): { source: LoreSource; id: string } | { error: string } {
  const first = args[0];
  if (first === "world" || first === "char") {
    const id = args[1];
    if (!id) { return { error: "Usage: /lore-list [world|char] <id>", }; }
    return { source: first === "char" ? "actor" : "world", id, };
  }

  if (first) { return { source: "world", id: first, }; }
  if (defaultWorldId) { return { source: "world", id: defaultWorldId, }; }
  return { error: "Usage: /lore-list [world|char] <id> — or run inside a chat with an active world.", };
}

function formatRows(rows: { id: string; name: string | null; comment: string | null }[],): string {
  return rows.map((r,) => `- ${r.name ?? "(untitled)"}${r.comment ? ` — ${r.comment}` : ""} [${r.id}]`).join("\n",);
}

registerCommand("lore-list", async (args, ctx,): Promise<CommandResult> => {
  if (!ctx.db) { return missingDb(); }
  const scope = parseScope(args, ctx.activeChat?.worldId,);
  if ("error" in scope) { return { systemMessage: scope.error, handled: true, }; }

  const rows = scope.source === "world"
    ? await listLoreEntries(ctx.db, { worldId: scope.id, },)
    : await listLoreEntries(ctx.db, { actorId: scope.id, },);

  if (rows.length === 0) {
    return { systemMessage: `No lore entries found for ${scope.source} ${scope.id}.`, handled: true, };
  }

  return {
    systemMessage: `**Lore entries (${rows.length}):**\n${formatRows(rows,)}`,
    handled: true,
  };
}, { requiredRole: "member", capabilities: ["read-lore",], available: false, },);

registerCommand("lore-search", async (args, ctx,): Promise<CommandResult> => {
  if (!ctx.db) { return missingDb(); }
  const userId = ctx.userId;
  if (!userId) { return missingUser(); }

  const query = args.join(" ",).trim();
  if (query.length === 0 || query.length > MAX_QUERY_LENGTH) {
    return { systemMessage: `Usage: /lore-search <query> — 1..${MAX_QUERY_LENGTH} characters.`, handled: true, };
  }

  const db = ctx.db;
  const worldId = ctx.activeChat?.worldId;
  const sections: string[] = [];
  if (worldId) {
    const denied = await requireWorldAccess(ctx.db, worldId, userId, ctx.userRole ?? null,);
    if (denied === null) {
      const hits = await searchLoreEntries(ctx.db, { worldId, query, },);
      if (hits.length > 0) { sections.push(`**World lore:**\n${formatRows(hits,)}`,); }
    }
  }

  // The caller's own characters only: owner-scoped, so another user's rows
  // never enter the process.
  const ownChars = await ctx.db
    .selectFrom("actors",)
    .select(["id", "display_name",],)
    .where("owner_id", "=", userId,)
    .execute();

  // Concurrent per-actor searches (allSettled: eslint bans Promise.all);
  // results are consumed in `ownChars` order so the output stays
  // deterministic. A failed search rethrows in actor order, matching the
  // sequential error behavior.
  const perActor = await Promise.allSettled(
    ownChars.map(async (actor,) => ({
      actor,
      hits: await searchLoreEntries(db, { actorId: actor.id, query, },),
    })),
  );

  for (let i = 0; i < perActor.length; i++) {
    const outcome = perActor[i]!;
    if (outcome.status === "rejected") { throw outcome.reason; }
    const { actor, hits, } = outcome.value;
    if (hits.length > 0) { sections.push(`**Character ${actor.display_name}:**\n${formatRows(hits,)}`,); }
  }

  if (sections.length === 0) {
    return { systemMessage: `No lore matches "${query}".`, handled: true, };
  }

  return { systemMessage: sections.join("\n\n",), handled: true, };
}, { requiredRole: "member", capabilities: ["read-lore",], available: false, },);

registerCommand("lore-show", async (args, ctx,): Promise<CommandResult> => {
  const id = args[0];
  if (!id) {
    return { systemMessage: "Usage: /lore-show <entry-id>", handled: true, };
  }

  const db = ctx.db;
  if (!db) { return missingDb(); }
  const userId = ctx.userId;
  if (!userId) { return missingUser(); }

  // Look in both tables; authorize per source before any content is shown.
  const ref = (await getLoreEntryRef(db, "world", id,)) ?? await getLoreEntryRef(db, "actor", id,);
  if (!ref) {
    return { systemMessage: `Lore entry ${id} not found or access denied.`, handled: true, };
  }

  const source: LoreSource = ref.world_id !== null && ref.actor_id === null ? "world" : "actor";
  if (source === "world") {
    // ref.world_id is non-null for world-table rows; the null case is the
    // actor-table fallback above.
    const worldId = ref.world_id;
    if (!worldId) {
      return { systemMessage: `Lore entry ${id} not found or access denied.`, handled: true, };
    }

    const denied = await requireWorldAccess(db, worldId, userId, ctx.userRole ?? null,);
    if (denied !== null) {
      return { systemMessage: `Lore entry ${id} not found or access denied.`, handled: true, };
    }
  } else {
    // Actor lore: owner-only, decided in the WHERE clause.
    const owner = await db
      .selectFrom("actors",)
      .select("owner_id",)
      .where("id", "=", ref.actor_id ?? "",)
      .where("owner_id", "=", userId,)
      .executeTakeFirst();

    if (!owner) {
      return { systemMessage: `Lore entry ${id} not found or access denied.`, handled: true, };
    }
  }

  const entry = await getLoreEntry(db, source, id,);
  if (!entry) {
    return { systemMessage: `Lore entry ${id} not found or access denied.`, handled: true, };
  }

  return {
    systemMessage: [
      `**Lore entry:** ${entry.name ?? "(untitled)"} [${entry.id}]`,
      entry.comment ? `**Comment:** ${entry.comment}` : "",
      entry.content,
    ].filter(Boolean,).join("\n",),
    handled: true,
  };
}, { requiredRole: "member", capabilities: ["read-lore",], available: false, },);
