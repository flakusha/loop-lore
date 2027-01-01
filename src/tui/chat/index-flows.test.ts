// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, } from "../../utils/safe-fetch/types";
import { setFetch, } from "./api";
import type { FlowHost, } from "./index-flows";
import { generateImageFlow, generationStatusFlow, uploadFlow, voiceNoteFlow, } from "./index-flows";
import type { ChatMessage, } from "./types";

function makeHost(overrides: Partial<FlowHost> = {},): FlowHost & { messages: ChatMessage[]; errors: string[] } {
  const messages: ChatMessage[] = [];
  const errors: string[] = [];
  return {
    chatId: "c1",
    sessionToken: "tok",
    showTyping(): void {},
    hideTyping(): void {},
    showError(message: string,): void {
      errors.push(message,);
    },
    addMessage(message: ChatMessage,): void {
      messages.push(message,);
    },
    generateImage: async () => ({
      ok: true,
      assets: [{ id: "1", url: "u", filename: "pic.png", mimeType: "image/png", },],
    }),
    uploadAsset: async () => ({ ok: true, assetId: "a1", }),
    uploadVoiceNote: async () => ({ ok: true, assetId: "v1", }),
    handleSend: async () => {},
    messages,
    errors,
    ...overrides,
  };
}

afterEach(() => {
  setFetch(safeFetch,);
},);

function stubGenerationRoutes(): void {
  setFetch(async (): Promise<FetchResult<never>> => ({
    ok: true,
    status: 200,
    data: {
      count: 2,
      isAdmin: true,
      resources: [],
      isActive: false,
      attemptId: null,
      lastSeq: 0,
      generation: null,
    } as never,
    headers: new Headers(),
  }));
}

describe("index-flows", () => {
  it("generateImageFlow reports the generated asset in-transcript", async () => {
    const host = makeHost();
    let refreshed = false;
    await generateImageFlow(host, "a cat", undefined, () => {
      refreshed = true;
    },);

    expect(host.messages[0]?.content,).toContain("Image ready: pic.png",);
    expect(host.errors,).toEqual([],);
    expect(refreshed,).toBe(true,);
  });

  it("generationStatusFlow prints active count and chat status", async () => {
    stubGenerationRoutes();
    const host = makeHost();
    await generationStatusFlow(host, "",);
    expect(host.messages[0]?.content,).toContain("This chat: idle",);
    expect(host.errors,).toEqual([],);
  });

  it("uploadFlow reports an unlinked upload inline", async () => {
    const host = makeHost();
    let refreshed = false;
    await uploadFlow(host, "/tmp/f.png", () => {
      refreshed = true;
    }, async () => false,);

    expect(host.messages[0]?.content,).toContain("Uploaded a1 but linking to this chat failed",);
    expect(host.errors,).toEqual([],);
    expect(refreshed,).toBe(true,);
  });

  it("voiceNoteFlow sends the note as a mic attachment after upload", async () => {
    const sent: string[] = [];
    const host = makeHost({
      handleSend: async (text: string,) => {
        sent.push(text,);
      },
    },);

    await voiceNoteFlow(host, "/tmp/n.wav",);
    expect(sent,).toEqual(["🎙",],);
    expect(host.errors,).toEqual([],);
  });

  it("generateImageFlow surfaces a generation failure without a transcript line", async () => {
    const host = makeHost({
      generateImage: async () => ({ ok: false, error: "quota blown", }),
    },);

    let refreshed = false;
    await generateImageFlow(host, "a cat", undefined, () => {
      refreshed = true;
    },);

    expect(host.errors,).toEqual(["quota blown",],);
    expect(host.messages,).toEqual([],);
    expect(refreshed,).toBe(false,);
  });

  it("uploadFlow links the asset and reports the sidebar hint", async () => {
    const host = makeHost();
    const linked: string[] = [];
    await uploadFlow(host, "/tmp/f.png", () => {}, async (assetId: string,) => {
      linked.push(assetId,);
      return true;
    },);

    expect(linked,).toEqual(["a1",],);
    expect(host.messages[0]?.content,).toContain("Uploaded a1 — Enter in the F2 sidebar attaches it to this chat.",);
    expect(host.errors,).toEqual([],);
  });

  it("uploadFlow without a link callback reports the unlinked id inline", async () => {
    const host = makeHost();
    await uploadFlow(host, "/tmp/f.png", () => {},);

    expect(host.messages[0]?.content,).toContain("Uploaded a1 but linking to this chat failed",);
    expect(host.errors,).toEqual([],);
  });

  it("voiceNoteFlow surfaces an upload failure and never sends", async () => {
    const sent: string[] = [];
    const host = makeHost({
      uploadVoiceNote: async () => ({ ok: false, error: "too large", }),
      handleSend: async (text: string,) => {
        sent.push(text,);
      },
    },);

    await voiceNoteFlow(host, "/tmp/n.wav",);
    expect(host.errors,).toEqual(["too large",],);
    expect(sent,).toEqual([],);
  });
});
