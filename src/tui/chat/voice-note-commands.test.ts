// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** Unit tests for the TUI voice-note commands and multipart wrappers. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch as setApiFetch, } from "./api";
import type { ChatHost, ChatMessage, } from "./types";
import {
  dispatchVoiceNoteCommand,
  setFetch,
  transcribeFile,
  uploadVoiceNote,
  VOICE_NOTE_COMMANDS,
} from "./voice-note-commands";

/** Calls recorded by the injected client. */
const calls: Array<{ url: string; options: SafeFetchOptions }> = [];

/** Respond to every call with one shared payload. */
function stub(data: unknown,): void {
  const fn = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
    calls.push({ url, options: options ?? {}, },);
    return Promise.resolve({ ok: true, data: data as T, status: 200, headers: new Headers(), },);
  };

  setFetch(fn,);
  setApiFetch(fn,);
}

/** Minimal host capturing transcript lines and errors. */
function makeHost(chatId: string | null = "chat-1",): ChatHost & { shown: string[]; errors: string[] } {
  const shown: string[] = [];
  const errors: string[] = [];
  const noop = (): void => {};
  return {
    requestRender: noop,
    chatId,
    messages: [] as ChatMessage[],
    isSending: false,
    sessionToken: undefined,
    sendTimeoutMs: 300_000,
    addMessage: (message: ChatMessage,) => shown.push(message.content,),
    setMessages: noop,
    scrollToBottom: noop,
    showTyping: noop,
    hideTyping: noop,
    showError: (message: string,) => errors.push(message,),
    shown,
    errors,
  };
}

/** Write a small audio fixture and return its path. */
async function audioFixture(name: string,): Promise<string> {
  const path = `/tmp/voice-note-test-${crypto.randomUUID()}-${name}`;
  await Bun.write(path, new Uint8Array([1, 2, 3, 4,],),);
  return path;
}

afterEach(() => {
  calls.length = 0;
  setFetch(safeFetch,);
  setApiFetch(safeFetch,);
},);

describe("voice-note API wrappers", () => {
  it("uploads ogg with the allowlisted mime and returns the asset id", async () => {
    stub({ id: "asset-9", },);
    const path = await audioFixture("note.ogg",);

    const result = await uploadVoiceNote("chat-1", path, undefined,);

    expect(result,).toEqual({ ok: true, data: "asset-9", },);
    expect(calls.map((call,) => `${call.options.method ?? "GET"} ${call.url}`),).toEqual([
      "POST http://localhost:3000/api/v1/chats/chat-1/voice-notes",
    ],);

    const body = calls[0]!.options.body as FormData;
    const file = body.get("file",) as File;
    expect(file.type,).toBe("audio/ogg",);
    expect(file.name,).toContain(".ogg",);
  });

  it("rejects unsupported extensions before any fetch", async () => {
    stub({ id: "asset-9", },);

    const result = await uploadVoiceNote("chat-1", "/tmp/note.txt", undefined,);

    expect(result.ok,).toBe(false,);
    expect(calls,).toHaveLength(0,);
  });

  it("transcribes wav and returns the transcript text", async () => {
    stub({ transcript: "hello world", },);
    const path = await audioFixture("note.wav",);

    const result = await transcribeFile("chat-1", path, undefined,);

    expect(result,).toEqual({ ok: true, data: "hello world", },);
    expect(calls[0]!.url,).toEndWith("/voice-notes/transcribe",);
  });

  it("transcribe refuses non-wav files before any fetch", async () => {
    stub({ transcript: "x", },);
    const path = await audioFixture("note.ogg",);

    const result = await transcribeFile("chat-1", path, undefined,);

    expect(result.ok,).toBe(false,);
    expect(calls,).toHaveLength(0,);
  });
});

describe("dispatchVoiceNoteCommand", () => {
  it("prints the asset id after upload", async () => {
    stub({ id: "asset-9", },);
    const host = makeHost();
    const path = await audioFixture("note.ogg",);

    expect(await dispatchVoiceNoteCommand(host, `/voice-note ${path}`,),).toBe(true,);
    expect(host.shown.join("\n",),).toContain("asset-9",);
    expect(host.errors,).toHaveLength(0,);
  });

  it("prints the transcript after transcription", async () => {
    stub({ transcript: "spoken words", },);
    const host = makeHost();
    const path = await audioFixture("note.wav",);

    expect(await dispatchVoiceNoteCommand(host, `/transcribe ${path}`,),).toBe(true,);
    expect(host.shown,).toContain("spoken words",);
  });

  it("usage-errors without a path and without an open chat", async () => {
    stub({},);
    const host = makeHost();

    expect(await dispatchVoiceNoteCommand(host, "/voice-note",),).toBe(true,);
    expect(host.errors[0],).toContain("Usage: /voice-note",);

    const noChat = makeHost(null,);
    expect(await dispatchVoiceNoteCommand(noChat, "/transcribe /tmp/note.wav",),).toBe(true,);
    expect(noChat.errors[0],).toContain("Open a chat first",);
    expect(calls,).toHaveLength(0,);
  });

  it("ignores unowned commands", async () => {
    stub({},);
    const host = makeHost();

    expect(await dispatchVoiceNoteCommand(host, "/voice-notes",),).toBe(false,);
    expect(await dispatchVoiceNoteCommand(host, "/turn",),).toBe(false,);
  });

  it("advertises both client commands", () => {
    expect(VOICE_NOTE_COMMANDS.map((c,) => c.name),).toEqual(["voice-note", "transcribe",],);
  });
});
