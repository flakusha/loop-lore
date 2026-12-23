// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Chat generation polling logic — recovery status poll and preferred-mode send.
 *
 * Extracted from chat-generations.ts; methods are merged into the
 * chatGenerations object at call time, so `this` still resolves to the
 * full ChatState.
 */

import type {
  ChatState,
} from "./types";

import { t, } from "./i18n";

import {
  apiFetch,
} from "./htmx";

import {
  log as rootLog,
} from "./logger";

import {
  trackTelemetry,
} from "./telemetry";

import { safeResponseJson, } from "../../utils";
import { jsonParseOr, } from "./json";

// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors
/**
 * Chat generation polling logic — recovery status poll and preferred-mode send.
 *
 * Extracted from chat-generations.ts; methods are merged into the
 * chatGenerations object at call time, so `this` still resolves to the
 * full ChatState.
 */

const log = rootLog.child({ module: "chat", },);

/** Parse one harness frame body; malformed data yields an empty payload. */
export function harnessPayload(raw: string,): Record<string, unknown> {
  const parsed = jsonParseOr<unknown>(raw, null,);
  return parsed !== null && typeof parsed === "object" ? parsed as Record<string, unknown> : {};
}

export const chatGenerationPolling: Partial<ChatState> & ThisType<ChatState> = {
  /**
   * @param {string} chatId
   * @returns {Promise<void>}
   */
  async checkGenerationStatus(chatId: string,) {
    log.debug("checkGenerationStatus", {
      chatId,
    },);

    try {
      const response = await apiFetch(`/api/v1/generation/status/${chatId}`,);
      // The user may have switched chats while this poll was in flight;
      // never write another chat's generation state into the new chat.
      if (this.activeChat !== chatId) { return; }

      const data = await safeResponseJson(response,) as any;
      if (data === null) { throw new Error("Malformed JSON response",); }

      // Stale-response guard: generation state is shared across chats, so a
      // poll that lands after the user switched must not write the new chat.
      if (this.activeChat !== chatId) { return; }

      const hadActiveAttempt = !!this.activeAttemptId;

      if (data.isActive) {
        this.isGenerating = true;

        this.activeAttemptId = data.attemptId;

        this.generationDetail = data.generation
          ? {
            attemptId: data.generation.attemptId,
            status: data.generation.status,
            elapsedMs: data.generation.elapsedMs,
            chunksReceived: data.generation.chunksReceived,
            charsReceived: data.generation.charsReceived,
          }
          : null;

        const detail = this.generationDetail;

        if (detail) {
          const elapsed = detail.elapsedMs
            ? t("status.generationElapsed", {
              seconds: Math.round(Number(detail.elapsedMs,) / 1000,),
            },)
            : "";

          const chars = detail.charsReceived
            ? t("status.generationChars", {
              count: detail.charsReceived,
            },)
            : "";

          this.generationLabel = t("status.generatingProgress", {
            elapsed,
            chars,
          },);
        } else {
          this.generationLabel = t("status.characterResponding",);
        }
      } else if (hadActiveAttempt) {
        trackTelemetry("generation.completed", {
          chatId,
        },);

        this.isGenerating = false;

        this.activeAttemptId = null;

        this.generationDetail = null;

        this.generationLabel = t("status.characterResponding",);

        await this.loadMessages();
      } else if (!this.isGenerating) {
        this.activeAttemptId = null;

        this.generationDetail = null;

        this.generationLabel = t("status.characterResponding",);
      }
    } catch (error) {
      // Recovery poll is best-effort; surface the reason instead of swallowing it.
      log.debug("checkGenerationStatus failed", {
        chatId,
        error: String(error,),
      },);
    }
  },

  /**
   * @param {string} chatId
   * @param {() => void} onDone
   * @returns {Promise<void>}
   */
  async sendWithPreferredMode(chatId: string, onDone?: () => void,) {
    const pref = this.getStreamPreference?.(chatId,) ?? this._streamResponses !== false;

    if (pref) {
      this.connectGenerationSSE(chatId,);

      return;
    }

    const isStale = () => this.activeChat !== chatId;

    const end = Date.now() + 30_000;

    do {
      if (isStale()) { return; }

      await this.checkGenerationStatus(chatId,);

      if (isStale()) { return; }

      if (!this.isGenerating || Date.now() >= end) {
        break;
      }

      await new Promise<void>((resolve,) => {
        setTimeout(resolve, 1000,);
      },);
    } while (Date.now() < end);

    if (isStale()) { return; }

    await this.loadMessages();

    onDone?.();
  },
};
