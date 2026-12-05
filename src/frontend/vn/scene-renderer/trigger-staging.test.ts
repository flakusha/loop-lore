// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** One-shot transition-trigger consumption on the real VN render path. */
import { afterEach, beforeEach, describe, expect, test, vi, } from "bun:test";
import { createStorageStub, type FakeDom, installVnFakeDom, } from "../../tests/vn-fake-dom";
import {
  initChoiceState,
  resetChoiceState,
  setChoices,
  type VnChoice,
} from "../choice-cards-state";
import { handleLocationChanged, } from "./render";
import { renderCurrentScene, type SceneNavigator, } from "./render-scene";
import { state, } from "./state";
import type { VnScene, } from "./types";

const NAV: SceneNavigator = { next: () => undefined, prev: () => undefined, };
const SETTINGS = {
  enabled: true,
  layout: "split",
  imageScaling: "auto",
  transition: "fade",
  typewriter: false,
  typewriterSpeed: 30,
  autoAdvance: false,
  autoAdvanceDelay: 5,
  dialogueBoxOpacity: 0.75,
  portraitSize: 35,
  splitRatio: 40,
} as const;

function scene(): VnScene {
  return {
    messageId: "m1",
    characterName: "Rin",
    text: "Line",
    role: "assistant",
    cast: [{ characterId: "rin", name: "Rin", avatarAssetId: "av-rin", },],
    speakerId: "rin",
  };
}

function event(locationId: string,): Event {
  return new globalThis.CustomEvent("chat:location-changed", {
    detail: { chatId: "chat-1", locationId, },
  },) as unknown as Event;
}

function renderedClass(): string {
  const container = state.container as unknown as {
    querySelector: (sel: string,) => { className: string } | null;
  };

  return container.querySelector(".vn-scene",)?.className ?? "";
}

let dom: FakeDom;
let storage: Storage;
let originalStorage: Storage;

function setBattleActive(active: boolean,): void {
  const doc = globalThis.document as unknown as { querySelector: (sel: string,) => unknown };
  doc.querySelector = (sel: string,) => active && sel.includes("battle-turn-order",) ? dom.makeEl() : null;
}

function selectChoice(): void {
  initChoiceState(dom.makeEl() as unknown as HTMLElement, "chat-1", 0,);
  const choice = {
    id: "c1",
    chat_id: "chat-1",
    scene_index: 0,
    choice_index: 0,
    text: "Open the door",
    description: null,
    consequences: {},
    relationship_impact: {},
    mood_impact: {},
    unlock_conditions: {},
    selection_count: 1,
    is_active: 1,
    selected: true,
  } as VnChoice;

  setChoices([choice,],);
}

beforeEach(() => {
  dom = installVnFakeDom();
  vi.useFakeTimers();
  storage = createStorageStub();
  storage.setItem("vn:last-location:chat-1", "old",);
  originalStorage = globalThis.localStorage;
  globalThis.localStorage = storage;

  const container = dom.makeEl();
  const sceneEl = dom.makeEl();
  sceneEl.className = "vn-scene";
  container.append(sceneEl,);
  state.container = container as unknown as HTMLElement;
  state.settings = { ...SETTINGS, vnChoicesEnabled: false, };
  state.scenes = [scene(), scene(),];
  state.currentIndex = 1;
  state.currentChatId = "chat-1";
  state.currentWorldId = null;
  state.pendingTrigger = null;
  state.roster = null;
  setBattleActive(false,);
},);

afterEach(() => {
  resetChoiceState();
  vi.useRealTimers();
  state.container = null;
  state.settings = null;
  state.scenes = [];
  state.currentChatId = null;
  state.currentWorldId = null;
  state.pendingTrigger = null;
  state.roster = null;
  globalThis.localStorage = originalStorage;
  dom.restore();
},);

describe("trigger staging", () => {
  test("combat trigger changes the next scene once and does not restack", async () => {
    setBattleActive(true,);
    handleLocationChanged(event("new",),);
    expect(state.pendingTrigger,).toEqual({ templateId: "combat_start", chatId: "chat-1", },);

    await renderCurrentScene(false, NAV,);
    expect(renderedClass(),).toContain("vn-layout-overlay",);
    expect(state.pendingTrigger,).toBeNull();

    await renderCurrentScene(false, NAV,);
    expect(renderedClass(),).toContain("vn-layout-split",);
  });

  test("a selected choice wins over the location trigger", async () => {
    selectChoice();
    handleLocationChanged(event("new",),);
    expect(state.pendingTrigger?.templateId,).toBe("resolution",);

    await renderCurrentScene(false, NAV,);
    expect(renderedClass(),).toContain("vn-layout-below",);
  });

  test("a queued trigger from another chat is discarded, not applied", async () => {
    state.pendingTrigger = { templateId: "combat_start", chatId: "other", };

    await renderCurrentScene(false, NAV,);
    expect(renderedClass(),).toContain("vn-layout-split",);
    expect(state.pendingTrigger,).toBeNull();
  });

  test("an unknown queued template degrades to base settings", async () => {
    state.pendingTrigger = { templateId: "no-such-template", chatId: "chat-1", };

    await renderCurrentScene(false, NAV,);
    expect(renderedClass(),).toContain("vn-layout-split",);
  });
});
