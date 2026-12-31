// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 255

/**
 * Chat message send logic — optimistic temp message, client-side encryption,
 * attachment payload, and the POST to /api/v1/chats/:id/messages.
 *
 * Extracted from chat-messages.ts; methods are merged into the chatMessages
 * object at call time, so `this` still resolves to the full ChatState.
 *
 * Frontend slash routing (`interceptSlashSend`): `/continue`, `/branch`,
 * `/retry` resume prior assistant state through the existing
 * variant/branch actions instead of sending a chat message; unknown `/...`
 * names toast (with a did-you-mean hint when close) and never send.
 */

import { ErrorCode, } from "../../api/error-codes";
import { safeResponseJson, } from "../../utils";
import { type ApiError, decodeApiError, } from "../api/fetch-client";
import { browserCompressThenEncrypt, browserRandomUUIDv7, } from "../browser";
import { drainOutbox, isOffline, } from "../stores/connection";
import { isVnDecisionPending, } from "../vn/pending-decision";
import { requireActiveChat, } from "./chat-guards";
import { keepFailedSendQueued, queueOfflineSend, } from "./chat-send-offline";
import { interceptSlashSend, } from "./chat-slash";
import { rememberComposerText, } from "./composer-history";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import { log as rootLog, } from "./logger";
import type { ChatState, } from "./types";

const log = rootLog.child({ module: "chat", },);

/** Counter prefix marker for optimistic temp ids; the full id embeds a UUIDv7. */
const TEMP_PREFIX = "tmp-";

/**
 * The scene a 409 VN-conflict body names, when it names one.
 * @param details - the decoded error details payload
 * @returns the scene index, or undefined when the body carries none
 */
function sceneIndexOf(details: unknown,): number | undefined {
  const value = (details as { sceneIndex?: unknown } | null)?.sceneIndex;
  return typeof value === "number" && Number.isInteger(value,) ? value : undefined;
}

/**
 * Build request body for sendMessage (handles encryption + attachments).
 * @param ctx
 * @param text
 * @param msgs
 * @param pendingAssets
 */
async function buildSendBody(
  ctx: ChatState,
  text: string,
  msgs: Array<{ id: string }>,
  pendingAssets: Array<{ assetId: string }>,
) {
  const body: Record<string, unknown> = {};
  if (text) {
    if (ctx._encryptionEnabled && ctx._chatKey && ctx._keyId) {
      body.content = await browserCompressThenEncrypt(text, ctx._chatKey, ctx._keyId,);
      log.debug("Message encrypted client-side before send",);
    } else {
      body.content = text;
    }
  }

  const lastMsg = msgs.findLast((m,) => !m.id.startsWith(TEMP_PREFIX,));
  if (lastMsg) { body.parentId = lastMsg.id; }
  if (pendingAssets.length > 0) {
    body.attachments = Array.from(pendingAssets, (a, i,) => ({
      assetId: a.assetId,
      order: i,
      label: "message-attachment",
    }),);
  }

  return body;
}

/**
 * Remove one optimistic temp message after its send failed.
 *
 * Scoped to the exact temp id so a failure does not strip temp messages
 * belonging to concurrent optimistic sends.
 * @param ctx
 * @param tempId
 */
function removeTempMessage(ctx: ChatState, tempId: string,) {
  ctx.messages = ctx.messages.filter((m,) => m.id !== tempId);
}

