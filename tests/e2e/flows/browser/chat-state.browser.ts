// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Browser E2E: Alpine State Contract
 *
 * Pins the chatState() component and ui-store shapes so additions and typos
 * fail loudly. Reads component-local state at runtime (post-init, pre-chat)
 * and asserts declared defaults from src/frontend/alpine/chat/bootstrap.ts
 * and src/frontend/stores/ui-store.ts.
 */

import { afterAll, beforeAll, describe, expect, test, } from "bun:test";
import { type BrowserTestContext, createBrowserTest, } from "../../helpers/browser-server";
import {
  getAlpineData,
  getAlpineStore,
  trackPageErrors,
  waitForAlpineReady,
} from "../../helpers/htmx-alpine";

describe("Alpine state contract E2E", () => {
  let ctx: BrowserTestContext;

  beforeAll(async () => {
    ctx = await createBrowserTest();
  }, 90_000,);

  afterAll(async () => {
    await ctx?.close();
  },);

  test("chatState() exposes the declared defaults before a chat is selected", async () => {
    const page = await ctx.openPage();
    // /api/v1/telemetry/event returns 403 for solo (not an admin) — benign
    // telemetry noise. The console message text is just the generic
    // "Failed to load resource ... 403" without the URL, so allowlist on that.
    const errors = trackPageErrors(page, { allowlist: [/Failed to load resource.*403/,], },);
    try {
      await page.goto(`${ctx.url}/views/chat`, { waitUntil: "domcontentloaded", timeout: 30_000, },);
      await waitForAlpineReady(page,);

      // The contract is the declared initial shape (bootstrap.ts lines 51-274),
      // not the post-load state — loadChats() is async and races the read.
      const state = await getAlpineData<Record<string, unknown>>(page, "[x-data='chatState()']",);

      // Core flags.
      expect(state.isGenerating,).toBe(false,);
      expect(state.isContinuing,).toBe(false,);
      expect(state.activeChat,).toBeNull();
      // messages is empty until a chat is selected.
      expect(state.messages,).toEqual([],);
      // chats starts as [] per the source; loadChats() populates it async.
      expect(Array.isArray(state.chats,),).toBe(true,);
      expect(state.loadingMessages,).toBe(false,);
      expect(state.loadingError,).toBeNull();
      expect(state.hasMoreMessages,).toBe(true,);
      expect(state.currentPage,).toBe(1,);
      expect(state.totalPages,).toBe(1,);
      expect(state.detailLevel,).toBe("Immersion",);
      expect(state.impersonationActive,).toBe(false,);
      expect(state.currentCharacter,).toBeNull();

      // groupedMessages getter must be a live getter (it recomputes), exposed
      // as an array that reflects messages.
      expect(Array.isArray(state.groupedMessages,),).toBe(true,);

      // chat-keys module state (src/frontend/alpine/chat-keys.ts).
      expect(state._chatKey,).toBeNull();
      expect(state._encryptionEnabled,).toBe(false,);
      expect(state._keyId,).toBeNull();
      expect(state._activeChatEncryptionLevel,).toBeNull();

      // chat-settings module state (src/frontend/alpine/chat-settings.ts:42-51).
      expect(state._vnEnabled,).toBe(false,);
      expect(state._vnLayout,).toBe("overlay",);
      expect(state._vnTypewriter,).toBe(true,);
      expect(state._vnTypewriterSpeed,).toBe(30,);
      expect(state._vnTransition,).toBe("fade",);
      expect(state._vnAutoAdvance,).toBe(false,);
      expect(state._imageScaling,).toBe("auto",);
      expect(state._autoAdvanceDelay,).toBe(5,);
      expect(state._dialogueBoxOpacity,).toBe(0.75,);

      // message-search module state (src/frontend/alpine/message-search.ts:30-34).
      expect(state._msgSearchQuery,).toBe("",);
      expect(state._msgSearchMatches,).toEqual([],);
      expect(state._msgSearchTotal,).toBe(0,);
      expect(state._msgSearchIndex,).toBe(0,);
      expect(state._msgSearchLoading,).toBe(false,);

      // inline-state module state (src/frontend/alpine/chat/inline-state.ts:134).
      expect(state._searchResults,).toEqual([],);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);

  test("ui store exposes the declared default toggles", async () => {
    const page = await ctx.openPage();
    const errors = trackPageErrors(page,);
    try {
      await page.goto(`${ctx.url}/views/chat`, { waitUntil: "domcontentloaded", timeout: 30_000, },);
      await waitForAlpineReady(page,);

      const ui = await getAlpineStore<Record<string, unknown>>(page, "ui",);
      // src/frontend/stores/ui-store.ts.
      expect(ui.showChatList,).toBe(false,);
      expect(ui.showGallery,).toBe(false,);
      expect(ui.showCharacterInfo,).toBe(false,);
      expect(ui.showMemoryPanel,).toBe(false,);
      expect(ui.showSectionsPanel,).toBe(false,);
      expect(ui.showBackgroundPanel,).toBe(false,);
      expect(ui.showLocationPanel,).toBe(false,);
      expect(ui.showMusicLinksPanel,).toBe(false,);
      expect(ui.showUploadModal,).toBe(false,);
      expect(ui.showImportForm,).toBe(false,);
      expect(ui.showCreateForm,).toBe(false,);
      expect(ui.showEditModal,).toBe(false,);
      expect(ui.showPreviewModal,).toBe(false,);
      expect(ui.showChatSettings,).toBe(false,);
      expect(ui.showRenameModal,).toBe(false,);
      expect(ui.showPersonaForm,).toBe(false,);
      expect(ui.hasActiveChat,).toBe(false,);
      expect(ui.showGmPanel,).toBe(false,);
      expect(ui.showParticipants,).toBe(false,);
      expect(ui.showGmGuidance,).toBe(false,);
      expect(ui.showQuestLog,).toBe(false,);
      expect(ui.showSideChannels,).toBe(false,);
      expect(ui.gmAssistantTab,).toBe("shadow",);
      expect(Array.isArray(ui.sideChannels,),).toBe(true,);
      expect(ui.newSideChannelName,).toBe("",);
      expect(ui.showBranchMenu,).toBe(false,);
      expect(Array.isArray(ui.branches,),).toBe(true,);
      expect(ui.showTransitionPicker,).toBe(false,);
      expect(ui.transitionDestinationId,).toBe("",);
      expect(Array.isArray(ui.transitionLocations,),).toBe(true,);
      expect(ui.transitionBusy,).toBe(false,);
      expect(ui.showExportMenu,).toBe(false,);
      expect(ui.activePersona,).toBeNull();
      expect(ui.userRole,).toBe("member",);
      expect(ui.banner,).toBe("",);
      expect(ui.ticker,).toBe("",);

      // Exhaustive key-set pin: any key added to or removed from
      // src/frontend/stores/ui-store.ts must update this contract — that is
      // what makes a typo'd `$store.ui.someNewFlag` fail loudly here instead
      // of silently rendering undefined.
      expect(Object.keys(ui,).sort(),).toEqual([
        "activePersona",
        "banner",
        "branches",
        "branchesChatId",
        "branchesLoadingMore",
        "branchesNextCursor",
        "gmAssistantTab",
        "hasActiveChat",
        "mergeModalOpen",
        "mergeSources",
        "newSideChannelName",
        "showBackgroundPanel",
        "showBranchMenu",
        "showCharacterInfo",
        "showChatList",
        "showChatSettings",
        "showCreateForm",
        "showEditModal",
        "showExportMenu",
        "showGallery",
        "showGmGuidance",
        "showGmPanel",
        "showImportForm",
        "showLocationPanel",
        "showMemoryPanel",
        "showMusicLinksPanel",
        "showParticipants",
        "showPersonaForm",
        "showPreviewModal",
        "showQuestLog",
        "showRenameModal",
        "showSectionsPanel",
        "showSideChannels",
        "showTransitionPicker",
        "showUploadModal",
        "sideChannels",
        "ticker",
        "transitionBusy",
        "transitionDestinationId",
        "transitionLocations",
        "userRole",
      ],);
    } finally {
      errors.assert();
      errors.detach();
      await page.close();
    }
  }, 60_000,);
});
