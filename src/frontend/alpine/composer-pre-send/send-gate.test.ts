// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
import { describe, expect, test, } from "bun:test";
import { TurnStrategy, } from "../../../db/enums-core/users";
import {
  computeSendBlocked,
  type SendBlockedReason,
  sendBlockedReasonText,
  type SendGateInputs,
} from "./send-gate";

function gate(overrides: Partial<SendGateInputs> = {},): SendBlockedReason | null {
  return computeSendBlocked({
    activeChat: "chat-1",
    isPaused: false,
    currentActorId: null,
    impersonatingActorId: null,
    turnStrategy: null,
    turnOrder: [],
    currentActorIdForTurn: null,
    userActorId: "user-actor",
    ...overrides,
  },);
}

describe("computeSendBlocked", () => {
  test("blocks without an active chat before any other reason", () => {
    expect(gate({ activeChat: null, pendingDecision: true, isPaused: true, },),).toBe("no_active_chat",);
  });

  test("orders pending choice ahead of paused and missing actor", () => {
    expect(gate({ pendingDecision: true, isPaused: true, userActorId: null, },),).toBe("pending_choice",);
    expect(gate({ isPaused: true, userActorId: null, },),).toBe("chat_paused",);
    expect(gate({ userActorId: null, },),).toBe("no_actor_selected",);
  });

  test("treats impersonation as the speaking actor", () => {
    const common = {
      impersonatingActorId: "imp-actor",
      turnStrategy: TurnStrategy.RoundRobin,
      turnOrder: ["imp-actor", "other",],
    } satisfies Partial<SendGateInputs>;

    expect(gate({ ...common, currentActorIdForTurn: "imp-actor", },),).toBeNull();
    expect(gate({ ...common, currentActorIdForTurn: "other", },),).toBe("not_your_turn",);
  });

  test("only enforces turn order for round-robin and scene-based strategies", () => {
    const offTurn = {
      turnOrder: ["other",],
      currentActorIdForTurn: "other",
    } satisfies Partial<SendGateInputs>;

    expect(gate({ ...offTurn, turnStrategy: TurnStrategy.RoundRobin, },),).toBe("not_your_turn",);
    expect(gate({ ...offTurn, turnStrategy: TurnStrategy.SceneBased, },),).toBe("not_your_turn",);
    expect(gate({ ...offTurn, turnStrategy: TurnStrategy.Initiative, },),).toBeNull();
    expect(gate({ ...offTurn, turnStrategy: TurnStrategy.Hybrid, },),).toBeNull();
    expect(gate({ ...offTurn, turnStrategy: TurnStrategy.QuestDriven, },),).toBeNull();
    expect(gate({ ...offTurn, turnStrategy: TurnStrategy.AiSelector, },),).toBeNull();
  });

  test("skips the turn gate when the order has not been computed yet", () => {
    expect(
      gate({
        turnStrategy: TurnStrategy.RoundRobin,
        turnOrder: [],
        currentActorIdForTurn: "other",
      },),
    ).toBeNull();
  });

  test("requires the speaker to be both in the order and the current actor", () => {
    expect(
      gate({
        turnStrategy: TurnStrategy.RoundRobin,
        turnOrder: ["user-actor",],
        currentActorIdForTurn: "user-actor",
      },),
    ).toBeNull();

    expect(
      gate({
        turnStrategy: TurnStrategy.RoundRobin,
        turnOrder: ["other",],
        currentActorIdForTurn: "user-actor",
      },),
    ).toBe("not_your_turn",);
  });
});

describe("sendBlockedReasonText", () => {
  test("returns a distinct, non-empty fallback for every reason", () => {
    const reasons: SendBlockedReason[] = [
      "no_active_chat",
      "pending_choice",
      "chat_paused",
      "not_your_turn",
      "no_actor_selected",
    ];

    const texts = reasons.map((reason,) => sendBlockedReasonText(reason,));
    for (const text of texts) {
      expect(text.length,).toBeGreaterThan(0,);
    }

    expect(new Set(texts,).size,).toBe(reasons.length,);
  });
});
