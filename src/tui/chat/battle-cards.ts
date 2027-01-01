// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Per-chat store of terminal battles the TUI has seen live. Cards attach to
 * the persisted summary message by its metadata pointer (exact text only for
 * rows persisted before the pointer existed), which survives reloads and
 * dedupes repeated payloads. Cleared with the transcript on chat switch.
 */
import { parseBattlePointer, } from "./battle-pointer";
import type { BattleActionPayload, BattleCardEntry, } from "./battle-types";
import type { ChatMessage, } from "./types";

/** Most recent terminal battles kept; older ones drop off. */
export const BATTLE_CARD_CAP = 10;

/** Remembered terminal battles for the active chat. */
export class BattleCards {
  /** Insertion order is oldest first; `entries()` reverses it. */
  private readonly byId = new Map<string, BattleCardEntry>();

  /** @returns how many battles are remembered */
  get size(): number {
    return this.byId.size;
  }

  /**
   * Remember a terminal battle payload. Non-terminal payloads and payloads
   * without a deterministic summary are ignored.
   * @param payload - guarded command action payload
   * @param messageText - persisted system-message text the payload came with
   * @returns the stored entry, or null when nothing was stored
   */
  remember(payload: BattleActionPayload, messageText: string,): BattleCardEntry | null {
    const summary = payload.summary;
    if (!summary || !summary.over) { return null; }

    const entry: BattleCardEntry = {
      battleId: summary.battleId,
      messageText,
      summary,
      log: payload.battle?.log ?? [],
      createdAt: Date.now(),
    };

    // Re-remembering one battle refreshes its payload and makes it newest.
    this.byId.delete(entry.battleId,);
    this.byId.set(entry.battleId, entry,);
    while (this.byId.size > BATTLE_CARD_CAP) {
      const oldest = this.byId.keys().next().value;
      if (oldest === undefined) { break; }
      this.byId.delete(oldest,);
    }

    return entry;
  }

  /**
   * The battle attached to a message.
   *
   * The server pointer in `metadata` names the battle exactly, so two
   * terminal battles with byte-identical text still resolve to their own
   * card. Rows persisted before the pointer existed fall back to exact text
   * (newest match wins) - the only remaining ambiguity.
   * @param message - transcript message
   * @returns the matching entry, or null
   */
  forMessage(message: ChatMessage,): BattleCardEntry | null {
    const pointer = parseBattlePointer(message.metadata,);
    if (pointer) { return this.byId.get(pointer.id,) ?? null; }
    if (!message.content) { return null; }
    for (const entry of this.entries()) {
      if (entry.messageText === message.content) { return entry; }
    }

    return null;
  }

  /**
   * @param battleId - battle id
   * @returns whether a live payload for it is remembered
   */
  has(battleId: string,): boolean {
    return this.byId.has(battleId,);
  }

  /** @returns remembered battles, newest first */
  entries(): BattleCardEntry[] {
    return Array.from(this.byId.values(),).reverse();
  }

  /** Drop every remembered battle (chat switch / clear). */
  clear(): void {
    this.byId.clear();
  }
}
