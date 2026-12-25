import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { blobToWav, chatVoiceNoteMethods, } from "./chat-voice-notes";
import type { ChatState, } from "./types";

// Restore the pre-file globalThis.apiFetch after each test so the mock below
// never leaks into later files in a shared-process serial run.
const originalApiFetch = (globalThis as { apiFetch?: unknown }).apiFetch;
afterEach(() => {
  (globalThis as { apiFetch?: unknown }).apiFetch = originalApiFetch;
},);

/** Minimal chat-state facade over the voice-note methods under test. */
function makeState(overrides: Record<string, unknown>,): ChatState {
  const state = {
    activeChat: "chat-1",
    loadMessages: async () => {},
    sendWithPreferredMode: async () => {},
    ...chatVoiceNoteMethods,
    ...overrides,
  };

  return state as unknown as ChatState;
}

/** Mock upload/message endpoints; returns recorded calls. */
function mockApiFetch(): { calls: Array<{ url: string; init?: RequestInit }> } {
  const calls: Array<{ url: string; init?: RequestInit }> = [];
  globalThis.apiFetch = (async (url: string, init?: RequestInit,) => {
    calls.push({ url, init, },);
    const body = url.includes("voice-notes",)
      ? JSON.stringify({ id: "asset-1", },)
      : JSON.stringify({ id: "msg-1", },);

    return new Response(body, { status: 201, },);
  }) as unknown as typeof fetch;

  return { calls, };
}

describe("chatVoiceNoteMethods", () => {
  beforeEach(() => {
    const g = globalThis as { MediaRecorder?: unknown };
    delete g.MediaRecorder;
  },);

  test("startVoiceRecording is a no-op without an active chat", async () => {
    const state = makeState({ activeChat: null, },);
    await state.startVoiceRecording();
    expect(state._voiceRecording,).toBe(false,);
  });

  test("startVoiceRecording is a no-op when MediaRecorder is missing", async () => {
    const state = makeState({},);
    await state.startVoiceRecording();
    expect(state._voiceRecording,).toBe(false,);
  });

  test("stopVoiceRecordingAndSend uploads then sends a voice-note attachment", async () => {
    const recorder = {
      mimeType: "audio/webm",
      stop: () => {},
      onstop: null as (() => void) | null,
      stream: { getTracks: () => [], },
    } as unknown as MediaRecorder;

    // The mock fires onstop synchronously from stop().
    (recorder as unknown as { stop: () => void }).stop = () => {
      (recorder as unknown as { onstop: (() => void) | null }).onstop?.();
    };

    const state = makeState({
      _voiceRecording: true,
      _voiceRecorder: recorder,
      _voiceChunks: [new Blob([new Uint8Array(8,),],),],
    },);

    const { calls, } = mockApiFetch();

    await state.stopVoiceRecordingAndSend();

    expect(state._voiceRecording,).toBe(false,);
    expect(state._voiceRecorder,).toBe(null,);
    expect(calls.length,).toBe(2,);
    expect(calls[0]!.url,).toContain("/chats/chat-1/voice-notes",);
    expect(calls[1]!.url,).toContain("/chats/chat-1/messages",);
    const body = JSON.parse(String((calls[1]!.init as { body: string }).body,),);
    expect(body.attachments[0].label,).toBe("voice-note",);
    expect(body.attachments[0].assetId,).toBe("asset-1",);
  });

  test("stopVoiceRecordingAndSend without a recorder is a no-op", async () => {
    const state = makeState({},);
    const { calls, } = mockApiFetch();
    await state.stopVoiceRecordingAndSend();
    expect(calls.length,).toBe(0,);
  });

  test("when SpeechRecognition is unsupported the sent note also fills the composer via transcribe", async () => {
    const g = globalThis as { AudioContext?: unknown };
    const originalAudioContext = g.AudioContext;
    class FakeAudioContext {
      async decodeAudioData() {
        return {
          sampleRate: 8000,
          numberOfChannels: 1,
          length: 3,
          getChannelData: () => new Float32Array([0, 0.5, -0.5,],),
        };
      }

      async close() {}
    }
    g.AudioContext = FakeAudioContext;

    try {
      const recorder = {
        mimeType: "audio/webm",
        stop: () => {},
        onstop: null as (() => void) | null,
        stream: { getTracks: () => [], },
      } as unknown as MediaRecorder;

      (recorder as unknown as { stop: () => void }).stop = () => {
        (recorder as unknown as { onstop: (() => void) | null }).onstop?.();
      };

      const input = { value: "Hi", focus: () => {}, };
      const state = makeState({
        _voiceRecording: true,
        _voiceRecorder: recorder,
        _voiceChunks: [new Blob([new Uint8Array(8,),],),],
        _dictationSupported: false,
        $refs: { messageInput: input, },
        autoResize: () => {},
        saveComposerDraft: () => {},
      },);

      const urls: string[] = [];
      globalThis.apiFetch = (async (url: string,) => {
        urls.push(url,);
        if (url.includes("/transcribe",)) {
          return new Response(
            JSON.stringify({ transcript: "hello from note", },),
            { status: 200, },
          );
        }

        if (url.includes("voice-notes",)) {
          return new Response(JSON.stringify({ id: "asset-1", },), { status: 201, },);
        }

        return new Response(JSON.stringify({ id: "msg-1", },), { status: 201, },);
      }) as unknown as typeof fetch;

      await state.stopVoiceRecordingAndSend();

      expect(urls.some((u,) => u.includes("/chats/chat-1/voice-notes/transcribe",)),).toBe(true,);
      expect(urls.some((u,) => u.includes("/chats/chat-1/messages",)),).toBe(true,);
      expect(input.value,).toBe("Hi hello from note",);
    } finally {
      g.AudioContext = originalAudioContext;
    }
  });
});

