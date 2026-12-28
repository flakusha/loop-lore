// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 283
import { safeResponseJson, } from "../../utils";
import { MessageListResponse, } from "../../validation/schemas/responses";
import { autoResize as autoResizeImpl, } from "./auto-resize";
import { chatDraftMethods, } from "./chat-drafts";
import { chatLinkPreviewMethods, } from "./chat-link-previews";
import { chatPollMethods, } from "./chat-polls";
import { chatReactionMethods, } from "./chat-reactions";
import { chatSeenMethods, } from "./chat-seen";
import { chatSendMethods, } from "./chat-send";
import { chatVoiceNoteMethods, } from "./chat-voice-notes";
import { t, } from "./i18n";
import { log as rootLog, } from "./logger";
import { npcMovementMethods, } from "./npc-movement";
import type { ChatState, Message, } from "./types";
import { parseOr, } from "./validation";

const log = rootLog.child({ module: "chat", },);
const EMPTY_MESSAGE_PAGE = {
  data: [],
  pagination: { total: 0, page: 1, pageSize: 50, totalPages: 1, },
};

export const chatMessages: Partial<ChatState> & ThisType<ChatState> = {
  ...chatDraftMethods,
  ...chatSendMethods,
  ...chatSeenMethods,
  ...chatReactionMethods,
  ...chatLinkPreviewMethods,
  ...chatPollMethods,
  ...chatVoiceNoteMethods,
  ...npcMovementMethods,
  /**
   * @returns {Promise<void>}
   */
  async loadMessages() {
    // A reloaded list is a fresh surface: drop the zoom the user applied.
    (this as { resetChatZoom?: () => void }).resetChatZoom?.();
    // Capture the target chat up front so a rapid selectChat A→B cannot let a
    // slow A response overwrite B's state (out-of-order fetch race).
    const chatId = this.activeChat;
    log.info("loadMessages", { chatId, },);
    if (!chatId) { return; }
    // Stop any existing seen-polling timer before re-arming below. Without
    // this, a rapid chat A→B swap would leave A's 5s setInterval running
    // (BUG-bug-chat-seen-stopseenpolling-is-never-called-5s-polling-int);
    // startSeenPolling's `if (this._seenPollTimer) return` guard would then
    // silently no-op the second arming and we'd leak one timer per chat
    // switch. Calling stopSeenPolling up front guarantees a single live
    // timer at any time.
    this.stopSeenPolling();
    this.loadingMessages = true;
    this.loadingError = null;
    this.currentPage = 1;
    this.hasMoreMessages = true;
    this.messages = [];
    this.totalPages = 1;
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/messages?page=1&pageSize=50`,);
      const page = parseOr(MessageListResponse, await safeResponseJson(res,), EMPTY_MESSAGE_PAGE,);
      if (this.activeChat !== chatId) { return; }
      // Wire rows are validated by MessageListResponse; nullable columns decode
      // to `T | null` while the display `Message` type uses optional (`T | undefined`).
      // The validation guarantees shape, so this narrows null→undefined equivalence.
      this.messages = page.data as unknown as Message[];
      this.totalPages = page.pagination.totalPages;
      this.hasMoreMessages = page.pagination.page < page.pagination.totalPages;
    } catch {
      if (this.activeChat !== chatId) { return; }
      this.loadingError = t("toasts.failedLoadMessages",);
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedLoadMessages",), },);
    } finally {
      if (this.activeChat === chatId) { this.loadingMessages = false; }
    }

    if (this.activeChat !== chatId) { return; }
    this.$nextTick?.(() => {
      this.scrollToBottom();
      this.setupInfiniteScroll();
      this.setupScrollDetection();
    },);

    await this.loadAllReactions();
    if (this.activeChat !== chatId) { return; }
    await this.loadChatPolls();
    if (this.activeChat !== chatId) { return; }
    await this.loadMovementEvents();
    if (this.activeChat !== chatId) { return; }
    await this.loadQuickEmojis();
    if (this.activeChat !== chatId) { return; }
    await this.loadAllSeen();
    if (this.activeChat !== chatId) { return; }
    this.startSeenPolling();
    // Keep the budget advisor meter in sync with this chat's context state.
    document.dispatchEvent(
      new CustomEvent("chat-context-refresh", {
        bubbles: true,
        detail: { chatId, },
      },),
    );

    // Keep the VN scene and avatar/bubble spacing in sync with the loaded messages.
    this.updateVnMode?.();
    this.applyAvatarBubbleGap?.();
  },

  /**
   * @returns {Promise<void>}
   */
  async loadOlderMessages(opts?: { preserveScroll?: boolean },) {
    const chatId = this.activeChat;
    log.info("loadOlderMessages", { chatId, page: this.currentPage + 1, },);
    if (this.loadingOlder || !this.hasMoreMessages || !chatId) { return; }
    this.loadingOlder = true;
    const nextPage = this.currentPage + 1;
    const el = this.$refs.messageList;
    const prevScrollHeight = el?.scrollHeight ?? 0;
    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/messages?page=${nextPage}&pageSize=50`,);
      const page = parseOr(MessageListResponse, await safeResponseJson(res,), EMPTY_MESSAGE_PAGE,);
      // Stale-response guard: the user switched chats while this fetch was in flight.
      if (this.activeChat !== chatId) { return; }
      const older = page.data as unknown as Message[];
      if (older.length === 0) {
        this.hasMoreMessages = false;
      } else {
        this.messages = [...older, ...this.messages,];
        this.currentPage = nextPage;
        this.totalPages = page.pagination.totalPages;
        this.hasMoreMessages = this.currentPage < this.totalPages;
      }
    } catch {
      if (this.activeChat !== chatId) { return; }
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.failedLoadOlderMessages",), },);
    } finally {
      if (this.activeChat === chatId) { this.loadingOlder = false; }
    }

    // Search-driven loads pass preserveScroll:false — the caller scrolls to the match itself.
    if (this.activeChat !== chatId) { return; }
    if (opts?.preserveScroll !== false && el && prevScrollHeight > 0) {
      el.scrollTop = el.scrollHeight - prevScrollHeight;
    }
  },

  /**
   * @returns {void}
   */
  setupInfiniteScroll() {
    if (this.scrollObserver) {
      this.scrollObserver?.disconnect();
      this.scrollObserver = null;
    }

    const sentinel = document.querySelector("#scroll-sentinel",);
    if (!sentinel) { return; }
    this.scrollObserver = new IntersectionObserver(
      (entries,) => {
        if (entries[0]?.isIntersecting) {
          this.loadOlderMessages();
        }
      },
      { rootMargin: "100px 0px 0px 0px", },
    );

    this.scrollObserver?.observe(sentinel,);
  },

  /**
   * @returns {void}
   */
  scrollToBottom() {
    const el = document.querySelector("#message-list",);
    if (el) {
      setTimeout(() => {
        el.scrollTop = el.scrollHeight;
      }, 50,);
    }
  },

  /**
   * @returns {void}
   */
  setupScrollDetection() {
    const el = document.querySelector("#message-list",);
    if (!el) { return; }
    // Remember the element the handler is attached to so destroy() can remove
    // it even after htmx swaps replaced the live #message-list node.
    this._scrollEl = el;
    this._isScrolledUp = false;
    this._scrollHandler = () => {
      const threshold = 100;
      const atBottom = el.scrollHeight - el.scrollTop - el.clientHeight < threshold;
      this._isScrolledUp = !atBottom;
    };

    el.addEventListener("scroll", this._scrollHandler, { passive: true, },);
  },

  /**
   * @returns {void}
   */
  scrollToBottomSmooth() {
    const el = document.querySelector("#message-list",);
    if (el) {
      el.scrollTo({ top: el.scrollHeight, behavior: "smooth", },);
      this._isScrolledUp = false;
    }
  },

  /**
   * @param {HTMLTextAreaElement} el
   * @returns {void}
   */
  autoResize(el: HTMLTextAreaElement,) {
    autoResizeImpl(el,);
  },
};
