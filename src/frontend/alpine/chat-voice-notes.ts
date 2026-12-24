// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Voice-note capture + send for chat (TASK-voice-notes-playback).
 *
 * MediaRecorder capture → POST /api/v1/chats/:id/voice-notes (audio
 * allowlist, 5MB cap) → the stored asset id rides the message-create
 * attachments array with `label: "voice-note"`; the bubble already renders
 * audio attachments with an inline `<audio controls>` player.
 */
import { safeResponseJson, } from "../../utils";
import {
  createDictationSession,
  getSpeechRecognitionCtor,
} from "./chat-dictation";
import type { DictationSession, } from "./chat-dictation";
import { t, } from "./i18n";
import { jsonBody, } from "./json";
import type { ChatState, } from "./types";

/**
 * Composer textarea for the chat state, when Alpine has mounted it.
 * @param state - chat state facade
 * @returns the textarea element, or undefined
 */
function composerInput(
  state: ChatState,
): HTMLTextAreaElement | undefined {
  return state.$refs?.messageInput as HTMLTextAreaElement | undefined;
}

/**
 * Paint the committed dictation base plus the live interim fragment.
 * @param state - chat state facade
 * @param interim - unstable transcript fragment ("" to paint base only)
 */
function paintDictation(state: ChatState, interim: string,): void {
  const input = composerInput(state,);
  if (!input) { return; }
  const base = state._dictationBase;
  const sep = base && interim && !/[\s]$/.test(base,) ? " " : "";
  input.value = base + sep + interim;
  state.autoResize(input,);
}

/**
 * Commit a final transcript fragment into the dictation base.
 * @param state - chat state facade
 * @param text - final transcript fragment
 */
function commitDictationFinal(state: ChatState, text: string,): void {
  const base = state._dictationBase;
  const sep = base && !/[\s]$/.test(base,) ? " " : "";
  state._dictationBase = base + sep + text;
  paintDictation(state, "",);
  state.saveComposerDraft();
}

export const chatVoiceNoteMethods: Partial<ChatState> & ThisType<ChatState> = {
  /** */
  _voiceRecording: false as boolean,

  /** */
  _voiceRecorder: null as MediaRecorder | null,

  /** */
  _voiceChunks: [] as Blob[],

  /** */
  _dictating: false as boolean,

  /** */
  _dictationSupported: (getSpeechRecognitionCtor() !== undefined) as boolean,

  /** */
  _dictationSession: null as DictationSession | null,

  /** */
  _dictationBase: "" as string,

  /**
   * Toggle live dictation into the composer (P0-ii). Interim results
   * paint into the textarea; finals commit into the draft base. When
   * SpeechRecognition is unavailable this toasts unsupported and the
   * MediaRecorder voice-note button remains the mic path.
   */
  toggleDictation() {
    if (this._dictationSession) {
      this._dictationSession.stop();
      return;
    }

    if (!this.activeChat || this._voiceRecording) { return; }
    const input = composerInput(this,);
    if (!input) { return; }

    const lang = typeof document !== "undefined"
      ? document.documentElement?.lang ?? ""
      : "";

    const session = createDictationSession({
      lang: lang || undefined,
      callbacks: {
        onInterim: (text,) => paintDictation(this, text,),
        onFinal: (text,) => commitDictationFinal(this, text,),
        onError: (error,) => {
          const key = error === "not-allowed" ||
              error === "service-not-allowed"
            ? "chats.voiceMicDenied"
            : "chats.dictateFailed";

          globalThis.showToast?.(t(key,), "error",);
        },
        onEnd: () => {
          this._dictationSession = null;
          this._dictating = false;
          paintDictation(this, "",);
        },
      },
    },);

    if (!session.supported) {
      globalThis.showToast?.(t("chats.voiceUnsupported",), "error",);
      return;
    }

    this._dictationBase = input.value;
    this._dictationSession = session;
    if (session.start()) {
      this._dictating = true;
    } else {
      this._dictationSession = null;
    }
  },

  /**
   * Start capturing a voice note via MediaRecorder.
   * @returns {Promise<void>}
   */
  async startVoiceRecording() {
    if (!this.activeChat || this._voiceRecording) { return; }
    if (typeof MediaRecorder === "undefined") {
      globalThis.showToast?.(t("chats.voiceUnsupported",), "error",);
      return;
    }

    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true, },);
      const recorder = new MediaRecorder(stream,);
      this._voiceChunks = [];
      recorder.ondataavailable = (event,) => {
        if (event.data.size > 0) { this._voiceChunks.push(event.data,); }
      };

      recorder.start();
      this._voiceRecorder = recorder;
      this._voiceRecording = true;
    } catch {
      globalThis.showToast?.(t("chats.voiceMicDenied",), "error",);
    }
  },

  /**
   * Stop capture, upload the blob, and send it as a voice-note message.
   * @returns {Promise<void>}
   */
  async stopVoiceRecordingAndSend() {
    const recorder = this._voiceRecorder;
    const chatId = this.activeChat;
    if (!recorder || !chatId) { return; }
    this._voiceRecording = false;

    const stopped = new Promise<void>((resolve,) => {
      recorder.onstop = () => resolve();
    },);

    recorder.stop();
    await stopped;
    for (const track of recorder.stream.getTracks()) { track.stop(); }
    this._voiceRecorder = null;

    const blob = new Blob(this._voiceChunks, { type: recorder.mimeType || "audio/webm", },);
    this._voiceChunks = [];
    if (blob.size === 0) { return; }

    try {
      const form = new FormData();
      form.append(
        "file",
        new File([blob,], "voice-note.webm", { type: blob.type, },),
      );

      const upload = await apiFetch(`/api/v1/chats/${chatId}/voice-notes`, {
        method: "POST",
        body: form,
      },);

      if (!upload.ok) {
        globalThis.showToast?.(t("chats.voiceFailed",), "error",);
        return;
      }

      const parsed = await safeResponseJson(upload,) as any;
      if (parsed === null) { throw new Error("Malformed JSON response",); }
      const asset = parsed as { id: string };

      const res = await apiFetch(
        `/api/v1/chats/${chatId}/messages`,
        {
          method: "POST",
          headers: { "Content-Type": "application/json", },
          body: jsonBody({
            content: "🎙",
            attachments: [{ assetId: asset.id, order: 0, label: "voice-note", },],
          },),
          idempotencyKey: true,
        } as Parameters<typeof apiFetch>[1],
      );

      if (!res.ok) {
        globalThis.showToast?.(t("chats.voiceFailed",), "error",);
        return;
      }

      await this.loadMessages();
      await this.sendWithPreferredMode(chatId,);
    } catch {
      globalThis.showToast?.(t("chats.voiceFailed",), "error",);
    }
  },
};
