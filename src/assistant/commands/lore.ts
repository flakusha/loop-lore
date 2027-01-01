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
import { msg, sys, } from "./i18n/system-message";
import {
  type CommandResult,
  registerCommand,
  type SystemMessageDescriptor,
  type SystemMessageParam,
} from "./registry";

const MAX_QUERY_LENGTH = 200;

function missingDb(): CommandResult {
  return sys("assistant.lore.noDatabase",);
}

function missingUser(): CommandResult {
  return sys("assistant.lore.noUser",);
}

/** Parse `[world|char] <id>`; falls back to the active chat's world. */
function parseScope(
  args: string[],
  defaultWorldId: string | undefined,
): { source: LoreSource; id: string } | { error: SystemMessageDescriptor } {
  const first = args[0];
  if (first === "world" || first === "char") {
    const id = args[1];
    if (!id) { return { error: msg("assistant.lore.listUsage",), }; }
    return { source: first === "char" ? "actor" : "world", id, };
  }

  if (first) { return { source: "world", id: first, }; }
  if (defaultWorldId) { return { source: "world", id: defaultWorldId, }; }
  return { error: msg("assistant.lore.listUsageHint",), };
}

function formatRows(rows: { id: string; name: string | null; comment: string | null }[],): SystemMessageParam[] {
  return rows.map((r,) =>
    msg("assistant.lore.row", {
      name: r.name ?? "(untitled)",
      comment: r.comment ? msg("assistant.lore.comment", { comment: r.comment, },) : "",
      id: r.id,
    },)
  );
}

registerCommand("lore-list", async (args, ctx,): Promise<CommandResult> => {
  if (!ctx.db) { return missingDb(); }
  const scope = parseScope(args, ctx.activeChat?.worldId,);
  if ("error" in scope) { return sys(scope.error,); }

  const rows = scope.source === "world"
    ? await listLoreEntries(ctx.db, { worldId: scope.id, },)
    : await listLoreEntries(ctx.db, { actorId: scope.id, },);

  if (rows.length === 0) {
    return sys("assistant.lore.noEntries", { source: scope.source, id: scope.id, },);
  }

  return sys("assistant.lore.list", { count: rows.length, lines: formatRows(rows,), },);
}, { requiredRole: "member", capabilities: ["read-lore",], available: false, },);

registerCommand("lore-search", async (args, ctx,): Promise<CommandResult> => {
  if (!ctx.db) { return missingDb(); }
  const userId = ctx.userId;
  if (!userId) { return missingUser(); }

  const query = args.join(" ",).trim();
  if (query.length === 0 || query.length > MAX_QUERY_LENGTH) {
    return sys("assistant.lore.searchUsage", { max: MAX_QUERY_LENGTH, },);
  }

  const db = ctx.db;
  const worldId = ctx.activeChat?.worldId;
  const sections: SystemMessageParam[] = [];
  if (worldId) {
    const denied = await requireWorldAccess(ctx.db, worldId, userId, ctx.userRole ?? null,);
    if (denied === null) {
      const hits = await searchLoreEntries(ctx.db, { worldId, query, },);
      if (hits.length > 0) { sections.push(msg("assistant.lore.worldSection", { lines: formatRows(hits,), },),); }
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
    if (hits.length > 0) {
      sections.push(msg("assistant.lore.characterSection", { name: actor.display_name, lines: formatRows(hits,), },),);
    }
  }

  if (sections.length === 0) {
    return sys("assistant.lore.noMatches", { query, },);
  }

  // Sections render blank-line separated: every section after the first carries the gap.
  const [first = "", ...rest] = sections;
  return sys(msg("assistant.lore.sections", {
    lines: [first, ...rest.map((section,) => msg("assistant.lore.gapSection", { section, },)),],
  },),);
}, { requiredRole: "member", capabilities: ["read-lore",], available: false, },);

registerCommand("lore-show", async (args, ctx,): Promise<CommandResult> => {
  const id = args[0];
  if (!id) {
    return sys("assistant.lore.showUsage",);
  }

  const db = ctx.db;
  if (!db) { return missingDb(); }
  const userId = ctx.userId;
  if (!userId) { return missingUser(); }

  // Look in both tables; authorize per source before any content is shown.
  const ref = (await getLoreEntryRef(db, "world", id,)) ?? await getLoreEntryRef(db, "actor", id,);
  if (!ref) {
    return sys("assistant.lore.denied", { id, },);
  }

  const source: LoreSource = ref.world_id !== null && ref.actor_id === null ? "world" : "actor";
  if (source === "world") {
    // ref.world_id is non-null for world-table rows; the null case is the
    // actor-table fallback above.
    const worldId = ref.world_id;
    if (!worldId) {
      return sys("assistant.lore.denied", { id, },);
    }

    const denied = await requireWorldAccess(db, worldId, userId, ctx.userRole ?? null,);
    if (denied !== null) {
      return sys("assistant.lore.denied", { id, },);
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
      return sys("assistant.lore.denied", { id, },);
    }
  }

  const entry = await getLoreEntry(db, source, id,);
  if (!entry) {
    return sys("assistant.lore.denied", { id, },);
  }

  return sys("assistant.lore.show", {
    lines: [
      msg("assistant.lore.header", { name: entry.name ?? "(untitled)", id: entry.id, },),
      ...(entry.comment ? [msg("assistant.lore.commentLine", { comment: entry.comment, },),] : []),
      entry.content,
    ],
  },);
}, { requiredRole: "member", capabilities: ["read-lore",], available: false, },);
