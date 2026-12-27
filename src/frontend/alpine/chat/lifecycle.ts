// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { safeResponseJson, } from "../../../utils";
import { ChatListResponse, } from "../../../validation/schemas/responses";
import { readLocal, } from "../../storage";
import { destroyVnRenderer, } from "../../vn";
import { getChatCapabilities, } from "../chat-capabilities";
import { DEFAULT_QUICK_EMOJIS, } from "../chat-utils/emoji";
import { isNsfwBlurPrefOn, } from "../chat-utils/nsfw-blur";
import { destroyGameCanvasRoots, } from "../game-canvas";
import { apiFetch, } from "../htmx";
import { t, } from "../i18n";
import { log, } from "../logger";
import { focusMessageById, } from "../message-search";
import type { ChatState, } from "../types";
import { parseOr, } from "../validation";

const EMPTY_CHAT_PAGE = {
  data: [],
  pagination: { total: 0, page: 1, pageSize: 200, totalPages: 0, },
};

/** Chat page lifecycle + core list/user loading. */
export const chatLifecycle: Partial<ChatState> & ThisType<ChatState> = {
  /**
   * @returns {Promise<void>}
   */
  async init() {
    // Ensure generation state is clean on fresh mount (prevents stale
    // isGenerating stuck after htmx morph re-initialization)
    this.isGenerating = false;
    this.isContinuing = false;
    this.activeAttemptId = null;
    this.continuingMessageId = null;
    this._isScrolledUp = false;
    this._contextMenu = { visible: false, messageId: null, x: 0, y: 0, };
    this._flagDialog = { open: false, contentType: "message", contentId: null, chatId: null, };
    this._flagReason = "";
    this._flagOther = "";
    this._flagBusy = false;
    this._reactionPicker = { visible: false, messageId: "", x: 0, y: 0, };
    this._stylePicker = { visible: false, messageId: null, x: 0, y: 0, };
    this._initImage = { assetId: null, filename: "", uploading: false, error: "", };
    this._reactionActiveIndex = 0;
    // Defensive defaults for the `$store.chat` payload — templates may read
    // `$store.chat.children` / `$store.chat.visibility` before initAlpineStores
    // has wired the store, or before a fetched payload populates it. Without
    // these guards Alpine throws "Cannot read properties of undefined
    // (reading 'children')" / "... of null (reading 'visibility')", aborting
    // the chat-view mount and leaving #chat-list unrendered — see
    // BUG-alpine-init-crash-chat-view-store-undefined.
    const chatStore = Alpine.store("chat",) as Record<string, unknown> | undefined;
    if (chatStore) {
      if (!Array.isArray(chatStore.children,)) { chatStore.children = []; }
      if (typeof chatStore.visibility !== "string" || chatStore.visibility === "") {
        chatStore.visibility = "visible";
      }
    }

    this._quickEmojis = [...DEFAULT_QUICK_EMOJIS,];

    // Force-reset panel visibility on every mount (belt-and-suspenders
    // against stale store state from a previous component instance).
    const uiStore = Alpine.store("ui",);
    if (uiStore) {
      uiStore.showGallery = false;
      uiStore.showChatList = false;
      uiStore.showCharacterInfo = false;
      uiStore.showMemoryPanel = false;
    }

    const storedDetail = readLocal("chat-detail-level",);
    if (storedDetail === "Basic" || storedDetail === "Detailed") {
      this.detailLevel = storedDetail;
    }

    // Tables-as-cards preference (default OFF): read the mirror written by
    // the settings save path, matching the detailLevel boot read above.
    this.tablesAsCards = readLocal("chat-tables-as-cards",) === "1";

    // NSFW blur preference (default OFF): read the mirror written by the
    // settings save path. Re-read per mount so a settings change followed by
    // a chat re-mount is honored without cross-component wiring.
    this.nsfwBlurEnabled = isNsfwBlurPrefOn();

    this._storageHandler = (e: StorageEvent,) => {
      if (e.key === "chat-tables-as-cards") {
        this.tablesAsCards = e.newValue === "1";
        return;
      }

      if (e.key !== "chat-detail-level" || !e.newValue) { return; }
      if (["Immersion", "Basic", "Detailed",].includes(e.newValue,)) {
        this.detailLevel = e.newValue as "Immersion" | "Basic" | "Detailed";
      }
    };

    addEventListener("storage", this._storageHandler,);
    // Wire the `show-seen-popover` listener (populates _seenPopoverOpen /
    // _seenPopoverX / _seenPopoverY / _seenPopoverViewers on dispatch).
    // BUG-alpine-init-hydration: previously uncalled, leaving those fields
    // undefined and triggering ReferenceError when templates read them.
    // The seen submodule is merged via `inline-state` defaults but its
    // method isn't spread into the chatState factory, so guard the call.
    (this as { initSeenPopover?: () => void }).initSeenPopover?.();
    this.restoreChatFilters();
    // chatLifecycle is spread last, so it shadows commandPalette.init() — call
    // the loader explicitly or the assistant palette and slash autocomplete
    // render from an empty _commandList.
    // Panel handlers must be installed even when a load below throws
    // (N15) — wrap the awaited section in try/finally so a failed init
    // never leaves the chat view without its toggle handlers.
    try {
      await this._loadCommandList();
      await this.loadChats();
      this._startFireAndForgetLoaders();
      await this._loadChatFromUrl();
    } finally {
      this.registerPanelHandlers();
      // Touch gestures (Phase 2) attach to the live #message-list node —
      // installed even when a load above throws (same N15 rationale as the
      // panel handlers). Optional call: lifecycle tests drive init() with a
      // bare ctx that does not carry the gesture submodule.
      (this as { setupTouchGestures?: () => void }).setupTouchGestures?.();
      // Keynav consumers (j/k scroll, [ / ] chat switching) live only while
      // the chat page is mounted — destroy() drops them again. Optional call
      // for the same reason as the gesture submodule.
      (this as { setupKeynav?: () => void }).setupKeynav?.();
    }
  },

  /**
   * Kick off the three fire-and-forget loaders, each with its own .catch so a
   * rejection surfaces on the console instead of an unhandled rejection (N17).
   * @returns {void}
   */
  _startFireAndForgetLoaders(): void {
    this.loadWorldChannels().catch((e: Error,) => log.error("loadWorldChannels failed", e,));
    this.loadJoinableChats().catch((e: Error,) => log.error("loadJoinableChats failed", e,));
    this.loadUserInfo().catch((e: Error,) => log.error("loadUserInfo failed", e,));
    // Prewarm the served attachment limits (composer/GIF-picker pre-checks);
    // getChatCapabilities never rejects and falls back to null.
    void getChatCapabilities();
  },

  /**
   * Select the chat named in ?chatid= (redirecting away when it no longer
   * exists) and optionally open its settings panel.
   * @returns {Promise<void>}
   */
  async _loadChatFromUrl(): Promise<void> {
    const params = new URLSearchParams(location.search,);
    const chatId = params.get("chatid",);
    if (!chatId) { return; }

    // Captured before selectChat: the chat swap rewrites the URL to
    // /views/chat?chatid=<id> (world.ts), dropping this one-shot anchor.
    const focusMessage = params.get("focusMessage",) ?? "";

    const chatExists = this.chats.some((c: { id: string },) => c.id === chatId);
    if (!chatExists) {
      // Chat was deleted or doesn't exist — redirect to chat view without chatid
      globalThis.location.assign("/views/chat",);
      return;
    }

    await this.selectChat(chatId,);
    // selectChat may no-op (generation in flight); only focus when it
    // actually selected this chat. The tick boundary guarantees the initial
    // page has rendered before the bounded load-older walk starts.
    // Unknown/stale ids degrade inside focusMessageById to a plain chat open.
    if (focusMessage && this.activeChat === chatId) {
      await this.$nextTick?.();
      await focusMessageById(this, focusMessage,);
    }

    if (params.get("openSettings",)) {
      await this.openChatSettings();
    }
  },

  /**
   * @returns {void}
   */
  destroy() {
    this.unregisterPanelHandlers();
    // Detach touch-gesture listeners from the element captured at setup —
    // the live #message-list node may already have been replaced by an htmx
    // swap; teardown drops the cleanups captured then (no leaked listeners).
    (this as { teardownTouchGestures?: () => void }).teardownTouchGestures?.();
    // Drop the chat-page keynav consumers — they must not survive the page.
    (this as { teardownKeynav?: () => void }).teardownKeynav?.();
    // Alpine injects $el on the chat scope; fall back to the document root.
    const chatThis = this as unknown as { $el?: HTMLElement };
    destroyGameCanvasRoots(chatThis.$el ?? globalThis.document,);
    destroyVnRenderer();

    this._cleanupSSE?.();
    this.stopProactiveScheduler();
    this.stopSeenPolling();
    this._seenPopoverController?.abort();
    this._seenPopoverController = undefined;

    if (this._storageHandler) {
      removeEventListener("storage", this._storageHandler,);
    }

    if (this.scrollObserver) {
      this.scrollObserver.disconnect();
      this.scrollObserver = null;
    }

    if (this._scrollHandler) {
      // Detach from the element captured at setup time — the live
      // #message-list node may have been replaced by an htmx swap, so a fresh
      // querySelector here would miss the node that still holds the listener.
      this._scrollEl?.removeEventListener("scroll", this._scrollHandler,);
      this._scrollEl = null;
      this._scrollHandler = null;
    }

    if (globalThis.Alpine) {
      const uiStore = Alpine.store("ui",);
      if (uiStore) {
        uiStore.showChatList = false;
        uiStore.showGallery = false;
        uiStore.showCharacterInfo = false;
        uiStore.showChatSettings = false;
        uiStore.hasActiveChat = false;
      }
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async loadUserInfo() {
    try {
      const res = await apiFetch("/api/v1/auth/me",);
      if (res.ok) {
        const user = await safeResponseJson(res,) as any;
        if (user === null) { throw new Error("Malformed JSON response",); }
        this.userId = typeof user.id === "string" ? user.id : "";
        this.userDisplayName = user.display_name || user.username || t("common.user",);
        this.userRole = user.role || "solo";
        // Sync role to UI store so cross-component consumers (e.g. command
        // buttons toolbar) can filter GM-only actions.
        Alpine.store("ui",).userRole = this.userRole;
      }
    } catch {
      // Silent
    }
  },

  /**
   * @returns {Promise<void>}
   */
  async loadChats() {
    try {
      const res = await apiFetch(`/api/v1/chats?${this._filterParams?.() ?? "pageSize=200"}`,);
      if (!res.ok) {
        this.$dispatch("show-toast", { type: "error", message: t("toasts.failedLoadChats",), },);
        return;
      }

      const page = parseOr(ChatListResponse, await safeResponseJson(res,), EMPTY_CHAT_PAGE,);
      this.chats = page.data;
    } catch {
      this.$dispatch("show-toast", { type: "error", message: t("toasts.failedLoadChats",), },);
    }
  },
};
