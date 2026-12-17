// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Editable image prompt + prompt-source presets for the message image action.
 *
 * State only: the request itself stays on `media.generateImageFromMessage`,
 * which this slice calls on submit so busy/cancel/options behavior is shared.
 */
import type { ChatState, } from "./types";

/** Backend cap on prompt length (MAX_PROMPT in src/generation/image-gen-route.ts). */
export const MAX_IMAGE_PROMPT = 2_000;
const DEFAULT_LAST_N = 3;
const MAX_LAST_N = 10;

export type ImagePromptPreset = "message" | "last" | "character" | "custom";

/**
 * Clip text to the backend prompt cap.
 * @param text - Raw prompt text
 * @returns The text, at most MAX_IMAGE_PROMPT characters
 */
export function capImagePrompt(text: string,): string {
  return text.length > MAX_IMAGE_PROMPT ? text.slice(0, MAX_IMAGE_PROMPT,) : text;
}

function clampLastN(value: number | "",): number {
  const n = typeof value === "number" && Number.isFinite(value,) ? Math.trunc(value,) : DEFAULT_LAST_N;
  return Math.min(MAX_LAST_N, Math.max(1, n,),);
}

/** State/actions spread into the chat component (via media). */
export interface ImagePromptState {
  _imagePromptOpen: boolean;
  _imagePromptMessageId: string | null;
  _imagePromptText: string;
  _imagePromptLastN: number | "";
  openImagePrompt(msgId: string,): void;
  closeImagePrompt(): void;
  applyImagePromptPreset(preset: ImagePromptPreset,): void;
  submitImagePrompt(): Promise<void>;
}

interface ImagePromptDeps extends Pick<ChatState, "messages" | "currentCharacter" | "userDisplayName"> {
  $dispatch?: (event: string, detail: unknown,) => void;
  generateImageFromMessage(msgId: string, promptOverride?: string,): Promise<void>;
}

export const imagePrompt:
  & ImagePromptState
  & ThisType<ImagePromptState & ImagePromptDeps> = {
    _imagePromptOpen: false,
    _imagePromptMessageId: null,
    _imagePromptText: "",
    _imagePromptLastN: DEFAULT_LAST_N,

    openImagePrompt(msgId: string,) {
      const msg = this.messages.find((m,) => m.id === msgId);
      this._imagePromptMessageId = msgId;
      this._imagePromptText = capImagePrompt(msg?.content ?? "",);
      this._imagePromptOpen = true;
    },

    closeImagePrompt() {
      this._imagePromptOpen = false;
      this._imagePromptMessageId = null;
      this._imagePromptText = "";
    },

    applyImagePromptPreset(preset: ImagePromptPreset,) {
      switch (preset) {
        case "message": {
          const msg = this.messages.find((m,) => m.id === this._imagePromptMessageId);
          this._imagePromptText = capImagePrompt(msg?.content ?? "",);
          break;
        }

        case "last": {
          const index = this.messages.findIndex((m,) => m.id === this._imagePromptMessageId);
          const end = index >= 0 ? index + 1 : this.messages.length;
          const start = Math.max(0, end - clampLastN(this._imagePromptLastN,),);
          const lines: string[] = [];
          for (let i = start; i < end; i += 1) {
            const m = this.messages[i];
            if (!m) { continue; }
            const content = (m.content ?? "").trim();
            if (!content) { continue; }
            const speaker = m.actor_name || (m.role === "user" ? this.userDisplayName || "You" : m.role);
            lines.push(`${speaker}: ${content}`,);
          }

          this._imagePromptText = capImagePrompt(lines.join("\n\n",),);
          break;
        }

        case "character": {
          const description = this.currentCharacter?.description?.trim();
          if (!description) {
            this.$dispatch?.("show-toast", { type: "warning", message: "No character description available.", },);
            return;
          }

          this._imagePromptText = capImagePrompt(description,);
          break;
        }

        case "custom": {
          this._imagePromptText = "";
          break;
        }
      }
    },

    async submitImagePrompt() {
      const msgId = this._imagePromptMessageId;
      const prompt = this._imagePromptText.trim();
      if (!msgId) { return; }
      if (!prompt) {
        this.$dispatch?.("show-toast", { type: "warning", message: "Enter a prompt before generating.", },);
        return;
      }

      this.closeImagePrompt();
      await this.generateImageFromMessage(msgId, capImagePrompt(prompt,),);
    },
  };
