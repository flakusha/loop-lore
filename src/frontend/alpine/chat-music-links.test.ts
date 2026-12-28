import { afterEach, expect, mock, test as bunTest, } from "bun:test";
import { describeOrSkip, ISOLATED, } from "../../test-utils/isolate-only";
import { chatMusicLinks, } from "./chat-music-links";

const test = bunTest.serial;

let fetchHandler: ((url: string, opts: RequestInit,) => Response | Promise<Response>) | null = null;

if (ISOLATED) {
  mock.module("./htmx", () => ({
    apiFetch: async (url: string, opts?: RequestInit,) => {
      if (!fetchHandler) { return new Response("{}", { status: 200, },); }
      return fetchHandler(url, opts ?? {},);
    },
  }),);
}

afterEach(() => {
  fetchHandler = null;
},);

describeOrSkip("chatMusicLinks — post-await chat switch guard", () => {
  test("does not clear the input or reload links after switching chats mid-flight", async () => {
    const gate = Promise.withResolvers<Response>();
    fetchHandler = () => gate.promise;
    const state = {
      activeChat: "chat-a" as string | null,
      _musicLinkUrl: "https://example.com/song",
      _musicLinkError: "",
      _musicLinkSaving: true,
      _musicLinks: [],
      _musicLinksLoading: false,
      loadMusicLinks: mock(async () => {},),
    };

    const pending = chatMusicLinks.addMusicLink!.call(state,);
    state.activeChat = "chat-b";
    gate.resolve(Response.json({ ok: true, },),);
    await pending;

    expect(state._musicLinkUrl,).toBe("https://example.com/song",);
    expect(state._musicLinkError,).toBe("",);
    // The stale save leaves the switched-to chat's saving flag alone.
    expect(state._musicLinkSaving,).toBe(true,);
    expect(state.loadMusicLinks,).not.toHaveBeenCalled();
  });
},);
