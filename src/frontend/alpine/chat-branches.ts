// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Conversation-branch controls (FEAT-047) — header dropdown (list + switch),
 * fork from the message context menu, per-message fork-point indicator,
 * delete + merge. Backed by the FEAT-046 routes under `/api/v1/chats/:id`.
 *
 * `apiFetch` delegates to `feFetch`, which REJECTS on any non-2xx — so every
 * branch action treats "did not throw" as success and funnels failures into
 * one `show-toast` error dispatch.
 */
import { safeResponseJson, } from "../../utils";
import { uiStore, } from "./chat-branch-merge-helpers";
import { awaitChatStateAction, callChatStateAction, } from "./chat-state-global";
import type { ChatBranchesState, ChatBranchRow, } from "./chat-types/branches-state";
import { apiFetch, } from "./htmx";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import type { ChatState, } from "./types";

/** Envelope the branch routes wrap payloads in: `{ data: … }`. */
interface BranchEnvelope<T,> {
  data?: T;
}

const BRANCH_PAGE_SIZE = 20;

/** Dedupe by id, first occurrence wins (cursor pages may overlap). */
function dedupeBranches(rows: ChatBranchRow[],): ChatBranchRow[] {
  const seen = new Set<string>();
  return rows.filter((r,) => (seen.has(r.id,) ? false : (seen.add(r.id,), true)));
}

/** Clear the panel-local merge selection (branch panel listens on window). */
function resetBranchSelection() {
  try {
    globalThis.dispatchEvent?.(new CustomEvent("branches-reset",),);
  } catch {
    // No window event target (tests/SSR) — nothing to reset.
  }
}

/** i18n keys for the failure / success toast of one branch mutation. */
interface BranchMutationToasts {
  failed: string;
  done: string;
}

/**
 * One branch mutation under the shared toast contract: `apiFetch` REJECTS on
 * every non-2xx, so a resolved request reloads the list and toasts `done`,
 * while a rejection toasts `failed` and stops without reloading.
 * @param state
 * @param call
 * @param toasts
 * @returns {Promise<void>}
 */
async function mutateBranch(
  state: ChatState,
  call: () => Promise<Response>,
  toasts: BranchMutationToasts,
  reload?: () => Promise<void>,
): Promise<void> {
  try {
    await call();
  } catch {
    state.$dispatch?.("show-toast", { type: "error", message: t(toasts.failed,), },); // i18n-dynamic-key
    return;
  }

  await state.loadBranches();
  resetBranchSelection();
  // BUG-324a2c9: a branch switch changes WHICH message chain is displayed,
  // so the message list must be reloaded too (the branch list refresh above
  // only updates the dropdown).
  await reload?.();
  state.$dispatch?.("show-toast", { type: "success", message: t(toasts.done,), },); // i18n-dynamic-key
}

