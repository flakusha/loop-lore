// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Battle history rehydration: attach persisted battle messages to their
 * metadata pointer, collect the result entries the overlay cycles, and lazily
 * fetch one full log per battle id per chat session. Owned by `ChatWidget`.
 */
import { resolveApiBase, } from "../../utils/api-base";
import { API_BASE, fetchJson, } from "./api";
import { historyBattleEntry, } from "./battle-card";
import type { BattleCards, } from "./battle-cards";
import { BattleLogCache, parseBattlePointer, } from "./battle-pointer";
import type { BattleLogState, } from "./battle-pointer";
import { parseBattleActionPayload, } from "./battle-types";
import type { BattleCardEntry, } from "./battle-types";
import type { ChatMessage, } from "./types";

/** Widget state the history store reads and writes through. */
export interface BattleHistoryHost {
  /** Live terminal battles for the chat; a live payload wins over history. */
  cards: BattleCards;
  /** Transcript messages, oldest first. */
  messages: () => readonly ChatMessage[];
  /** Active chat id; the owner clears this store when it changes. */
  chatId: () => string | null;
  sessionToken: () => string | undefined;
  requestRender: () => void;
}

/** Per-chat battle history and lazy full-log cache. */
export class BattleHistory {
  private readonly logs = new BattleLogCache();
  private readonly host: BattleHistoryHost;

  /** @param host - widget state this store reads through */
  constructor(host: BattleHistoryHost,) {
    this.host = host;
  }

  /**
   * Card rebuilt from a persisted battle message whose live payload is gone
   * (restart / older page): a valid metadata pointer plus terminal summary
   * text. A live remembered battle for the same id wins.
   * @param message - transcript message
   * @returns the history entry, or null
   */
  entryFor(message: ChatMessage,): BattleCardEntry | null {
    const pointer = parseBattlePointer(message.metadata,);
    if (!pointer || this.host.cards.has(pointer.id,)) { return null; }
    return historyBattleEntry(message.content, pointer.id,);
  }

  /**
   * Battle result entries for the overlay: live payloads first, then history
   * cards rebuilt from pointer-bearing messages, newest message first.
   * @returns deduped entries
   */
  entries(): BattleCardEntry[] {
    const live = this.host.cards.entries();
    const seen = new Set(live.map((entry,) => entry.battleId),);
    const history: BattleCardEntry[] = [];
    const messages = this.host.messages();
    for (let i = messages.length - 1; i >= 0; i--) {
      const entry = this.entryFor(messages[i]!,);
      if (!entry || seen.has(entry.battleId,)) { continue; }
      seen.add(entry.battleId,);
      history.push(entry,);
    }

    return [...live, ...history,];
  }

  /**
   * @param battleId - battle id a card points at
   * @returns its lazy fetch state
   */
  state(battleId: string,): BattleLogState {
    return this.logs.get(battleId,);
  }

  /**
   * Fetch one battle's full log for a history card, once per battle id per
   * chat session. The overlay calls this only when explicitly opened.
   * @param battleId - battle id from the metadata pointer
   */
  async ensure(battleId: string,): Promise<void> {
    const chatId = this.host.chatId();
    // A live payload already carries the log; a second fetch would be waste.
    if (!chatId || this.host.cards.has(battleId,)) { return; }
    if (!this.logs.begin(battleId,)) { return; }
    this.host.requestRender();

    const token = this.host.sessionToken();
    const result = await fetchJson<unknown>(
      `${resolveApiBase(API_BASE,)}/api/v1/battle/${encodeURIComponent(battleId,)}`,
      {
        auth: token ? { sessionToken: token, } : undefined,
        handle401: false,
      },
    );

    // A chat switch clears the cache: never write this response into the new chat.
    if (this.host.chatId() !== chatId) { return; }

    if (result.ok) {
      const payload = parseBattleActionPayload(result.data,);
      if (payload) {
        this.logs.finish(battleId, payload,);
      } else {
        this.logs.fail(battleId, "invalid payload",);
      }
    } else {
      this.logs.fail(
        battleId,
        result.status !== undefined ? `HTTP ${result.status}` : "network error",
      );
    }

    this.host.requestRender();
  }

  /** Drop every cached payload (chat switch / clear). */
  clear(): void {
    this.logs.clear();
  }
}