/** SpeechRecognition stand-in for the dictation tests below. */
class FakeSpeechRecognition {
  static latest: FakeSpeechRecognition | null = null;

  lang = "";
  continuous = false;
  interimResults = false;
  onresult: ((event: unknown,) => void) | null = null;
  onerror: ((event: unknown,) => void) | null = null;
  onend: (() => void) | null = null;
  stopped = false;

  constructor() {
    FakeSpeechRecognition.latest = this;
  }

  start(): void {}
  stop(): void {
    this.stopped = true;
    this.onend?.();
  }

  abort(): void {
    this.onend?.();
  }

  emit(text: string, isFinal: boolean,): void {
    const result = Object.assign([{ transcript: text, },], { isFinal, },);
    this.onresult?.({ resultIndex: 0, results: [result,], },);
  }

  emitError(error: string,): void {
    this.onerror?.({ error, },);
  }
}

/** One recognition result segment with a single alternative. */
function dictationState(toasts: string[],): ChatState {
  const input = { value: "Hello", focus: () => {}, };
  (globalThis as { showToast?: unknown }).showToast = (message: string,) => {
    toasts.push(message,);
  };

  return makeState({
    $refs: { messageInput: input, },
    autoResize: () => {},
    saveComposerDraft: () => {},
  },);
}

describe("toggleDictation", () => {
  const g = globalThis as { SpeechRecognition?: unknown };
  const originalShowToast = (globalThis as { showToast?: unknown }).showToast;

  afterEach(() => {
    delete g.SpeechRecognition;
    (globalThis as { showToast?: unknown }).showToast = originalShowToast;
    FakeSpeechRecognition.latest = null;
  },);

  test("interim paints into the composer and final commits on stop", () => {
    g.SpeechRecognition = FakeSpeechRecognition;
    const toasts: string[] = [];
    const state = dictationState(toasts,);
    const input = (state as unknown as {
      $refs: { messageInput: { value: string } };
    }).$refs.messageInput;

    state.toggleDictation();
    expect(state._dictating,).toBe(true,);
    const fake = FakeSpeechRecognition.latest!;

    fake.emit("wor", false,);
    expect(input.value,).toBe("Hello wor",);

    fake.emit("world", true,);
    expect(input.value,).toBe("Hello world",);

    state.toggleDictation();
    expect(fake.stopped,).toBe(true,);
    expect(state._dictating,).toBe(false,);
    expect(state._dictationSession,).toBe(null,);
    expect(input.value,).toBe("Hello world",);
    expect(toasts,).toEqual([],);
  });

  test("without SpeechRecognition it toasts unsupported and stays idle", () => {
    delete g.SpeechRecognition;
    const toasts: string[] = [];
    const state = dictationState(toasts,);

    state.toggleDictation();

    expect(state._dictating,).toBe(false,);
    expect(state._dictationSession,).toBe(null,);
    expect(toasts.join(" ",),).toContain("voiceUnsupported",);
  });

  test("a not-allowed error toasts microphone-denied", () => {
    g.SpeechRecognition = FakeSpeechRecognition;
    const toasts: string[] = [];
    const state = dictationState(toasts,);

    state.toggleDictation();
    FakeSpeechRecognition.latest!.emitError("not-allowed",);

    expect(toasts.join(" ",),).toContain("voiceMicDenied",);
  });
});

describe("blobToWav", () => {
  test("throws when AudioContext is unavailable", async () => {
    const g = globalThis as { AudioContext?: unknown };
    const saved = g.AudioContext;
    delete g.AudioContext;
    try {
      await expect(blobToWav(new Blob([new Uint8Array([1, 2, 3,],),], { type: "audio/webm", },),),).rejects.toThrow(
        "AudioContext unavailable",
      );
    } finally {
      g.AudioContext = saved;
    }
  });

  test("encodes decoded samples as a mono WAV blob", async () => {
    const g = globalThis as { AudioContext?: unknown };
    const saved = g.AudioContext;
    class FakeAudioContext {
      async decodeAudioData() {
        return {
          length: 2,
          numberOfChannels: 1,
          sampleRate: 8000,
          getChannelData: () => new Float32Array([0.5, -0.5,],),
        };
      }
      async close() {}
    }
    g.AudioContext = FakeAudioContext;
    try {
      const wav = await blobToWav(new Blob([new Uint8Array([9,],),], { type: "audio/webm", },),);
      expect(wav.type,).toBe("audio/wav",);
      const header = new TextDecoder().decode(await wav.slice(0, 12,).arrayBuffer(),);
      expect(header.startsWith("RIFF",),).toBe(true,);
      expect(header.endsWith("WAVE",),).toBe(true,);
      expect(wav.size,).toBe(48,);
    } finally {
      g.AudioContext = saved;
    }
  });
});
