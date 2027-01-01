// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * NPC memories prompt section — injects the speaking actor's fresh
 * `npc_memories` rows and the shared memories of other present NPC
 * participants into the dialogue prompt.
 *
 * Mapping: `npc_memories.npc_id` is a foreign key to `actors.id` (migration
 * 003), so the speaker's actor id is used as `npc_id` directly. Other present
 * NPCs are `chat_participants` whose actor row carries `agent_type = 'npc'`
 * (the production discriminator set by `src/assistant/commands/create-entity.ts`).
 *
 * Default-deny privacy:
 * - Speaker: private + shared fresh rows from the chat's world only.
 * - Other present NPCs: `shared = 1` fresh rows only.
 * - Always excluded: other worlds, expired rows, importance 0 rows, and rows
 *   owned by non-participant or non-NPC actors.
 *
 * Read-only injection: rows are never reinforced or touched here. Spoiler-free
 * mode omits the section because `npc_memories` carries no branch/timeline
 * lineage to scope against.
 */
import { type Kysely, } from "kysely";
import { estimateTokens, } from "../../../chat/token-utils";
import type { DB, } from "../../../db/schema";
import { wrapSection, } from "../../xml-utils";
import { resolveSectionBudget, } from "../budgets";
import type { SectionBuilder, } from "../types";

/** Fixed entry cap for one assembly (matches the `recallMemories` default). */
// ponytail: fixed cap, add a config knob if operators need more than 20 rows.
export const MAX_NPC_MEMORY_ENTRIES = 20;

/** Row projection rendered into the section. */
interface NpcMemoryLineSource {
  npc_id: string;
  memory_type: string;
  content: string;
}

/** Present NPC participants other than the speaker, mapped to display names. */
async function otherPresentNpcs(
  db: Kysely<DB>,
  chatId: string,
  speakerId: string,
): Promise<Map<string, string>> {
  const rows = await db
    .selectFrom("chat_participants",)
    .innerJoin("actors", "actors.id", "chat_participants.actor_id",)
    .select(["chat_participants.actor_id", "actors.display_name",],)
    .where("chat_participants.chat_id", "=", chatId,)
    .where("chat_participants.actor_id", "!=", speakerId,)
    .where("actors.agent_type", "=", "npc",)
    .execute();

  const names = new Map<string, string>();
  for (const row of rows) { names.set(row.actor_id, row.display_name,); }
  return names;
}

function renderLine(row: NpcMemoryLineSource, speakerId: string, names: ReadonlyMap<string, string>,): string {
  if (row.npc_id === speakerId) { return `- [${row.memory_type}] ${row.content}`; }
  const owner = names.get(row.npc_id,) ?? row.npc_id;
  return `- [${row.memory_type}] (shared by ${owner}) ${row.content}`;
}

export const npcMemoriesSection: SectionBuilder = {
  name: "npcMemories",
  enabled: () => true,

  build: async (ctx,) => {
    const worldId = ctx.chat.world_id;
    if (!worldId) { return []; }
    // npc_memories has no branch/timeline lineage: branch-scoped prompts cannot
    // scope it safely, so omit the whole section rather than risk spoilers.
    if (ctx.params?.spoilerFree === true) { return []; }

    const names = await otherPresentNpcs(ctx.db, ctx.chat.id, ctx.actor.id,);
    const otherNpcIds = [...names.keys(),];
    const nowIso = new Date().toISOString();

    const rows = await ctx.db
      .selectFrom("npc_memories",)
      .select(["npc_id", "memory_type", "content",],)
      .where("world_id", "=", worldId,)
      .where("importance", ">", 0,)
      .where((eb,) =>
        eb.or([
          eb("expires_at", "is", null,),
          eb("expires_at", ">", nowIso,),
        ],)
      )
      .where((eb,) => {
        const scopes = [eb("npc_id", "=", ctx.actor.id,),];
        if (otherNpcIds.length > 0) {
          scopes.push(eb.and([eb("npc_id", "in", otherNpcIds,), eb("shared", "=", 1,),],),);
        }

        return eb.or(scopes,);
      },)
      .orderBy("importance", "desc",)
      .orderBy("created_at", "desc",)
      .orderBy("id", "asc",)
      .limit(MAX_NPC_MEMORY_ENTRIES,)
      .execute();

    if (rows.length === 0) { return []; }

    const budget = await resolveSectionBudget(ctx, "memory",);
    const kept: string[] = [];
    let usedTokens = 0;
    for (const row of rows) {
      const line = renderLine(row, ctx.actor.id, names,);
      const cost = estimateTokens(line,);
      if (usedTokens + cost > budget) { continue; }
      usedTokens += cost;
      kept.push(line,);
    }

    if (kept.length === 0) { return []; }

    return [{ role: "system", content: wrapSection("npc_memories", kept.join("\n",),), },];
  },
};
