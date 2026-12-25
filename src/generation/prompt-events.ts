// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Observe-only plugin events for the generation path. Emitted from the
 * dispatch callers (never from PromptAssembler, which has no plugin-registry
 * dependency by design).
 */
import type { AssembledPrompt, } from "../assistant/prompt/types";
import { emitPluginEvent, } from "../plugins/event-bus";
import { registry, } from "../plugins/registry";

/** Identity of the turn an assembled prompt belongs to. */
export interface PromptAssembledTurn {
  chatId: string;
  actorId: string;
  task?: string | null;
}

/**
 * Emit `generation.prompt_assembled` with ids, sizes and section names only —
 * never prompt content. Handler errors are isolated by the event bus.
 * @param prompt - assembly result
 * @param turn - chat/actor/task identity
 */
export async function emitPromptAssembled(
  prompt: Pick<AssembledPrompt, "tokenCount" | "sections">,
  turn: PromptAssembledTurn,
): Promise<void> {
  await emitPluginEvent(registry.getAllEventHandlers(), "generation.prompt_assembled", {
    chatId: turn.chatId,
    actorId: turn.actorId,
    task: turn.task ?? null,
    tokenCount: prompt.tokenCount,
    sectionNames: prompt.sections?.map((section,) => section.name) ?? [],
  },);
}
