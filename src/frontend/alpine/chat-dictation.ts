// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Live-mic dictation adapter over the Web Speech API (P0-ii).
 *
 * Pure feature-detect wrapper around `SpeechRecognition` /
 * `webkitSpeechRecognition`: interim + final transcript events are
 * surfaced through callbacks and nothing here talks to our server -
 * recognition runs in the browser vendor speech service. Where no
 * constructor exists the session reports `supported: false` and the
 * caller falls back to the MediaRecorder voice-note flow
 * (`chat-voice-notes.ts`), since no browser-facing STT endpoint is
 * exposed today (honkbox STT is server-internal only).
 */

/** Callbacks for one dictation session. */
export interface DictationCallbacks {
  /** Interim (unstable) transcript fragment for the current utterance. */
  onInterim(text: string,): void;
  /** Final (committed) transcript fragment. */
  onFinal(text: string,): void;
  /** Recognition error name (e.g. `"not-allowed"`, `"network"`). */
  onError(error: string,): void;
  /** Recognition ended (stop, abort, error, or browser timeout). */
  onEnd(): void;
}

/** Handle for one dictation session. */
export interface DictationSession {
  /** False when no SpeechRecognition constructor is available. */
  readonly supported: boolean;
  /**
   * Begin listening.
   * @returns true when recognition started, false when unsupported.
   */
  start(): boolean;
  /** Stop gracefully; trailing final results may still arrive. */
  stop(): void;
  /** Abort immediately, discarding any interim/final results. */
  abort(): void;
}

/** Minimal structural view of one recognition alternative. */
interface SpeechAlternativeLike {
  transcript: string;
}

/** Minimal structural view of one recognition result. */
interface SpeechResultLike extends ArrayLike<SpeechAlternativeLike> {
  isFinal: boolean;
}

/** Minimal structural view of a recognition result event. */
interface SpeechRecognitionEventLike {
  resultIndex: number;
  results: ArrayLike<SpeechResultLike>;
}

/** Minimal structural view of a recognition error event. */
interface SpeechRecognitionErrorEventLike {
  error: string;
}

/** Minimal structural view of a SpeechRecognition instance. */
interface SpeechRecognitionLike {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  onresult: ((event: SpeechRecognitionEventLike,) => void) | null;
  onerror: ((event: SpeechRecognitionErrorEventLike,) => void) | null;
  onend: (() => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}

/** Constructor shape used by the adapter (real or mocked). */
export type SpeechRecognitionCtor = new() => SpeechRecognitionLike;

/**
 * Resolve the SpeechRecognition constructor for a scope, preferring the
 * standard name over the webkit-prefixed one.
 * @param scope - object to probe (defaults to `globalThis`)
 * @returns the constructor, or undefined when unsupported
 */
export function getSpeechRecognitionCtor(
  scope: object = globalThis,
): SpeechRecognitionCtor | undefined {
  const probe = scope as {
    SpeechRecognition?: unknown;
    webkitSpeechRecognition?: unknown;
  };

  const ctor = probe.SpeechRecognition ?? probe.webkitSpeechRecognition;
  return typeof ctor === "function"
    ? ctor as SpeechRecognitionCtor
    : undefined;
}

/**
 * Create a dictation session. An explicit `ctor: null` forces the
 * unsupported state (used by tests); omitting it feature-detects.
 * @param opts - callbacks plus optional constructor/language overrides
 * @returns the session handle
 */
export function createDictationSession(opts: {
  callbacks: DictationCallbacks;
  ctor?: SpeechRecognitionCtor | null;
  lang?: string;
  continuous?: boolean;
},): DictationSession {
  const ctor = opts.ctor === undefined
    ? getSpeechRecognitionCtor()
    : opts.ctor;

  if (!ctor) {
    return {
      supported: false,
      start: () => false,
      stop: () => undefined,
      abort: () => undefined,
    };
  }

  const recognition = new ctor();
  recognition.lang = opts.lang ?? "";
  recognition.continuous = opts.continuous ?? true;
  recognition.interimResults = true;

  let active = true;
  let ended = false;
  const finish = (): void => {
    if (ended) { return; }
    ended = true;
    active = false;
    opts.callbacks.onEnd();
  };

  recognition.onresult = (event,) => {
    if (!active) { return; }
    const finals: string[] = [];
    const interims: string[] = [];
    for (let i = event.resultIndex; i < event.results.length; i++) {
      const result = event.results[i];
      if (!result) { continue; }
      const transcript = result[0]?.transcript?.trim() ?? "";
      if (!transcript) { continue; }
      (result.isFinal ? finals : interims).push(transcript,);
    }

    if (finals.length > 0) { opts.callbacks.onFinal(finals.join(" ",),); }
    if (interims.length > 0) { opts.callbacks.onInterim(interims.join(" ",),); }
  };

  recognition.onerror = (event,) => {
    if (!active) { return; }
    opts.callbacks.onError(event.error,);
  };

  recognition.onend = finish;

  return {
    supported: true,
    start: () => {
      if (!active) { return false; }
      try {
        recognition.start();
      } catch {
        opts.callbacks.onError("start-failed",);
        return false;
      }

      return true;
    },
    stop: () => {
      try {
        recognition.stop();
      } catch {
        finish();
      }
    },
    abort: () => {
      active = false;
      try {
        recognition.abort();
      } catch {
        // Already ended; finish() below still settles the session.
      }

      finish();
    },
  };
}
