import { describe, expect, test, } from "bun:test";
import {
  createDictationSession,
  getSpeechRecognitionCtor,
} from "./chat-dictation";
import type {
  DictationCallbacks,
  SpeechRecognitionCtor,
} from "./chat-dictation";

/** In-memory SpeechRecognition stand-in; `latest` is the last instance. */
class FakeRecognition {
  static latest: FakeRecognition | null = null;

  lang = "";
  continuous = false;
  interimResults = false;
  onresult: ((event: unknown,) => void) | null = null;
  onerror: ((event: unknown,) => void) | null = null;
  onend: (() => void) | null = null;
  started = false;
  stopped = false;
  aborted = false;

  constructor() {
    FakeRecognition.latest = this;
  }

  start(): void {
    this.started = true;
  }

  stop(): void {
    this.stopped = true;
    this.onend?.();
  }

  abort(): void {
    this.aborted = true;
    this.onend?.();
  }

  emitResult(resultIndex: number, results: unknown,): void {
    this.onresult?.({ resultIndex, results, },);
  }

  emitError(error: string,): void {
    this.onerror?.({ error, },);
  }
}

const asCtor = FakeRecognition as unknown as SpeechRecognitionCtor;

/** One recognition result segment with a single alternative. */
function segment(text: string, isFinal: boolean,): unknown {
  return Object.assign([{ transcript: text, },], { isFinal, },);
}

/** Callback collector as [kind, payload] pairs. */
function collect(): {
  events: Array<[string, string,]>;
  callbacks: DictationCallbacks;
} {
  const events: Array<[string, string,]> = [];
  return {
    events,
    callbacks: {
      onInterim: (text,) => events.push(["interim", text,],),
      onFinal: (text,) => events.push(["final", text,],),
      onError: (error,) => events.push(["error", error,],),
      onEnd: () => events.push(["end", "",],),
    },
  };
}

describe("createDictationSession", () => {
  test("ctor: null reports unsupported and every op is a no-op", () => {
    const { events, callbacks, } = collect();
    const session = createDictationSession({ callbacks, ctor: null, },);
    expect(session.supported,).toBe(false,);
    expect(session.start(),).toBe(false,);
    session.stop();
    session.abort();
    expect(events,).toEqual([],);
  });

  test("start configures lang/continuous/interimResults on the instance", () => {
    const { callbacks, } = collect();
    const session = createDictationSession({
      callbacks,
      ctor: asCtor,
      lang: "de-DE",
    },);

    expect(session.supported,).toBe(true,);
    expect(session.start(),).toBe(true,);
    const fake = FakeRecognition.latest!;
    expect(fake.started,).toBe(true,);
    expect(fake.lang,).toBe("de-DE",);
    expect(fake.continuous,).toBe(true,);
    expect(fake.interimResults,).toBe(true,);
  });

  test("interim and final events surface trimmed transcripts", () => {
    const { events, callbacks, } = collect();
    const session = createDictationSession({ callbacks, ctor: asCtor, },);
    session.start();
    const fake = FakeRecognition.latest!;
    fake.emitResult(0, [segment(" hel ", false,),],);
    fake.emitResult(0, [segment("hello", true,),],);
    expect(events,).toEqual([
      ["interim", "hel",],
      ["final", "hello",],
    ],);
  });

  test("results before resultIndex are ignored", () => {
    const { events, callbacks, } = collect();
    const session = createDictationSession({ callbacks, ctor: asCtor, },);
    session.start();
    FakeRecognition.latest!.emitResult(1, [
      segment("skip", true,),
      segment("world", true,),
    ],);

    expect(events,).toEqual([["final", "world",],],);
  });

  test("stop ends the session exactly once", () => {
    const { events, callbacks, } = collect();
    const session = createDictationSession({ callbacks, ctor: asCtor, },);
    session.start();
    session.stop();
    session.stop();
    expect(FakeRecognition.latest!.stopped,).toBe(true,);
    expect(events,).toEqual([["end", "",],],);
  });

  test("abort discards late results and ends once", () => {
    const { events, callbacks, } = collect();
    const session = createDictationSession({ callbacks, ctor: asCtor, },);
    session.start();
    const fake = FakeRecognition.latest!;
    session.abort();
    fake.emitResult(0, [segment("late", true,),],);
    expect(fake.aborted,).toBe(true,);
    expect(events,).toEqual([["end", "",],],);
  });

  test("error events forward the error name to onError", () => {
    const { events, callbacks, } = collect();
    const session = createDictationSession({ callbacks, ctor: asCtor, },);
    session.start();
    FakeRecognition.latest!.emitError("not-allowed",);
    session.stop();
    expect(events,).toEqual([
      ["error", "not-allowed",],
      ["end", "",],
    ],);
  });
});

describe("getSpeechRecognitionCtor", () => {
  test("returns undefined when neither constructor exists", () => {
    expect(getSpeechRecognitionCtor({},),).toBeUndefined();
  });

  test("falls back to webkitSpeechRecognition", () => {
    const scope = { webkitSpeechRecognition: FakeRecognition, };
    expect(getSpeechRecognitionCtor(scope,),).toBe(FakeRecognition,);
  });

  test("prefers the standard SpeechRecognition constructor", () => {
    class Standard extends FakeRecognition {}
    const scope = {
      SpeechRecognition: Standard,
      webkitSpeechRecognition: FakeRecognition,
    };

    expect(getSpeechRecognitionCtor(scope,),).toBe(Standard,);
  });
});
