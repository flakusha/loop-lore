// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Tests for the prompt-template slice's Author's Note draft/save/clear:
 *   loadPromptTemplate seeds the draft from `authorNoteOverride`
 *   saveAuthorNote PUTs `authorNote` (null when the draft is blank)
 *
 * `apiFetch` is a direct ESM binding, so `fetch` is stubbed and the real
 * request chain runs (same approach as chat-settings.test.ts).
 */
import "./i18n.test-helper";
import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { chatPromptTemplate, } from "./chat-prompt-template";

interface FetchCall {
  url: string;
  method: string;
  body: string | null;
}

const originalFetch = globalThis.fetch;

let calls: FetchCall[] = [];
let handler: () => Promise<Response> = async () => Response.json({},);
let toasts: { type: string; message: string }[] = [];

beforeEach(() => {
  calls = [];
  toasts = [];
  handler = async () => Response.json({},);
  globalThis.fetch = ((input: string | URL | Request, init?: RequestInit,) => {
    const url = typeof input === "string" ? input : String(input,);
    const method = init?.method ?? "GET";
    const body = typeof init?.body === "string" ? init.body : null;
    calls.push({ url, method, body, },);
    return handler();
  }) as unknown as typeof fetch;
},);

afterEach(() => {
  globalThis.fetch = originalFetch;
},);

interface Host {
  [key: string]: unknown;
  activeChat: string | null;
  reloads: number;
}

/** Build the Alpine scope for the prompt-template slice with a dispatch stub. */
function freshHost(overrides: Partial<Host> = {},): Host {
  const host: Host = { activeChat: "chat-1", reloads: 0, };
  Object.assign(host, chatPromptTemplate,);
  Object.assign(host, {
    $dispatch: (_event: string, detail?: unknown,) => {
      const payload = detail as { type?: string; message?: string } | undefined;
      toasts.push({ type: payload?.type ?? "", message: payload?.message ?? "", },);
    },
    loadPromptTemplate: async () => {
      host.reloads += 1;
    },
  },);

  Object.assign(host, overrides,);

  return host;
}

/** Bind a slice method to the fixture host (the module types it against ChatState). */
function bind<K extends keyof typeof chatPromptTemplate,>(name: K, host: Host,) {
  return (chatPromptTemplate[name] as (this: Host,) => Promise<void>).call(host,);
}

describe("chatPromptTemplate.saveAuthorNote", () => {
  test("saves the trimmed note and reloads the preview", async () => {
    const host = freshHost();
    host._authorNoteDraft = "  be terse  ";
    await bind("saveAuthorNote", host,);

    expect(calls,).toHaveLength(1,);
    expect(calls[0]!.url,).toBe("/api/v1/chats/chat-1",);
    expect(calls[0]!.method,).toBe("PUT",);
    expect(JSON.parse(calls[0]!.body!,),).toEqual({ authorNote: "be terse", },);
    expect(host.reloads,).toBe(1,);
    expect(toasts,).toEqual([{ type: "success", message: "Author's note saved", },],);
  });

  test("clears the note when the draft is blank", async () => {
    const host = freshHost();
    host._authorNoteDraft = "   ";
    await bind("saveAuthorNote", host,);

    expect(JSON.parse(calls[0]!.body!,),).toEqual({ authorNote: null, },);
    expect(toasts,).toEqual([{ type: "success", message: "Author's note cleared", },],);
  });
});

describe("chatPromptTemplate.loadPromptTemplate author note draft", () => {
  test("seeds the draft from the chat override", async () => {
    handler = async () => Response.json({ override: null, authorNoteOverride: "chat note", },);
    const host = freshHost();
    await bind("loadPromptTemplate", host,);

    expect(calls[0]!.url,).toBe("/api/v1/chats/chat-1/prompt-template",);
    expect(host._authorNoteDraft,).toBe("chat note",);
  });

  test("seeds an empty draft when there is no override", async () => {
    handler = async () => Response.json({ override: null, authorNoteOverride: null, },);
    const host = freshHost({ _authorNoteDraft: "stale", },);
    await bind("loadPromptTemplate", host,);

    expect(host._authorNoteDraft,).toBe("",);
  });
});