export const chatSendMethods: Partial<ChatState> & ThisType<ChatState> = {
  /**
   * Frontend slash router: `/continue` resumes the last assistant message.
   *
   * The routing table itself lives in chat-slash.ts (per-file size gate);
   * `this` is passed as the ctx so the merged ChatState surface is unchanged.
   * @param {string} text
   * @param {HTMLTextAreaElement} input
   * @returns {Promise<boolean>} true when intercepted (do not send).
   */
  interceptSlashSend(text: string, input: HTMLTextAreaElement,): Promise<boolean> {
    return interceptSlashSend(this, text, input,);
  },

  async sendMessage() {
    log.info("sendMessage", { chatId: this.activeChat, },);
    const input = this.$refs.messageInput as HTMLTextAreaElement;
    const text = input.value.trim() ?? "";
    const pendingAssets = this.pendingAssets ?? [];
    if (!text && pendingAssets.length === 0) { return; }
    // The writability check mirrors the write-route membership gate: a
    // non-member viewer on a public chat must not reach the API (it 404s).
    // The composer button is disabled, but the form can still be submitted
    // (Enter key, mobile forward) — silent hard guard, like the others.
    if (!requireActiveChat(this,) || !this.canWriteToChat) { return; }

    // Frontend-only slash interception (chat + group share this send path).
    // (TASK-slash-commands-chat-group-assistant; see interceptSlashSend.)
    if (text.startsWith("/",) && pendingAssets.length === 0 && typeof this.interceptSlashSend === "function") {
      const handled = await this.interceptSlashSend(text, input,);
      if (handled) { return; }
    }

    // VN decision gate (client side). The server is authoritative —
    // enforceVnDecisionGate 409s regardless of what happens here. This exists
    // only so the player does not see a message optimistically appear and then
    // roll back: the push below happens at ~188 and the input clears at ~197,
    // both BEFORE the POST.
    //
    // Placed AFTER slash interception so /continue, /retry and /branch keep
    // working while a decision is pending — the gate blocks free send, not the
    // command surface.
    //
    // _autoFired sends are exempt, but NOT because gating them would deadlock:
    // `_consecutiveAutoFires` only increments inside the `res.ok` branch, so a
    // refused auto-send simply does not advance the counter and there is no
    // re-fire to starve — the loop would just pause until a human resolves the
    // decision. The exemption is about noise: an automated burst that cannot
    // answer a card would raise one warning toast per message. The server gate
    // does not exempt them — they are still rejected with a 409 there, and
    // `restoreInput()` puts the composed text back.
    if (!this._autoFired && isVnDecisionPending()) {
      this.$dispatch?.("show-toast", {
        type: "warning",
        message: t("toasts.vnDecisionPending",),
      },);

      return;
    }

    // A human-initiated send resets the automated-fire consecutive counter.
    if (!this._autoFired) {
      this._consecutiveAutoFires = 0;
    }

    // Unique id per optimistic send so rollback can target exactly this message.
    // UUIDv7 gives chronological ordering without a per-load counter; the
    // `tmp-` prefix flags the row as an optimistic placeholder (consumed
    // by `findLast` above to pick the real parent). `getRandomValues` works
    // in insecure contexts (plain-http LAN), unlike `crypto.randomUUID`.
    const tempId = `${TEMP_PREFIX}${browserRandomUUIDv7()}`;
    const msgs = this.messages;
    msgs.push({
      id: tempId,
      role: "user",
      content: text || "(attached media)",
      created_at: new Date().toISOString(),
    },);

    // Optimistic clear — restored below when the send fails so typed text is
    // never lost (BUG-chat-input-fills-up-but-send-is-impossible).
    input.value = "";
    this.autoResize(input,);

    // Slash commands and the VN gate return above; a failed send still
    // restores the input via restoreInput().
    rememberComposerText(this, text,);

    const restoreInput = () => {
      // Only when the user has not started typing a new message meanwhile.
      if (input.value === "") {
        input.value = text;
        this.autoResize(input,);
      }
    };

    this.$nextTick?.(() => this.scrollToBottom());

    // One key per send, shared by header + body: the server's header cache
    // (10s window) and the DB unique index (migration 045) then coalesce the
    // same logical turn instead of minting independent keys per layer.
    const idempotencyKey = browserRandomUUIDv7();
    // The exact serialized body of the LAST post attempt. The offline gate
    // enqueues these bytes so a drained replay is identical to the original
    // send (encryption included) and the intake idempotency coalesces it.
    let sentBody: string | null = null;
    const buildBody = async (): Promise<string> => {
      const body = await buildSendBody(this, text, msgs, pendingAssets,);
      body.idempotencyKey = idempotencyKey;
      return jsonBody(body,);
    };

    const postMessage = async () => {
      const serialized = await buildBody();
      sentBody = serialized;

      return await apiFetch(
        `/api/v1/chats/${this.activeChat}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: serialized,
          idempotencyKey,
          allowNon2xx: true,
        } as Parameters<typeof apiFetch>[1],
      );
    };

    // Offline gate (slices 2-3): the browser reports no network, so the POST
    // would only burn safeFetch's 30s timeout. Queue the send (FIFO, same
    // idempotency key) and keep the optimistic row marked `queued`.
    if (isOffline()) {
      if (await queueOfflineSend(this, tempId, idempotencyKey, buildBody,)) { return; }
      removeTempMessage(this, tempId,);
      restoreInput();
      this.flushComposerDraft();
      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkError",), },);
      return;
    }

    this.isGenerating = true;
    try {
      let res = await postMessage();
      let failure: ApiError | null = null;
      if (!res.ok) {
        const parsedJson: unknown = await safeResponseJson(res,);
        if (parsedJson === null) { throw new Error("Malformed JSON response",); }
        failure = decodeApiError(parsedJson, res.status,) ?? null;

        // A stale chat key is recoverable ONCE: the chat key was rotated when
        // a participant left, so the cached key id is no longer live for this
        // chat. Refetch the key and REBUILD the body from the plaintext — the
        // ciphertext is bound to the old raw key, so re-sending the same bytes
        // would store a message nobody can decrypt. A refetch that yields no
        // key is not retried: posting the plaintext would silently downgrade
        // the chat to an unencrypted send.
        if (failure?.error_code === ErrorCode.StaleChatKey && this._encryptionEnabled) {
          await this.loadChatKey(this.activeChat, this._activeChatEncryptionLevel,);
          if (this._encryptionEnabled && this._chatKey && this._keyId) {
            res = await postMessage();
            if (res.ok) {
              failure = null;
            } else {
              const parsedFailure = await safeResponseJson(res,);
              if (parsedFailure === null) { throw new Error("Malformed JSON response",); }
              failure = decodeApiError(parsedFailure, res.status,) ?? null;
            }
          }
        }
      }

      if (res.ok) {
        const data = await safeResponseJson(res,) as any; // parsed first: malformed 2xx keeps assets
        if (data === null) { throw new Error("Malformed JSON response",); }
        this.pendingAssets = [];
        this.clearComposerDraft();
        // A command response (`command` present) never starts a generation:
        // the server answers with the command's system message and, when the
        // command has one, an action — and creates no generation buffer for
        // it. Keying this branch on `action` alone sent every action-less
        // command (/help, /char-list, ...) down the generation SSE, where the
        // client waits 15s for a buffer that never arrives and then toasts
        // "Generation failed" with the spinner still up.
        if (data.action === "harness-turn-started" && this.activeChat) {
          this.connectGenerationSSE(this.activeChat,);
        } else if (data.action || data.command) {
          if (data.action && data.action !== "harness-turn-started") {
            await this.dispatchCommandAction(data.action, data.actionPayload ?? null, this.activeChat,);
          }

          // Command actions do not open a generation SSE — clear the flag so
          // the UI can switch chats. Without this, a non-generation dispatch
          // (e.g. slash-command response) bricks `selectChat`.
          this.isGenerating = false;
        } else {
          await this.sendWithPreferredMode(this.activeChat,);
        }

        await this.loadMessages();
        await this.loadChats();
        // Connectivity is back (or was never the problem) — flush anything
        // queued while offline (slices 2-3). Single-flighted; delivery toasts
        // and thread reload ride the outbox delivered event.
        void drainOutbox();
        // Finalize an automated send: count it for the loop-guard cap and
        // clear the in-flight flag now that the send has landed.
        if (this._autoFired) {
          this._consecutiveAutoFires += 1;
        }

        this._autoFired = false;
        // A human send triggers `user`-triggered automation (auto sends do not).
        if (!this._autoFired && this._consecutiveAutoFires === 0) {
          await this.fireAutoQuickReplies("user",);
        }
      } else {
        this.isGenerating = false;
        this._autoFired = false;
        // A 503 carrying a persisted id means the user message was stored
        // but the assistant reply failed — reconcile instead of duplicating.
        if (failure?.id) {
          this.messages = this.messages.map((m,) => m.id === tempId ? { ...m, id: failure.id as string, } : m);

          this.$dispatch?.("show-toast", { type: "error", message: failure.message || t("toasts.failedSend",), },);
          await this.loadMessages();
          return;
        }

        // A 409 from the VN decision gate names the scene holding the
        // unresolved card. Cards only render for the CURRENT scene, so without
        // this jump the player sits at scene 12 staring at an empty stage with
        // every send rejected and no Skip control in sight — the 409 text says
        // "skip it from the card", but there is no card to skip. Navigate first,
        // then report.
        //
        // Dispatched as an event rather than a direct `jumpToScene` call: the
        // composer must not import the scene renderer (it would drag the whole
        // sprite/portrait/transition chain into the chat bundle for a code path
        // most chats never hit). Same seam the location handler already uses.
        const sceneIndex = sceneIndexOf(failure?.details,);
        if (res.status === 409 && sceneIndex !== undefined) {
          globalThis.dispatchEvent(
            new CustomEvent("vn:navigate-to-scene", {
              detail: { sceneIndex, },
            },),
          );
        }

        this.$dispatch?.("show-toast", { type: "error", message: failure?.message || t("toasts.failedSend",), },);
        removeTempMessage(this, tempId,);
        restoreInput();
        this.flushComposerDraft();
      }
    } catch (error: unknown) {
      this.isGenerating = false;
      this._autoFired = false;
      // Offline-class failure (network down / timeout — the request never
      // reached HTTP): enqueue the exact body instead of dropping, keep the
      // optimistic row marked queued (slices 2-3). HTTP errors carry a
      // status and fall through to the rollback path below.
      if (await keepFailedSendQueued(this, tempId, idempotencyKey, sentBody, error,)) { return; }

      this.$dispatch?.("show-toast", { type: "error", message: t("toasts.networkError",), },);
      removeTempMessage(this, tempId,);
      restoreInput();
      this.flushComposerDraft();
    }
  },
};
