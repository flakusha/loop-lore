// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Game state section — instructs the LLM to emit a fenced ```game-state
 * JSON block whenever the scene's spatial layout changes, and surfaces the
 * latest persisted snapshot (from `game_states`) as compact context.
 *
 * Absent state → renders the emission instruction only.
 */
import { isSpoilerScopeActive, resolveSpoilerScope, UNRESTRICTED_SPOILER_SCOPE, } from "../../../chat/spoiler-free";
import { type GameState, type GameStateAnalysis, getLatestGameState, } from "../../../game-state";
import { wrapSection, } from "../../xml-utils";
import type { SectionBuilder, } from "../types";

/**
 * Render one snapshot's computed diff as prompt lines: entity movements,
 * additions, removals, and the stored caption. The analysis comes from
 * {@link getLatestGameState} (latest vs previous row), never from a
 * hand-written field in the stored JSON.
 * @param analysis - diff of the latest snapshot against its predecessor
 * @returns prompt lines (empty when the diff carries no information)
 */
function describeAnalysis(analysis: GameStateAnalysis,): string[] {
  const lines: string[] = [];
  if (analysis.movements.length > 0) {
    const moves = analysis.movements
      .map((m,) => `${m.entityId} moved from (${m.from.x},${m.from.y}) to (${m.to.x},${m.to.y})`)
      .join("; ",);

    lines.push(`Movements: ${moves}.`,);
  }

  if (analysis.added.length > 0) {
    lines.push(`Added: ${[...analysis.added,].sort().join(", ",)}.`,);
  }

  if (analysis.removed.length > 0) {
    lines.push(`Removed: ${[...analysis.removed,].sort().join(", ",)}.`,);
  }

  if (analysis.caption != null) {
    lines.push(`Caption: ${analysis.caption}`,);
  }

  return lines;
}

const INSTRUCTION = `# Game state emission
Whenever the scene's spatial layout changes (things move, appear, disappear, or the grid itself changes), emit the CURRENT full layout in a fenced \`\`\`game-state JSON block:

\`\`\`game-state
{"grid":{"width":10,"height":8},"entities":[{"id":"pc","name":"Aria","kind":"pc","x":2,"y":3},{"id":"gob1","name":"Goblin","kind":"enemy","x":7,"y":5}],"items":[{"id":"key","name":"Brass key","x":4,"y":1}],"caption":"Goblin blocks the east corridor"}
\`\`\`

Schema: \`grid\` is \`{width, height}\`; \`entities\` is a list of \`{id, name, kind, x, y}\` where kind is one of \`pc|npc|enemy|object\`; \`items\` and \`caption\` are optional. Emit the block at most once per reply, as the last content.`;

function summarize(state: GameState, analysis: GameStateAnalysis,): string[] {
  const parts: string[] = [];
  if (state.grid?.width != null && state.grid?.height != null) {
    parts.push(`Grid: ${state.grid.width}x${state.grid.height}.`,);
  }

  if (state.entities?.length) {
    const ents = state.entities
      .map((e,) => `${e.id} (${e.name}, ${e.kind}) at (${e.x},${e.y})`)
      .join("; ",);

    parts.push(`Entities: ${ents}.`,);
  }

  parts.push(...describeAnalysis(analysis,),);

  return parts;
}

export const gameStateSection: SectionBuilder = {
  name: "gameState",
  enabled: () => true,

  build: async (ctx,) => {
    const spoilerScope = ctx.params?.spoilerFree === true
      ? await resolveSpoilerScope(ctx.db, ctx.chat.id, { spoilerFree: true, },)
      : UNRESTRICTED_SPOILER_SCOPE;

    const latest = await getLatestGameState({
      database: ctx.db,
      chatId: ctx.chat.id,
      locationId: ctx.chat.current_location_id ?? null,
      ...(isSpoilerScopeActive(spoilerScope,) ? { spoilerScope, } : {}),
    },);

    if (!latest) {
      return [{
        role: "system",
        content: wrapSection("game_state", INSTRUCTION,),
      },];
    }

    const parts = [
      INSTRUCTION,
      "Current tracked state:",
      ...summarize(latest.state, latest.analysis ?? { movements: [], added: [], removed: [], },),
    ];

    return [{
      role: "system",
      content: wrapSection("game_state", parts.join("\n",),),
    },];
  },
};
