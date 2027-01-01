// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Media generation options for the settings panel: the video fields
 * POST /api/v1/generation/video already validates (VideoGenBody) plus the
 * music length the audio route accepts. Persisted per chat in localStorage so
 * reopening the panel restores the last choice. Voice narration has no
 * per-chat request option yet - the TTS provider owns the voice - so the panel
 * explains that instead of rendering dead controls.
 */

import { apiFetch, } from "./htmx";
import { jsonParseOr, safeJsonStringify, } from "./json";

/** Numeric options; null means "use the server/workflow default". */
export interface MediaGenOptions {
  videoSeconds: number | null;
  videoWidth: number | null;
  videoHeight: number | null;
  videoSteps: number | null;
  videoCfgScale: number | null;
  videoSeed: number | null;
  musicSeconds: number | null;
  /** Selected TTS voice id; null uses the provider default. */
  voiceSpeaker: string | null;
}

/** Neutral sheet: every field unset. */
export const MEDIA_GEN_OPTION_DEFAULTS: MediaGenOptions = {
  videoSeconds: null,
  videoWidth: null,
  videoHeight: null,
  videoSteps: null,
  videoCfgScale: null,
  videoSeed: null,
  musicSeconds: null,
  voiceSpeaker: null,
};

/** localStorage key prefix for the per-chat media option sheet. */
export const MEDIA_GEN_OPTIONS_STORAGE_PREFIX = "loop-lore:media-gen-options";

/** Per-chat storage key; the global sheet uses the bare prefix. */
export function mediaGenOptionsKey(chatId?: string | null,): string {
  return chatId ? `${MEDIA_GEN_OPTIONS_STORAGE_PREFIX}:${chatId}` : MEDIA_GEN_OPTIONS_STORAGE_PREFIX;
}

/** Browser storage when available (absent in tests/SSR). */
function browserStorage(): Storage | null {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}

/** The chat an Alpine component is bound to, when it carries one. */
function activeChatOf(ctx: object,): string | null {
  const id = (ctx as { activeChat?: string | null }).activeChat;
  return typeof id === "string" && id ? id : null;
}

/** Restore the last sheet for a chat, merged over the neutral defaults. */
export function loadMediaGenOptions(storage: Storage | null, chatId?: string | null,): MediaGenOptions {
  if (!storage) { return { ...MEDIA_GEN_OPTION_DEFAULTS, }; }
  try {
    const raw = storage.getItem(mediaGenOptionsKey(chatId,),);
    if (!raw) { return { ...MEDIA_GEN_OPTION_DEFAULTS, }; }
    return { ...MEDIA_GEN_OPTION_DEFAULTS, ...jsonParseOr<Partial<MediaGenOptions>>(raw, {},), };
  } catch {
    return { ...MEDIA_GEN_OPTION_DEFAULTS, };
  }
}

/** Persist the sheet for a chat (best-effort: storage may be full/disabled). */
export function saveMediaGenOptions(
  storage: Storage | null,
  chatId: string | null | undefined,
  options: Partial<MediaGenOptions>,
): void {
  if (!storage) { return; }
  const encoded = safeJsonStringify(options,);
  if (!encoded.ok) { return; }
  try {
    storage.setItem(mediaGenOptionsKey(chatId,), encoded.value,);
  } catch {
    /* quota/denied: the sheet stays in memory */
  }
}

/** Sheet field -> VideoGenBody field, for the fields the video route reads. */
const VIDEO_FIELD_MAP = {
  videoSeconds: "seconds",
  videoWidth: "width",
  videoHeight: "height",
  videoSteps: "steps",
  videoCfgScale: "cfgScale",
  videoSeed: "seed",
} as const;

/** Merge selected video options into a generation body; unset fields stay omitted. */
export function mergeMediaVideoOptions(
  body: Record<string, unknown>,
  options: Partial<MediaGenOptions>,
): Record<string, unknown> {
  const out = { ...body, };
  for (const [option, field,] of Object.entries(VIDEO_FIELD_MAP,)) {
    const value = options[option as keyof typeof VIDEO_FIELD_MAP];
    if (typeof value === "number" && Number.isFinite(value,)) { out[field] = value; }
  }

  return out;
}

/** Music/sfx length override; keeps the command default when the sheet is unset. */
export function mergeMediaAudioOptions(
  body: Record<string, unknown>,
  options: Partial<MediaGenOptions>,
  fallbackSeconds: number,
): Record<string, unknown> {
  const seconds = options.musicSeconds;
  return {
    ...body,
    seconds: typeof seconds === "number" && Number.isFinite(seconds,) ? seconds : fallbackSeconds,
  };
}

/** Merge the selected TTS voice into a generation body; unset stays omitted. */
export function mergeMediaVoiceOptions(
  body: Record<string, unknown>,
  options: Partial<MediaGenOptions>,
): Record<string, unknown> {
  const speaker = options.voiceSpeaker;
  return typeof speaker === "string" && speaker.trim()
    ? { ...body, voice: { speaker: speaker.trim(), }, }
    : { ...body, };
}

/** The options sheet carried by a chat component, when it has one. */
export function mediaGenOptionsFrom(ctx: object,): Partial<MediaGenOptions> | undefined {
  return "_mediaGenOptions" in ctx
    ? (ctx as { _mediaGenOptions?: Partial<MediaGenOptions> })._mediaGenOptions
    : undefined;
}

/** Alpine state for the media options panel. */
export interface MediaGenOptionsState {
  _mediaGenOptions: MediaGenOptions;
  _mediaGenOptionsOpen: boolean;
  _ttsVoices: string[];
  loadTtsVoices(): Promise<void>;
  toggleMediaGenOptions(): void;
  resetMediaGenOptions(): void;
  initMediaGenOptions(): void;
  persistMediaGenOptions(): void;
}

export const mediaGenOptions: MediaGenOptionsState & ThisType<MediaGenOptionsState> = {
  _mediaGenOptions: { ...MEDIA_GEN_OPTION_DEFAULTS, },
  _mediaGenOptionsOpen: false,
  _ttsVoices: [] as string[],

  /** Fetch advertised TTS voices; any failure leaves the picker hidden. */
  async loadTtsVoices() {
    try {
      const res = await apiFetch("/api/v1/generation/audio/voices",);
      if (!res.ok) { return; }
      const data = await res.json() as { voices?: unknown };
      const voices = Array.isArray(data.voices,)
        ? data.voices.filter((v,): v is string => typeof v === "string" && v.length > 0)
        : [];

      this._ttsVoices = voices;
      const selected = this._mediaGenOptions.voiceSpeaker;
      if (selected !== null && !voices.includes(selected,)) {
        this._mediaGenOptions.voiceSpeaker = null;
      }
    } catch {
      /* picker stays hidden; voice generation keeps the provider default */
    }
  },

  toggleMediaGenOptions() {
    this._mediaGenOptionsOpen = !this._mediaGenOptionsOpen;
  },

  resetMediaGenOptions() {
    this._mediaGenOptions = { ...MEDIA_GEN_OPTION_DEFAULTS, };
    this.persistMediaGenOptions();
  },

  /** Load this chat's last sheet; spreads share one object otherwise. */
  initMediaGenOptions() {
    this._mediaGenOptions = loadMediaGenOptions(browserStorage(), activeChatOf(this,),);
    void this.loadTtsVoices();
  },

  persistMediaGenOptions() {
    saveMediaGenOptions(browserStorage(), activeChatOf(this,), this._mediaGenOptions,);
  },
};
