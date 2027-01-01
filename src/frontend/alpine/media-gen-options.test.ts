import { describe, expect, test, } from "bun:test";
import {
  loadMediaGenOptions,
  MEDIA_GEN_OPTION_DEFAULTS,
  MEDIA_GEN_OPTIONS_STORAGE_PREFIX,
  mediaGenOptions,
  mediaGenOptionsFrom,
  mediaGenOptionsKey,
  mergeMediaAudioOptions,
  mergeMediaVideoOptions,
  mergeMediaVoiceOptions,
  saveMediaGenOptions,
} from "./media-gen-options";

function fakeStorage(): Storage {
  const data = new Map<string, string>();
  return {
    clear: () => data.clear(),
    getItem: (key: string,) => data.get(key,) ?? null,
    key: (index: number,) => Array.from(data.keys(),)[index] ?? null,
    get length() {
      return data.size;
    },
    removeItem: (key: string,) => {
      data.delete(key,);
    },
    setItem: (key: string, value: string,) => {
      data.set(key, value,);
    },
  };
}

describe("mergeMediaVideoOptions", () => {
  test("forwards selected fields under their VideoGenBody names and omits defaults", () => {
    expect(mergeMediaVideoOptions({ prompt: "dragon", }, MEDIA_GEN_OPTION_DEFAULTS,),).toEqual({ prompt: "dragon", },);
    expect(
      mergeMediaVideoOptions(
        { prompt: "dragon", },
        { videoSeconds: 4, videoWidth: 720, videoHeight: 1280, videoSteps: 20, videoCfgScale: 5, videoSeed: 0, },
      ),
    ).toEqual({ prompt: "dragon", seconds: 4, width: 720, height: 1280, steps: 20, cfgScale: 5, seed: 0, },);
  });
});

describe("mergeMediaAudioOptions", () => {
  test("prefers the sheet length over the command default", () => {
    expect(mergeMediaAudioOptions({ prompt: "epic", }, {}, 30,).seconds,).toBe(30,);
    expect(mergeMediaAudioOptions({ prompt: "epic", }, { musicSeconds: 45, }, 30,).seconds,).toBe(45,);
  });
});

describe("mergeMediaVoiceOptions", () => {
  test("omits voice unless a speaker is selected", () => {
    expect(mergeMediaVoiceOptions({ prompt: "hi", }, MEDIA_GEN_OPTION_DEFAULTS,),).toEqual({ prompt: "hi", },);
    expect(mergeMediaVoiceOptions({ prompt: "hi", }, { voiceSpeaker: null, },),).toEqual({ prompt: "hi", },);
    expect(mergeMediaVoiceOptions({ prompt: "hi", }, { voiceSpeaker: "  ", },),).toEqual({ prompt: "hi", },);
    expect(
      mergeMediaVoiceOptions({ prompt: "hi", }, { voiceSpeaker: "alice", },),
    ).toEqual({ prompt: "hi", voice: { speaker: "alice", }, },);
  });
});

describe("media options persistence", () => {
  test("round-trips per chat and degrades on corrupt data", () => {
    const storage = fakeStorage();
    saveMediaGenOptions(storage, "chat-a", { videoSeconds: 5, musicSeconds: 45, },);
    expect(loadMediaGenOptions(storage, "chat-a",),).toMatchObject({
      videoSeconds: 5,
      musicSeconds: 45,
      videoWidth: null,
    },);

    expect(loadMediaGenOptions(storage, "chat-b",),).toEqual(MEDIA_GEN_OPTION_DEFAULTS,);

    storage.setItem(mediaGenOptionsKey("chat-a",), "{not json",);
    expect(loadMediaGenOptions(storage, "chat-a",),).toEqual(MEDIA_GEN_OPTION_DEFAULTS,);
  });

  test("init restores the active chat sheet", () => {
    const original = globalThis.localStorage;
    try {
      Object.defineProperty(globalThis, "localStorage", { value: fakeStorage(), configurable: true, },);
      const first = { ...mediaGenOptions, activeChat: "chat-a", };
      first.initMediaGenOptions();
      first._mediaGenOptions.videoSeconds = 6;
      first.persistMediaGenOptions();

      const reopened = { ...mediaGenOptions, activeChat: "chat-a", };
      reopened.initMediaGenOptions();
      expect(reopened._mediaGenOptions.videoSeconds,).toBe(6,);
    } finally {
      Object.defineProperty(globalThis, "localStorage", { value: original, configurable: true, },);
    }
  });

  test("mediaGenOptionsFrom reads the carrier slice or answers undefined", () => {
    expect(MEDIA_GEN_OPTIONS_STORAGE_PREFIX,).toBe("loop-lore:media-gen-options",);
    expect(mediaGenOptionsFrom({ _mediaGenOptions: { musicSeconds: 12, }, },),).toEqual({ musicSeconds: 12, },);
    expect(mediaGenOptionsFrom({},),).toBeUndefined();
  });
});