export const chatBranches: Partial<ChatBranchesState> & ThisType<ChatState> = {
  /** @returns {Promise<void>} */
  async loadBranches() {
    // Capture the target chat up front so a rapid selectChat A→B cannot let a
    // slow A response overwrite B's state (out-of-order fetch race).
    const chatId = this.activeChat;
    if (!chatId) { return; }
    const store = uiStore();
    if (store && store.branchesChatId && store.branchesChatId !== chatId) {
      store.branches = [];
      store.branchesNextCursor = null;
      store.branchesLoadingMore = false;
      resetBranchSelection();
    }

    try {
      const res = await apiFetch(`/api/v1/chats/${chatId}/branches?limit=${BRANCH_PAGE_SIZE}`,);
      const body = (await safeResponseJson(res,)) as
        | (BranchEnvelope<{ branches?: ChatBranchRow[]; nextCursor?: string | null }>)
        | null;

      if (body === null) { throw new Error("Malformed JSON response",); }
      if (this.activeChat !== chatId) { return; }
      const s = uiStore();
      if (s) {
        s.branches = dedupeBranches(body.data?.branches ?? [],);
        s.branchesNextCursor = body.data?.nextCursor ?? null;
        s.branchesChatId = chatId;
      }
    } catch {
      if (this.activeChat !== chatId) { return; }
      this.$dispatch?.("show-toast", { type: "error", message: t("branches.failedLoad",), },);
    }
  },

  /** @returns {Promise<void>} */
  async loadMoreBranches() {
    const chatId = this.activeChat;
    const store = uiStore();
    if (!chatId || !store) { return; }
    if (store.branchesChatId !== chatId) {
      await this.loadBranches();
      return;
    }

    const cursor = store.branchesNextCursor as string | null;
    if (!cursor || store.branchesLoadingMore) { return; }
    store.branchesLoadingMore = true;
    try {
      const res = await apiFetch(
        `/api/v1/chats/${chatId}/branches?limit=${BRANCH_PAGE_SIZE}&cursor=${encodeURIComponent(cursor,)}`,
      );

      const body = (await safeResponseJson(res,)) as
        | (BranchEnvelope<{ branches?: ChatBranchRow[]; nextCursor?: string | null }>)
        | null;

      if (body === null) { throw new Error("Malformed JSON response",); }
      if (this.activeChat !== chatId) { return; }
      const s = uiStore();
      if (s) {
        const existing = (s.branches as ChatBranchRow[] | undefined) ?? [];
        s.branches = dedupeBranches([...existing, ...(body.data?.branches ?? []),],);
        s.branchesNextCursor = body.data?.nextCursor ?? null;
      }
    } catch {
      if (this.activeChat !== chatId) { return; }
      this.$dispatch?.("show-toast", { type: "error", message: t("branches.failedLoad",), },);
    } finally {
      const s = uiStore();
      if (s && this.activeChat === chatId) { s.branchesLoadingMore = false; }
    }
  },

  /**
   * @param messageId
   * @returns {number} branches forked at this message (0 hides the indicator)
   */
  branchCountFor(messageId: string,) {
    const branches = (uiStore()?.branches as ChatBranchRow[] | undefined) ?? [];
    return branches.filter((b,) => b.parentMessageId === messageId).length;
  },

  /**
   * @param messageId
   * @param name
   * @returns {Promise<void>}
   */
  async forkFromMessage(messageId: string, name?: string,) {
    const chatId = this.activeChat;
    if (!chatId || !messageId) { return; }
    const typed = name ?? prompt(t("branches.forkPrompt",),);
    if (typed === null) { return; } // user cancelled the prompt
    const label = typed.trim();
    await mutateBranch(
      this,
      () =>
        apiFetch(`/api/v1/chats/${chatId}/fork`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody(label ? { messageId, name: label, } : { messageId, },),
        },),
      { failed: "branches.failedFork", done: "branches.forked", },
    );
  },

  /**
   * @param branchId
   * @returns {Promise<void>}
   */
  async switchBranch(branchId: string,) {
    const store = uiStore();
    if (store) { store.showBranchMenu = false; }
    const chatId = this.activeChat;
    if (!chatId) { return; }
    await mutateBranch(
      this,
      () =>
        apiFetch(`/api/v1/chats/${chatId}/active-branch`, {
          method: "PATCH",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({ branchId, },),
        },),
      { failed: "branches.failedSwitch", done: "branches.switched", },
      () => this.loadMessages?.(),
    );
  },

  /**
   * @param branchId
   * @returns {Promise<void>}
   */
  async deleteBranch(branchId: string,) {
    const chatId = this.activeChat;
    if (!chatId || !branchId) { return; }
    await mutateBranch(
      this,
      () => apiFetch(`/api/v1/chats/${chatId}/branches/${branchId}`, { method: "DELETE", },),
      { failed: "branches.failedDelete", done: "branches.deleted", },
    );
  },

  /**
   * @param branchId
   * @returns {Promise<void>}
   */
  async mergeBranch(branchId: string,) {
    const chatId = this.activeChat;
    if (!chatId || !branchId) { return; }
    await mutateBranch(
      this,
      () =>
        apiFetch(`/api/v1/chats/${chatId}/branches/${branchId}/merge`, {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({},),
        },),
      { failed: "branches.failedMerge", done: "branches.merged", },
    );
  },

  /** @returns {void} */
  toggleBranches() {
    const store = uiStore();
    if (!store) { return; }
    store.showBranchMenu = !store.showBranchMenu;
    if (store.showBranchMenu) { this.loadBranches(); }
  },
};

// Expose global helpers for the chat-header branches button (the header
// lives outside the chatState x-data scope). Mirrors chat-side-channels.ts.
const g = globalThis as Record<string, unknown>;
g.loadBranches = async function() {
  await awaitChatStateAction("loadBranches",);
};

g.loadMoreBranches = async function() {
  await awaitChatStateAction("loadMoreBranches",);
};

g.toggleBranches = function() {
  callChatStateAction("toggleBranches",);
};

g.switchBranch = async function(branchId: string,) {
  await awaitChatStateAction("switchBranch", branchId,);
};

g.deleteBranch = async function(branchId: string,) {
  await awaitChatStateAction("deleteBranch", branchId,);
};

g.mergeBranch = async function(branchId: string,) {
  await awaitChatStateAction("mergeBranch", branchId,);
};

g.forkFromMessage = async function(messageId: string, name?: string,) {
  await awaitChatStateAction("forkFromMessage", messageId, name,);
};

g.branchCountFor = function(messageId: string,) {
  return callChatStateAction<number>("branchCountFor", messageId,);
};
