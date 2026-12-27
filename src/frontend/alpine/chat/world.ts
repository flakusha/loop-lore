// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../../utils";
import { apiFetch, } from "../htmx";
import { t, } from "../i18n";
import { getLogger, } from "../logger";
import type { ChatState, } from "../types";

const g = globalThis as Record<string, unknown>;

/** Chat-only world channels sidebar tree. */
export const chatWorld: Partial<ChatState> & ThisType<ChatState> = {
  /** Load chat-only worlds and their grouped channels for the sidebar tree. */
  /**
   * @returns {Promise<void>}
   */
  async loadWorldChannels() {
    if (this._worldsLoading) { return; }
    this._worldsLoading = true;
    try {
      const res = await apiFetch("/api/v1/worlds?pageSize=50",);
      if (!res.ok) { return; }
      const body = await safeResponseJson(res,) as Record<string, any>;
      if (body === null) {
        throw new Error("Malformed JSON response",);
      }

      const rows = (body.data || []) as { id: string; name: string; kind?: string }[];
      const worlds: { id: string; name: string }[] = [];
      for (const w of rows) {
        if (w.kind === "chat") {
          worlds.push({ id: w.id, name: w.name, },);
        }
      }

      this._worlds = worlds;
      for (const w of this._worlds) {
        await this.loadWorldChats(w.id,);
      }
    } catch {
      /* ignore — chat list still works without the tree */
    } finally {
      this._worldsLoading = false;
    }
  },

  /**
   * Load one world's channel chats via the grouped endpoint.
   * @param worldId
   */
  async loadWorldChats(worldId: string,) {
    try {
      const res = await apiFetch(`/api/v1/worlds/${worldId}/chats`,);
      if (!res.ok) { return; }
      const body = await safeResponseJson(res,) as Record<string, any>;
      if (body === null) {
        throw new Error("Malformed JSON response",);
      }

      this._worldChats = { ...this._worldChats, [worldId]: body.data || [], };
    } catch {
      this._worldChats = { ...this._worldChats, [worldId]: [], };
    }
  },

  /**
   * @param {string} worldId
   * @returns {void}
   */
  toggleWorld(worldId: string,) {
    this._worldExpanded = { ...this._worldExpanded, [worldId]: !this._worldExpanded[worldId], };
    if (this._worldExpanded[worldId] && !this._worldChats[worldId]) {
      this.loadWorldChats(worldId,);
    }
  },

  /**
   * @param {string} chatId
   * @returns {Promise<void>}
   */
  async selectChat(chatId: string,) {
    // Reentrancy guard: overlapping selectChat calls interleave their loads and
    // interleave last-writer-wins writes → mixed-chat state.
    if (this._selectingChat) { return; }
    if (this.isGenerating) {
      this.$dispatch("show-toast", {
        type: "warning",
        message: t("toasts.completeGenerationFirst",),
      },);

      return;
    }

    // Snapshot the outgoing composer's text before the swap so each chat
    // keeps its own draft.
    this.flushComposerDraft();
    this._selectingChat = true;
    try {
      await this._selectChatInner(chatId,);
    } finally {
      this._selectingChat = false;
    }
  },

  /**
   * @param {string} chatId
   * @throws {Error}
   * @throws {Error}
   * @throws {Error}
   * @returns {Promise<void>}
   */
  async _selectChatInner(chatId: string,) {
    this.loadingError = null;
    // Another chat is a fresh surface: drop the zoom the user applied.
    (this as { resetChatZoom?: () => void }).resetChatZoom?.();
    // Remote-media room is per-chat: leave it before the swap and retarget it
    // after, mirroring the per-chat resets below. Guarded — the room panel
    // may be absent (older mounts) or Alpine unavailable (unit tests), and a
    // same-chat reselect must not drop a live room.
    const roomEl = typeof document?.querySelector === "function"
      ? document.querySelector<HTMLElement>('[data-testid="remote-media-room"]',)
      : null;

    const roomAlpine = globalThis.Alpine as unknown as {
      $data?: (el: HTMLElement,) => Record<string, unknown> | undefined;
    } | undefined;

    const roomData = roomEl ? roomAlpine?.$data?.(roomEl,) : undefined;
    if (
      this.activeChat !== null && this.activeChat !== chatId &&
      roomData?.joined === true && typeof roomData.leaveRoom === "function"
    ) {
      (roomData.leaveRoom as () => void).call(roomData,);
    }

    this.activeChat = chatId;
    if (typeof roomData?.initRoom === "function") {
      (roomData.initRoom as (id: string,) => void).call(roomData, chatId,);
    }

    this.restoreComposerDraft();
    getLogger().setBindings({ chatId, },);
    Alpine.store("ui",).hasActiveChat = true;
    // Selecting a chat dismisses the transient side panels so the header
    // actions stay clickable (an open drawer overlaps the header buttons).
    Alpine.store("ui",).showChatList = false;
    Alpine.store("ui",).showGallery = false;
    Alpine.store("ui",).showCharacterInfo = false;
    Alpine.store("ui",).showMusicLinksPanel = false;
    // Reset the music-links panel state so stale rows from the outgoing chat
    // are not shown if the panel is reopened.
    this._musicLinks = [];
    this._musicLinksConfirmDelete = null;
    this._musicLinkError = "";
    // Composers are per-chat (flush/restoreComposerDraft above), so the improve
    // undo stack must not follow the user — Undo in the new chat would write
    // the previous chat's draft into this one.
    this._promptImproveHistory = [];
    const chat = this.chats.find((c: { id: string; name?: string; encryption_level?: string },) => c.id === chatId);
    this.activeChatName = chat?.name || t("chats.untitledChat",);
    // Tier for the key fetch: `encryption_level` rides on the list rows
    // (selectAll), parsed or EMPTY fallback. Unknown/legacy rows gate inside
    // loadChatKey (fetch attempt → graceful clear on non-OK).
    this._activeChatEncryptionLevel = chat?.encryption_level ?? null;
    if (g.Alpine) {
      try {
        Alpine.store("chat",).currentChat = chat || null;
      } catch {
        /* store not ready */
      }
    }

    // Guard against SSR/Node test environments where `document` may lack querySelector.
    if (typeof document?.querySelector === "function") {
      const titleEl = document.querySelector<HTMLElement>("#page-title",);
      if (titleEl) { titleEl.textContent = this.activeChatName; }
    }

    history.replaceState(null, "", `/views/chat?chatid=${chatId}`,);
    this.currentPage = 1;
    this.hasMoreMessages = true;
    this.loadingOlder = false;
    // Location-scoped features: reset per-chat state BEFORE loading so the
    // fresh rows fetched below are not wiped by a post-load reset.
    this._sections = [];
    this._activeSectionId = null;
    this._background = null;
    this._locations = [];
    this._locationStates = [];
    this._selectedLocationId = "";
    this._chatWorldId = null;
    this._chatCurrentLocationId = null;
    this._chatRecentLocationChanged = false;
    this._locationJoinableChats = [];
    // Composer writability is per-chat: drop the outgoing chat's membership
    // signals here so `canWriteToChat` reads false (composer disabled) while
    // the fresh participants/owners fetches below are in flight, and a slow
    // or denied fetch never leaves the previous chat's members writable.
    this._participants = [];
    this._chatParticipants = [];
    this._owners = [];
    // The NSFW panel is per-chat too: clear the outgoing chat's values here so
    // they are never shown under the newly selected chat (the panel load below
    // runs last and may never run if an earlier load rejects).
    this._nsfwIntimacy = null;
    this._nsfwBody = null;
    this._nsfwUnavailable = false;
    const selectReload = await Promise.allSettled([
      this.loadMessages(),
      this.loadSections(),
      this.loadBackground(),
      this.loadGalleryAssets(),
      this.loadCharacterInfo(),
      this.loadMood(),
      this.loadLocations(),
    ],);

    if (selectReload.some((r,) => r.status === "rejected")) { throw new Error("select chat reload failed",); }
    // Independent post-load fetches — run concurrently (allSettled preserves
    // the throw-on-rejection contract of the sequential version).
    // The palette reload re-fetches with ?chatId so role-gated entries filter
    // to this chat's participant role (display-only; dispatch still enforces).
    // Optional-chained: unit-test contexts stub only the loads they exercise.
    const postLoad = await Promise.allSettled([
      this.markChatAsRead(chatId,),
      this.loadChatKey(chatId, this._activeChatEncryptionLevel,),
      this.loadImpersonationState(),
      this._loadCommandList?.() ?? Promise.resolve(),
      this.loadPendingMessage?.(chatId,),
      // Refresh the owners set for `canWriteToChat` (membership mirror);
      // optional-chained like the other post-loads (unit-test stubs).
      this.loadChatOwners?.() ?? Promise.resolve(),
    ],);

    if (postLoad.some((r,) => r.status === "rejected")) { throw new Error("select chat post-load failed",); }
    // Quick-reply buttons + startup-triggered automation for this chat.
    this.loadQuickReplies();
    await this.fireStartupQuickReplies();
    // Proactive messaging scheduler — poll for due character-initiated messages.
    this.startProactiveScheduler();
    // BUG-c3e407b: participants are needed in direct chats too — the memory
    // panel resolves the character actor from _chatParticipants. Only the
    // group-only loads (turn order, addable actors) stay gated on isGroupChat.
    if (this.isGroupChat) {
      // Participant/turn-order/actor loads are independent — overlap them.
      const groupLoad = await Promise.allSettled([
        this.loadParticipants(),
        this.loadTurnOrder(),
        this.loadAvailableActors(),
      ],);

      if (groupLoad.some((r,) => r.status === "rejected")) { throw new Error("group chat load failed",); }
    } else {
      const directLoad = await Promise.allSettled([this.loadParticipants(),],);
      if (directLoad.some((r,) => r.status === "rejected")) { throw new Error("chat participant load failed",); }
    }

    // NSFW panel loads AFTER participants so the intimacy pair targets can be
    // resolved to display names. It never rejects (denied → hidden).
    await this.loadNsfwPanel();
    // Body state (health / conditions / arousal) reuses the same resolved
    // chat character; it also never rejects (denied sections render empty).
    await this.loadBodyState();
    // Private-space venue suitability for the chat's current location; like
    // the loaders above it never rejects (denied/failed hides the section).
    // Optional-chained: unit-test contexts stub only the loads they exercise.
    await this.loadPrivateSpace?.();
  },

  /**
   * @returns {string | null}
   */
  getChatId() {
    return this.activeChat;
  },
};
