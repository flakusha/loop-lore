// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { dismissBattleResultOverlay, } from "../battle-result-overlay";
import { destroyChoiceCards, } from "../choice-cards";
import { createLoadingIndicator, } from "../image-preloader";
import { destroyQuestionCards, } from "../question-cards";
import { getVnSettings, } from "../settings";
import { addToRoster, createRoster, } from "../sprite-stage";
import { applyStageDirectives, deriveStageDirectives, type SceneCastView, } from "../stage-directives";
import {
  handleLocationChanged,
  msgToScene,
  preloadCurrentAndUpcoming,
} from "./render";
import {
  renderCurrentScene,
  type SceneNavigator,
} from "./render-scene";
import { state, } from "./state";
import type { VnMessage, VnScene, } from "./types";

const navigate: SceneNavigator = { next: nextScene, prev: prevScene, };

/** Event `chat-send.ts` dispatches when the VN gate refuses a send. */
const NAVIGATE_EVENT = "vn:navigate-to-scene";

/**
 * Rebuild the per-chat sprite roster from the loaded scenes.
 * Scenes already carry their cast (msgToScene synthesizes single-speaker
 * entries). The roster is the union of every scene cast; visibility follows
 * the directive stream, so members who exited before the latest scene stay
 * off-stage instead of all lighting up at once.
 */
function syncRosterFromScenes(): void {
  const roster = createRoster();
  let prev: SceneCastView | null = null;
  for (const scene of state.scenes) {
    for (const member of scene.cast ?? []) {
      addToRoster(roster, member,);
    }

    applyStageDirectives(roster, deriveStageDirectives(prev, scene,),);
    prev = scene;
  }

  state.roster = roster;
}

/**
 * Initialize the VN scene renderer.
 * @param containerEl
 * @param messages
 * @param gmConfig
 * @param chatId
 * @param worldId World scope for custom-template resolution.
 * @returns {void}
 */
export function initVnRenderer(
  containerEl: HTMLElement,
  messages: VnMessage[],
  gmConfig?: Record<string, unknown>,
  chatId?: string,
  worldId?: string,
): void {
  state.container = containerEl;
  state.settings = getVnSettings(gmConfig,);
  state.scenes = Array.from(messages, (msg,) => msgToScene(msg,),);
  syncRosterFromScenes();
  state.currentIndex = Math.max(0, state.scenes.length - 1,);
  state.currentChatId = chatId ?? null;
  state.currentWorldId = worldId ?? null;
  state.loadingIndicator = createLoadingIndicator(containerEl,);

  // React to chat location changes (frontend-driven) with a short travel
  // transition. Safe by design: this consumes a frontend DOM event and never
  // touches location access-check logic.
  if (state.locationChangeHandler) {
    globalThis.removeEventListener("chat:location-changed", state.locationChangeHandler,);
  }

  state.locationChangeHandler = handleLocationChanged;
  globalThis.addEventListener("chat:location-changed", state.locationChangeHandler,);

  // Recovery path for the chat-scoped send gate: chat-send dispatches this with
  // the sceneIndex a 409 carried so the pending card (and its Skip button)
  // becomes reachable. Registered here, next to the location listener, so both
  // are torn down together in destroyVnRenderer.
  if (state.navigateHandler) {
    globalThis.removeEventListener(NAVIGATE_EVENT, state.navigateHandler,);
  }

  state.navigateHandler = handleNavigateToScene;
  globalThis.addEventListener(NAVIGATE_EVENT, state.navigateHandler,);

  // Preload images for current and upcoming scenes
  void preloadCurrentAndUpcoming();

  renderCurrentScene(false, navigate,);
}

/**
 * Destroy the VN renderer, cleaning up DOM.
 * @returns {void}
 */
export function destroyVnRenderer(): void {
  if (state.locationChangeHandler) {
    globalThis.removeEventListener("chat:location-changed", state.locationChangeHandler,);
    state.locationChangeHandler = null;
  }

  if (state.navigateHandler) {
    globalThis.removeEventListener(NAVIGATE_EVENT, state.navigateHandler,);
    state.navigateHandler = null;
  }

  dismissBattleResultOverlay();
  destroyChoiceCards();
  destroyQuestionCards();
  state.loadingIndicator = null;
  if (state.container) {
    state.container.replaceChildren();
    state.container = null;
  }

  state.scenes = [];
  state.currentIndex = 0;
  state.settings = null;
  state.currentChatId = null;
  state.currentWorldId = null;
  state.roster = null;
}

/**
 * Navigate to the next scene.
 * @returns {void}
 */
export function nextScene(): void {
  if (state.currentIndex >= state.scenes.length - 1) {
    return;
  }

  state.currentIndex++;
  void preloadCurrentAndUpcoming();
  renderCurrentScene(true, navigate,);
}

/**
 * Navigate to the previous scene.
 * @returns {void}
 */
export function prevScene(): void {
  if (state.currentIndex <= 0) {
    return;
  }

  state.currentIndex--;
  void preloadCurrentAndUpcoming();
  renderCurrentScene(true, navigate,);
}

/**
 * Jump to a specific scene index.
 * @param index
 * @returns {void}
 */
export function jumpToScene(index: number,): void {
  if (!(index >= 0 && index < state.scenes.length)) {
    return;
  }

  state.currentIndex = index;
  void preloadCurrentAndUpcoming();
  renderCurrentScene(true, navigate,);
}

/**
 * Handle `vn:navigate-to-scene` — jump the stage to `sceneIndex`.
 *
 * The recovery path for a chat-scoped send gate. A decision left pending at an
 * earlier scene renders no card (cards are per-scene), so the player has no Skip
 * control while the server refuses every send. `chat-send.ts` dispatches this
 * with the `sceneIndex` the 409 carried, putting the Skip button exactly where
 * the player is blocked.
 *
 * Guards on the same `state` preconditions as every other entry point: an
 * unmounted renderer has no scenes, and `jumpToScene` already range-checks.
 * @param e
 * @returns {void}
 */
export function handleNavigateToScene(e: Event,): void {
  const detail = (e as CustomEvent<{ sceneIndex?: unknown }>).detail;
  const sceneIndex = detail?.sceneIndex;
  if (typeof sceneIndex !== "number" || !Number.isInteger(sceneIndex,)) { return; }
  if (!state.container || !state.settings) { return; }
  jumpToScene(sceneIndex,);
}

/**
 * Get current scene index.
 * @returns {number}
 */
export function getCurrentSceneIndex(): number {
  return state.currentIndex;
}

/**
 * Get total scene count.
 * @returns {number}
 */
export function getSceneCount(): number {
  return state.scenes.length;
}

/**
 * Snapshot of the loaded scenes (for QA checks over the rendered story).
 * @returns {VnScene[]} The live array; callers treat it as read-only.
 */
export function getVnScenes(): VnScene[] {
  return state.scenes;
}

/**
 * Add a new scene from an incoming message (for live streaming).
 * @param message
 * @returns {void}
 */
export function addScene(message: VnMessage,): void {
  const scene = msgToScene(message,);
  const prev: SceneCastView | null = state.scenes[state.scenes.length - 1] ?? null;
  state.scenes.push(scene,);
  if (!state.roster) { state.roster = createRoster(); }
  for (const member of scene.cast ?? []) {
    addToRoster(state.roster, member,);
  }

  applyStageDirectives(state.roster, deriveStageDirectives(prev, scene,),);
  state.currentIndex = state.scenes.length - 1;
  void preloadCurrentAndUpcoming();
  renderCurrentScene(true, navigate,);
}
