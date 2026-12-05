// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { getChatId, getChoices, } from "../choice-cards-state";
import {
  preloadSceneImages,
  type SceneImages,
} from "../image-preloader";
import { getLocationContext, saveLastLocation, } from "../location-events";
import { getPortraitUrl, } from "../portrait-manager";
import { resolveSpriteUrl, } from "../sprite-stage";
import { evaluateTriggers, type VnTriggerContext, } from "../templates/transition-triggers";
import { state, } from "./state";
import type { VnMessage, VnScene, } from "./types";


// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Resolve every cast sprite URL for a scene (emotion variant via the
 * roster when registered, else the scene-carried base asset) so the
 * preloader warms them before the swap renders — no flash on rapid
 * messages.
 * @param s - Scene whose cast to resolve.
 */
function spriteUrlsForScene(s: VnScene,): string[] | undefined {
  if (!s.cast?.length) { return undefined; }
  const urls = new Set<string>();
  for (const member of s.cast) {
    const entry = state.roster?.entries.find((e,) => e.characterId === member.characterId) ?? member;
    const url = resolveSpriteUrl(entry, s.emotion,);
    if (url) { urls.add(url,); }
  }

  return urls.size > 0 ? [...urls,] : undefined;
}
/**
 * @param msg
 * @returns {VnScene}
 */
export function msgToScene(msg: VnMessage,): VnScene {
  const displayName = msg.name ?? (msg.role === "user" ? "You" : (msg.role === "system" ? "System" : "Character"));
  const speakerId = msg.speakerId ?? (msg.role === "narration"
    ? null
    : (displayName.toLowerCase().replace(/[^a-z0-9]+/g, "-",).replace(/^-+|-+$/g, "",) || msg.role));

  return {
    messageId: msg.id,
    backgroundUrl: msg.background_url,
    characterName: displayName,
    characterAvatar: msg.avatar_asset_id,
    text: msg.content,
    thinking: msg.thinking,
    role: msg.role,
    attachments: msg.attachments,
    cast: msg.cast ?? (speakerId === null
      ? []
      : [{ characterId: speakerId, name: displayName, avatarAssetId: msg.avatar_asset_id, },]),
    speakerId,
    emotion: msg.emotion,
    // Explicit — msgToScene builds a literal, so a spread would not pick these up.
    templateId: msg.templateId,
    templateVars: msg.templateVars,
  };
}

// ── Image Preloading ─────────────────────────────────────────

/**
 * @returns {Promise<void>}
 */
export async function preloadCurrentAndUpcoming(): Promise<void> {
  const indicator = state.loadingIndicator;
  if (!indicator || state.scenes.length === 0) { return; }

  indicator.show();

  const sceneImages = Array.from(state.scenes, (s,): SceneImages => ({
    backgroundUrl: s.backgroundUrl,
    portraitUrl: s.characterAvatar
      ? getPortraitUrl(s.characterAvatar,)
      : undefined,
    spriteUrls: spriteUrlsForScene(s,),
  }),);

  const stats = await preloadSceneImages(sceneImages, state.currentIndex, 2,);
  indicator.updateProgress(stats.loaded + stats.cached, stats.total,);

  // Hide after a short delay to show completion
  setTimeout(() => {
    indicator?.hide();
  }, 500,);
}

/** Visible cast ids for a scene; hidden roster members are off-stage. */
function castIds(scene: VnScene | null | undefined,): string[] {
  return (scene?.cast ?? []).filter((m,) => m.visible !== false).map((m,) => m.characterId);
}

/** The battle panel only renders its turn strip while a battle is active. */
function isBattleActive(): boolean {
  const doc = globalThis.document as Document | undefined;
  return Boolean(doc?.querySelector(".battle-panel-content .battle-turn-order",),);
}

/** Build trigger context from live cast, choice and battle state. */
function triggerContext(
  detail: { locationId?: string },
  chatId: string,
  stored: { currentLocationId?: string },
): VnTriggerContext {
  return {
    currentLocationId: detail.locationId,
    previousLocationId: stored.currentLocationId,
    combatActive: isBattleActive(),
    charactersInScene: castIds(state.scenes[state.currentIndex],),
    previousCharacters: castIds(state.scenes[state.currentIndex - 1],),
    choiceSelected: getChatId() === chatId && getChoices().some((c,) => c.selected === true),
    sceneEnding: false,
  };
}

/**
 * Handle a `chat:location-changed` event: briefly fade the active scene out and
 * back in to signal a location/travel transition. Only acts when the VN
 * renderer is mounted and the event targets the currently-rendered chat.
 * @param e
 * @returns {void}
 */
export function handleLocationChanged(e: Event,): void {
  const detail = (e as CustomEvent<{ chatId?: string; locationId?: string; locationName?: string | null }>).detail;
  if (detail?.chatId && state.currentChatId && detail.chatId !== state.currentChatId) { return; }
  const container = state.container;
  if (!container || !state.settings) { return; }
  const sceneEl = container.querySelector<HTMLElement>(".vn-scene",);
  if (!sceneEl) { return; }

  if (detail.locationId) {
    const chatId = detail.chatId ?? state.currentChatId;
    if (chatId) {
      const stored = getLocationContext(chatId,);
      if (stored.currentLocationId !== undefined && stored.currentLocationId !== detail.locationId) {
        const template = evaluateTriggers(triggerContext(detail, chatId, stored,),);
        state.pendingTrigger = template ? { templateId: template.id, chatId, } : null;
      }

      saveLastLocation(chatId, detail.locationId,);
    }
  }

  sceneEl.style.transition = "opacity 280ms ease";
  sceneEl.style.opacity = "0";
  globalThis.setTimeout(() => {
    if (!sceneEl.isConnected) {
      return;
    }

    sceneEl.style.opacity = "1";
    globalThis.setTimeout(() => {
      if (sceneEl.isConnected) { sceneEl.style.transition = ""; }
    }, 300,);
  }, 260,);
}
