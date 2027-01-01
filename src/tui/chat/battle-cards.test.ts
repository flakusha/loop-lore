// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import { BATTLE_CARD_CAP, BattleCards, } from "./battle-cards";
import type { BattleActionPayload, BattleSummaryPayload, } from "./battle-types";
import type { ChatMessage, } from "./types";

function summary(overrides: Partial<BattleSummaryPayload> = {},): BattleSummaryPayload {
  return {
    battleId: "battle-1",
    over: true,
    winner: "player",
    rounds: 3,
    survivors: ["Hero",],
    fallen: [],
    lines: ["**Combat over - the party win!**",],
    ...overrides,
  };
}

function payload(battleId = "battle-1", overrides: Partial<BattleActionPayload> = {},): BattleActionPayload {
  return {
    battleId,
    battle: {
      id: battleId,
      status: "completed",
      round: 3,
      log: [{ type: "attack", description: "hit", critical: false, },],
    },
    summary: summary({ battleId, },),
    ...overrides,
  };
}

function message(content: string,): ChatMessage {
  return { id: "m-1", role: "system", content, };
}

describe("BattleCards", () => {
  it("stores a terminal battle and attaches it by exact message text", () => {
    const cards = new BattleCards();
    const stored = cards.remember(payload(), "summary text",);
    expect(stored?.battleId,).toBe("battle-1",);
    expect(cards.size,).toBe(1,);
    expect(cards.forMessage(message("summary text",),),).toBe(stored,);
    expect(cards.forMessage(message("other text",),),).toBeNull();
  });

  it("ignores non-terminal payloads and payloads without a summary", () => {
    const cards = new BattleCards();
    expect(cards.remember(payload("battle-1", { summary: summary({ over: false, },), },), "text",),).toBeNull();
    expect(cards.remember(payload("battle-1", { summary: undefined, },), "text",),).toBeNull();
    expect(cards.size,).toBe(0,);
  });

  it("dedupes by battle id, refreshing the newest payload", () => {
    const cards = new BattleCards();
    cards.remember(payload(), "old text",);
    cards.remember(payload(), "new text",);
    expect(cards.size,).toBe(1,);
    expect(cards.forMessage(message("old text",),),).toBeNull();
    expect(cards.forMessage(message("new text",),)?.battleId,).toBe("battle-1",);
  });

  it("caps the store at the most recent battles", () => {
    const cards = new BattleCards();
    for (let i = 0; i < BATTLE_CARD_CAP + 2; i++) {
      cards.remember(payload(`battle-${i}`,), `text ${i}`,);
    }

    expect(cards.size,).toBe(BATTLE_CARD_CAP,);
    expect(cards.forMessage(message("text 0",),),).toBeNull();
    expect(cards.forMessage(message(`text ${BATTLE_CARD_CAP + 1}`,),)?.battleId,).toBe(
      `battle-${BATTLE_CARD_CAP + 1}`,
    );
  });

  it("lists entries newest first", () => {
    const cards = new BattleCards();
    cards.remember(payload("battle-1",), "one",);
    cards.remember(payload("battle-2",), "two",);
    expect(cards.entries().map((entry,) => entry.battleId),).toEqual(["battle-2", "battle-1",],);
  });

  it("returns the newest entry when two battles share identical text", () => {
    const cards = new BattleCards();
    cards.remember(payload("battle-1",), "same",);
    cards.remember(payload("battle-2",), "same",);
    expect(cards.forMessage(message("same",),)?.battleId,).toBe("battle-2",);
  });

  it("clears every entry and never matches an empty message", () => {
    const cards = new BattleCards();
    cards.remember(payload(), "",);
    expect(cards.forMessage(message("",),),).toBeNull();
    cards.clear();
    expect(cards.size,).toBe(0,);
    expect(cards.entries(),).toEqual([],);
  });

  it("resolves by metadata pointer before exact text, which stays the legacy fallback", () => {
    const cards = new BattleCards();
    cards.remember(payload("battle-1",), "same",);
    cards.remember(payload("battle-2",), "same",);

    const pointed: ChatMessage = {
      ...message("same",),
      metadata: JSON.stringify({ battle: { id: "battle-1", v: 1, }, },),
    };

    expect(cards.forMessage(pointed,)?.battleId,).toBe("battle-1",);
    // No pointer (pre-pointer rows): the newest identical text still wins.
    expect(cards.forMessage(message("same",),)?.battleId,).toBe("battle-2",);
    // A pointer to a forgotten battle does not fall back to unrelated text.
    expect(cards.forMessage({ ...pointed, metadata: JSON.stringify({ battle: { id: "gone", v: 1, }, },), },),)
      .toBeNull();
  });

  it("reports whether a battle id is remembered", () => {
    const cards = new BattleCards();
    cards.remember(payload("battle-1",), "text",);
    expect(cards.has("battle-1",),).toBe(true,);
    expect(cards.has("battle-2",),).toBe(false,);
  });
});
