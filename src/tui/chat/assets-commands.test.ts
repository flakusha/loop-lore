// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** `/assets` flow: chat-linked asset listing, empty state, and error paths. */
import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { setFetch, } from "./api";
import { deleteAssetFlow, listAssetsFlow, tryHandleAssetDeleteCommand, } from "./assets-commands";
import type { ChatWidget, } from "./index";
import type { ChatMessage, } from "./types";

const realFetch = safeFetch;

function stub(data: unknown, status = 200,): void {
  setFetch(
    <T,>(_url: string, _options?: SafeFetchOptions,): Promise<FetchResult<T>> =>
      Promise.resolve(
        status === 200
          ? { ok: true, data: data as T, status, headers: new Headers(), }
          : { ok: false, error: new Error("boom",), status, headers: new Headers(), },
      ),
  );
}

function host(chatId?: string,) {
  const errors: string[] = [];
  const messages: ChatMessage[] = [];
  const chat = {
    chatId,
    sessionToken: "tok-1",
    showError: (message: string,) => errors.push(message,),
    addMessage: (message: ChatMessage,) => messages.push(message,),
  } as unknown as ChatWidget;

  return { chat, errors, messages, };
}

afterEach(() => {
  setFetch(realFetch,);
},);

describe("listAssetsFlow", () => {
  it("shows an error when no chat is active", async () => {
    const { chat, errors, messages, } = host(undefined,);
    await listAssetsFlow(chat,);
    expect(errors,).toEqual(["No active chat.",],);
    expect(messages,).toHaveLength(0,);
  });

  it("shows an error when the assets request fails", async () => {
    stub({ error: "boom", }, 500,);
    const { chat, errors, messages, } = host("chat-9",);
    await listAssetsFlow(chat,);
    expect(errors,).toEqual(["Failed to load assets (HTTP 500)",],);
    expect(messages,).toHaveLength(0,);
  });

  it("reports when no assets are linked", async () => {
    stub({ data: [], },);
    const { chat, errors, messages, } = host("chat-9",);
    await listAssetsFlow(chat,);
    expect(errors,).toHaveLength(0,);
    expect(messages[0]?.content,).toBe("No assets linked to this chat.",);
  });

  it("lists linked assets with their raw links", async () => {
    stub({
      data: [
        { id: "a/1", filename: "pic.png", mime_type: "image/png", },
        { id: "a2", asset_type: "audio", },
      ],
    },);

    const { chat, errors, messages, } = host("chat-9",);
    await listAssetsFlow(chat,);
    expect(errors,).toHaveLength(0,);
    expect(messages[0]?.content,).toBe(
      "Chat assets (2):\n- a/1  pic.png [image/png]  /api/v1/assets/a%2F1/raw\n" +
        "- a2  (unnamed) [audio]  /api/v1/assets/a2/raw",
    );
  });
});

describe("deleteAssetFlow", () => {
  it("reports usage when no asset id is supplied", async () => {
    const { chat, errors, } = host("chat-9",);
    await deleteAssetFlow(chat, "", () => {},);
    expect(errors[0],).toContain("Usage: /asset-delete",);
  });

  it("deletes the asset and invokes the refresh callback", async () => {
    stub({},);
    const { chat, errors, messages, } = host("chat-9",);
    let refreshed = 0;
    await deleteAssetFlow(chat, "a1", () => {
      refreshed++;
    },);

    expect(errors,).toHaveLength(0,);
    expect(refreshed,).toBe(1,);
    expect(messages[0]?.content,).toBe("Deleted asset a1",);
  });
});

describe("tryHandleAssetDeleteCommand", () => {
  it("ignores other commands", () => {
    expect(tryHandleAssetDeleteCommand(host("chat-9",).chat, "/assets", () => {},),).toBe(false,);
  });
});
