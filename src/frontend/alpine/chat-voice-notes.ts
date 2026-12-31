// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

// size-allow: 260

/**
 * Voice-note capture + send for chat (TASK-voice-notes-playback).
 *
 * MediaRecorder capture → POST /api/v1/chats/:id/voice-notes (audio
 * allowlist, 5MB cap) → the stored asset id rides the message-create
 * attachments array with `label: "voice-note"`; the bubble already renders
 * audio attachments with an inline `<audio controls>` player.
 *
 * UC4 fallback (P1-D): when SpeechRecognition is unsupported, the sent
 * recording is also transcoded to WAV and POSTed to
 * `/voice-notes/transcribe`; the returned transcript fills the composer
 * draft (note sending is unchanged).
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

/**
 * Transcode a MediaRecorder blob to 16-bit PCM WAV.
 *
 * The honkbox STT provider accepts WAV bytes only
 * (`generation/audio/providers/honkbox-stt.ts`), while MediaRecorder emits
 * webm/ogg/mp4 — so the browser decodes via the native `decodeAudioData`
 * and re-encodes mono WAV here. Throws when `AudioContext` is unavailable
 * or the recording cannot be decoded (e.g. webm in Safari).
 * @param blob - recorded audio blob
 * @returns WAV blob
 */
export async function blobToWav(blob: Blob,): Promise<Blob> {
  const Ctor = (globalThis as { AudioContext?: typeof AudioContext })
    .AudioContext;

  if (!Ctor) { throw new Error("AudioContext unavailable",); }
  const ctx = new Ctor();
  try {
    const decoded = await ctx.decodeAudioData(await blob.arrayBuffer(),);
    const samples = new Float32Array(decoded.length,);
    for (let ch = 0; ch < decoded.numberOfChannels; ch++) {
      const data = decoded.getChannelData(ch,);
      for (let i = 0; i < data.length; i++) {
        samples[i] = samples[i]! + data[i]! / decoded.numberOfChannels;
      }
    }

    const buffer = new ArrayBuffer(44 + samples.length * 2,);
    const view = new DataView(buffer,);
    const writeStr = (offset: number, text: string,) => {
      for (let i = 0; i < text.length; i++) {
        view.setUint8(offset + i, text.charCodeAt(i,),);
      }
    };

    writeStr(0, "RIFF",);
    view.setUint32(4, 36 + samples.length * 2, true,);
    writeStr(8, "WAVE",);
    writeStr(12, "fmt ",);
    view.setUint32(16, 16, true,);
    view.setUint16(20, 1, true,);
    view.setUint16(22, 1, true,);
    view.setUint32(24, decoded.sampleRate, true,);
    view.setUint32(28, decoded.sampleRate * 2, true,);
    view.setUint16(32, 2, true,);
    view.setUint16(34, 16, true,);
    writeStr(36, "data",);
    view.setUint32(40, samples.length * 2, true,);
    for (let i = 0; i < samples.length; i++) {
      const v = Math.max(-1, Math.min(1, samples[i]!,),);
      view.setInt16(44 + i * 2, v < 0 ? v * 0x8000 : v * 0x7fff, true,);
    }

    return new Blob([buffer,], { type: "audio/wav", },);
  } finally {
    void ctx.close();
  }
}

/**
 * Best-effort composer fallback (P1-D): when SpeechRecognition is
 * unsupported, transcode the just-sent recording to WAV, POST it to the
 * transcribe route, and commit the transcript into the composer draft via
 * the same mechanics as live dictation. The voice note has already been
 * sent by the caller; failure here only toasts.
 * @param state - chat state facade
 * @param chatId - active chat id
 * @param blob - recorded audio blob
 */
async function insertRecordingTranscript(
  state: ChatState,
  chatId: string,
  blob: Blob,
): Promise<void> {
  try {
    const wav = await blobToWav(blob,);
    const form = new FormData();
    form.append(
      "file",
      new File([wav,], "voice-note.wav", { type: "audio/wav", },),
    );

    const res = await apiFetch(
      `/api/v1/chats/${chatId}/voice-notes/transcribe`,
      { method: "POST", body: form, },
    );

    if (!res.ok) { throw new Error("Transcribe failed",); }
    const parsed: unknown = await safeResponseJson(res,);
    const text = parsed !== null &&
        typeof parsed === "object" &&
        "transcript" in parsed &&
        typeof parsed.transcript === "string"
      ? parsed.transcript.trim()
      : "";

    if (!text) { return; }
    const input = composerInput(state,);
    if (!input) { return; }
    state._dictationBase = input.value;
    commitDictationFinal(state, text,);
  } catch {
    globalThis.showToast?.(t("chats.dictateFailed",), "error",);
  }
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

          globalThis.showToast?.(t(key,), "error",); // i18n-dynamic-key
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

      // UC4 fallback (P1-D): without SpeechRecognition the note above is
      // the only mic output, so also fill the composer with its transcript.
      // The note still sends either way; transcription is best-effort.
      if (!this._dictationSupported) {
        await insertRecordingTranscript(this, chatId, blob,);
      }
    } catch {
      globalThis.showToast?.(t("chats.voiceFailed",), "error",);
    }
  },
};
