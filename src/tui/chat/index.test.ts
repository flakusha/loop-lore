// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * ChatWidget (pi-tui): transcript rows, typing placeholder, submission
 * dispatch (send / /image / /upload), completion strip + Tab, and focus
 * requests. Pure component — the setFetch seam of chat/api backs the network
 * paths.
 */
import { afterEach, beforeEach, describe, expect, it, } from "bun:test";
import { rmSync, } from "node:fs";
import { join, } from "node:path";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { type Component, KeybindingsManager, setKeybindings, TUI_KEYBINDINGS, } from "../pi";
import { stripRows, tick, until, } from "../test-support";
import { setFetch, } from "./api";
import { BattleHistory, } from "./battle-history";
import { ChatWidget, } from "./index";
import type { ChatWidgetOptions, } from "./types";
import { setFetch as setVnFetch, } from "./vn-prompts";

const realFetch = safeFetch;
const calls: { url: string; options: SafeFetchOptions }[] = [];

function ok<T,>(data: T,): Promise<FetchResult<T>> {
  return Promise.resolve({ ok: true, data, status: 200, headers: new Headers(), },);
}

function route(): void {
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      if (url.endsWith("/messages",)) {
        return ok({ id: "m-1", assistantMessage: { id: "m-2", content: "hi", }, } as T,);
      }

      if (url.includes("/commands",)) {
        return ok({ data: [{ name: "help", }, { name: "halt", },], } as T,);
      }

      if (url.endsWith("/generation/image",)) {
        return ok({ data: [{ id: "a-1", filename: "out.png", },], } as T,);
      }

      if (url.endsWith("/assets",) && options?.method === "POST") {
        return ok({ id: "up-1", } as T,);
      }

      if (url.includes("/voice-notes",) && options?.method === "POST") {
        return ok({ id: "vn-1", } as T,);
      }

      return ok({} as T,);
    },
  );
}

beforeEach(() => {
  setKeybindings(new KeybindingsManager(TUI_KEYBINDINGS,),);
  route();
},);

afterEach(() => {
  calls.length = 0;
  setFetch(realFetch,);
  setVnFetch(realFetch,);
},);

function build(overrides: ChatWidgetOptions = {},): ChatWidget {
  return new ChatWidget({ onRequestRender: () => {}, ...overrides, },);
}

describe("ChatWidget transcript", () => {
  it("addMessage appends a formatted row", () => {
    const chat = build();
    chat.addMessage({ id: "m1", role: "user", content: "hello", },);
    expect(chat.transcriptLines,).toEqual(["{bold}user{/bold}: hello",],);
    expect(chat.itemCount,).toBe(1,);
  });

  it("prefers actorName over role", () => {
    const chat = build();
    chat.addMessage({ id: "m2", role: "assistant", content: "hi", actorName: "Alice", },);
    expect(chat.transcriptLines,).toEqual(["{bold}Alice{/bold}: hi",],);
  });

  it("setMessages replaces the transcript wholesale", () => {
    const chat = build();
    chat.setMessages([
      { id: "1", role: "user", content: "one", },
      { id: "2", role: "assistant", content: "two", },
    ],);

    expect(chat.itemCount,).toBe(2,);
    chat.clearMessages();
    expect(chat.itemCount,).toBe(0,);
  });

  it("prependMessages puts an older page above and drops rows already present", () => {
    const chat = build();
    chat.setMessages([
      { id: "2", role: "assistant", content: "two", },
      { id: "3", role: "user", content: "three", },
    ],);

    chat.prependMessages([
      { id: "1", role: "user", content: "one", },
      { id: "2", role: "assistant", content: "two", },
    ],);

    expect(chat.messages.map((message,) => message.id),).toEqual(["1", "2", "3",],);
    expect(chat.transcriptLines,).toEqual([
      "{bold}user{/bold}: one",
      "{bold}assistant{/bold}: two",
      "{bold}user{/bold}: three",
    ],);

    // A page already fully present is a no-op, never a duplicate.
    chat.prependMessages([{ id: "1", role: "user", content: "one", },],);
    expect(chat.messages,).toHaveLength(3,);
  });

  it("showTyping/hideTyping keep exactly one placeholder, removed by row", () => {
    const chat = build();
    chat.addMessage({ id: "1", role: "user", content: "one", },);
    chat.showTyping();
    chat.showTyping(); // second call replaces, not duplicates
    expect(chat.itemCount,).toBe(2,);
    chat.addMessage({ id: "2", role: "assistant", content: "two", },);
    chat.hideTyping();
    expect(chat.transcriptLines,).toEqual([
      "{bold}user{/bold}: one",
      "{bold}assistant{/bold}: two",
    ],);
  });

  it("showError appends a red error row", () => {
    const chat = build();
    chat.showError("boom",);
    expect(chat.transcriptLines[0],).toContain("{red-fg}⚠ Error: boom{/red-fg}",);
    expect(chat.itemCount,).toBe(1,);
  });

  it("resolving a numbered prompt removes only its rows when a stream row follows", async () => {
    const vnRoute = <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      if (url.includes("/vn-choices?sceneIndex=0",)) {
        return ok({ choices: [{ id: "c-1", label: "Open the door", },], } as T,);
      }

      if (url.includes("/vn-questions?sceneIndex=0",)) {
        return ok({ questions: [], } as T,);
      }

      if (url.endsWith("/vn-choices/c-1/select",)) {
        return ok({ choice: { label: "Opened", }, } as T,);
      }

      return ok({} as T,);
    };

    setFetch(vnRoute,);
    setVnFetch(vnRoute,);

    const chat = build();
    chat.setChatId("chat-1",);
    await chat.refreshVnPrompts();

    const promptRow = "{bold}{magenta-fg}Choice 1){/magenta-fg}{/bold} Open the door: Open the door";
    const streamRow = "{cyan-fg}draft reply{/cyan-fg}";
    expect(chat.transcriptLines,).toEqual([promptRow,],);

    // A live stream row takes over the tail after the prompt block was rendered.
    chat.setStreamContent("draft reply",);
    expect(chat.transcriptLines,).toEqual([promptRow, streamRow,],);

    chat.input.setValue("1",);
    chat.input.submit();
    await tick(4,);

    expect(chat.transcriptLines,).toEqual([
      streamRow,
      "{bold}system{/bold}: Choice selected: Opened",
    ],);
  });

  it("shows thinking in its own dim row without touching the assistant row", () => {
    const chat = build();
    chat.setThinkingContent("pondering",);
    expect(chat.transcriptLines,).toEqual(["{gray}✻ thinking: pondering{/gray}",],);

    chat.setThinkingContent("still {pondering}",);
    expect(chat.transcriptLines,).toEqual(["{gray}✻ thinking: still {open}pondering{close}{/gray}",],);

    chat.setStreamContent("draft reply",);
    expect(chat.transcriptLines,).toEqual([
      "{gray}✻ thinking: still {open}pondering{close}{/gray}",
      "{cyan-fg}draft reply{/cyan-fg}",
    ],);

    chat.setThinkingContent(null,);
    expect(chat.transcriptLines,).toEqual(["{cyan-fg}draft reply{/cyan-fg}",],);

    chat.setStreamContent(null,);
    expect(chat.transcriptLines,).toEqual([],);
  });

  it("render lays out transcript, strip and framed input", () => {
    const chat = build();
    chat.setBodyHeight(10,);
    chat.addMessage({ id: "1", role: "user", content: "hello", },);
    const rows = stripRows(chat.render(40,),);
    expect(rows.length,).toBeLessThanOrEqual(10,);
    expect(rows.join("\n",),).toContain("user: hello",);
    expect(rows.at(-3,),).toContain("┌",); // input frame top
    expect(rows.at(-1,),).toContain("└",); // input frame bottom
  });

  it("reflows wrapped transcript rows on width change while keeping tagged source", () => {
    const chat = build();
    chat.setBodyHeight(30,);
    chat.addMessage({ id: "1", role: "user", content: "word ".repeat(20,).trim(), },);
    expect(chat.transcriptLines,).toHaveLength(1,);
    expect(chat.transcriptLines[0],).toContain("{bold}user{/bold}: ",);

    const narrow = stripRows(chat.render(20,),);
    const wide = stripRows(chat.render(60,),);
    const wordRows = (rows: string[],): number => rows.filter((row,) => row.includes("word",)).length;

    expect(wordRows(narrow,),).toBeGreaterThan(wordRows(wide,),);
    expect(narrow.join("\n",),).toContain("word",);
    expect(wide.join("\n",),).toContain("word",);
    expect(chat.transcriptLines,).toHaveLength(1,);
  });
});

describe("ChatWidget submission", () => {
  it("Enter sends the trimmed value and clears the input", async () => {
    const chat = build({ sessionToken: "tok", },);
    chat.setChatId("chat-1",);
    await tick();

    chat.input.setValue("  hello  ",);
    chat.input.submit();
    await tick(2,);

    expect(calls.some((call,) => call.url.endsWith("/chat-1/messages",) && call.options.method === "POST"),).toBe(
      true,
    );

    expect(chat.input.getValue(),).toBe("",);
    expect(chat.messages.map((m,) => m.content),).toContain("hello",);
  });

  it("blank submissions dispatch nothing", async () => {
    const chat = build();
    chat.setChatId("chat-1",);
    chat.input.setValue("   ",);
    chat.input.submit();
    await tick();
    expect(calls,).toEqual([],);
  });

  it("submissions while a send is in flight are ignored", async () => {
    const { promise, resolve, } = Promise.withResolvers<void>();
    setFetch(<T,>(): Promise<FetchResult<T>> => promise.then(() => ok({} as T,)));

    const chat = build();
    chat.setChatId("chat-1",);
    chat.input.setValue("first",);
    chat.input.submit();
    chat.input.setValue("second",);
    chat.input.submit();
    await tick();

    expect(chat.isSending,).toBe(true,);
    expect(chat.input.getValue(),).toBe("second",);

    resolve();
    await tick(2,);
    expect(chat.isSending,).toBe(false,);
  });

  it("/image dispatches the image flow and reports in-transcript", async () => {
    const refreshed: number[] = [];
    const chat = build({ onAssetsRefresh: () => refreshed.push(1,), },);
    chat.setChatId("chat-1",);
    await tick();

    chat.input.setValue("/image a castle",);
    chat.input.submit();
    // The image flow chains the fetch -> transcript report across async
    // stages; poll the observable rather than settling a fixed tick count.
    await until(() => chat.transcriptLines.some((row,) => row.includes("Image ready: out.png",)));

    expect(refreshed,).toHaveLength(1,);
    expect(chat.transcriptLines.some((row,) => row.includes("Image ready: out.png",)),).toBe(true,);
  });

  it("/asset-delete without an id shows usage and does not fetch", async () => {
    const chat = build();
    chat.input.setValue("/delasset",);
    chat.input.submit();
    await tick();

    expect(calls.some((c,) => c.options.method === "DELETE"),).toBe(false,);
    expect(chat.transcriptLines.some((row,) => row.includes("Usage: /asset-delete",)),).toBe(true,);
  });

  it("/asset-delete removes the asset and reports in-transcript", async () => {
    const refreshed: number[] = [];
    const chat = build({ onAssetsRefresh: () => refreshed.push(1,), },);
    chat.input.setValue("/asset-delete asset-9",);
    chat.input.submit();
    await until(() => chat.transcriptLines.some((row,) => row.includes("Deleted asset asset-9",)));

    expect(refreshed,).toHaveLength(1,);
    const call = calls.find((c,) => c.options.method === "DELETE");
    expect(call?.url,).toContain("/api/v1/assets/asset-9",);
  });

  it("/upload links the asset when a linker is wired", async () => {
    const linked: string[] = [];
    const chat = build({
      linkAsset: async (assetId,) => {
        linked.push(assetId,);
        return true;
      },
    },);

    chat.setChatId("chat-1",);
    await tick();

    const uploadPath = join(
      import.meta.dir,
      `../../.tmp/upload-fixture-${process.pid}-${Date.now()}.txt`,
    );

    try {
      await Bun.write(uploadPath, "payload",);
      chat.input.setValue(`/upload ${uploadPath}`,);
      chat.input.submit();
      // The flow chains readUploadFile -> fetch -> linkAsset -> addMessage,
      // so it needs more settling than the single-request paths: poll the
      // observable instead of a blind fixed-round settle.
      await until(() => linked.length > 0);
    } finally {
      rmSync(uploadPath, { force: true, },);
    }

    expect(linked,).toEqual(["up-1",],);
    expect(chat.transcriptLines.some((row,) => row.includes("Uploaded up-1",)),).toBe(true,);
  });

  it("/voice-note uploads then sends a mic message with the voice-note attachment", async () => {
    const chat = build({ sessionToken: "tok", },);
    chat.setChatId("chat-1",);
    await tick();

    const notePath = join(
      import.meta.dir,
      `../../.tmp/voice-note-fixture-${process.pid}-${Date.now()}.wav`,
    );

    try {
      await Bun.write(notePath, "RIFFpayload",);
      chat.input.setValue(`/voice-note ${notePath}`,);
      chat.input.submit();
      await until(() => chat.messages.some((m,) => m.content === "🎙"));
    } finally {
      rmSync(notePath, { force: true, },);
    }

    const upload = calls.find((c,) => c.url.includes("/voice-notes",));
    expect(upload?.options.method,).toBe("POST",);
    expect(upload?.url,).toContain("/api/v1/chats/chat-1/voice-notes",);

    const sent = calls.find((c,) => c.url.endsWith("/chat-1/messages",) && c.options.method === "POST");
    const body = JSON.stringify(sent?.options.body ?? "",);
    expect(body,).toContain("🎙",);
    expect(body,).toContain("vn-1",);
    expect(body,).toContain("voice-note",);
  });
});

describe("ChatWidget focus + completion", () => {
  it("focusInput asks the host to focus the input field", () => {
    const focused: Component[] = [];
    const chat = build({ onFocusRequest: (target,) => focused.push(target,), },);
    chat.focusInput();
    expect(focused.at(-1,),).toBe(chat.input,);
    expect(chat.isInputFocused(),).toBe(true,);
  });

  it("Tab with no completion switches input <-> transcript", () => {
    const focused: Component[] = [];
    const chat = build({ onFocusRequest: (target,) => focused.push(target,), },);
    chat.handleTab();
    expect(chat.isInputFocused(),).toBe(false,);
    expect(focused.at(-1,),).toBe(chat.transcript,);
    chat.handleTab();
    expect(chat.isInputFocused(),).toBe(true,);
    expect(focused.at(-1,),).toBe(chat.input,);
  });

  it("Tab cycles the slash-command strip once a `/` is typed", async () => {
    const chat = build();
    chat.setChatId("chat-1",);
    await tick(2,);

    chat.input.handleInput("/",);
    chat.input.handleInput("h",);
    await tick(2,);

    const withHint = stripRows(chat.render(60,),).join("\n",);
    expect(withHint,).toContain("/help",);

    chat.handleTab(); // cycles instead of switching focus
    expect(chat.isInputFocused(),).toBe(true,);
  });

  it("setChatId clears the transcript and notifies the host", () => {
    const changed: string[] = [];
    const chat = build({ onChatChange: (chatId,) => changed.push(chatId,), },);
    chat.addMessage({ id: "1", role: "user", content: "old", },);
    chat.setChatId("chat-9",);
    expect(changed,).toEqual(["chat-9",],);
    expect(chat.itemCount,).toBe(0,);
    expect(chat.getChatId(),).toBe("chat-9",);
  });

  it("empty-string session tokens run anonymous", () => {
    const chat = build({ sessionToken: "", },);
    expect(chat.sessionToken,).toBeUndefined();
  });
});

describe("ChatWidget battle cards", () => {
  const summaryText = ["**Combat over - the party win!**", "Rounds: 3 - Combatants: 2 - Survivors: 1",].join("\n",);

  function terminalPayload() {
    return {
      battleId: "battle-1",
      battle: {
        id: "battle-1",
        status: "completed",
        round: 3,
        log: [{ type: "attack", description: "Hero hits the Ogre", critical: false, },],
      },
      summary: {
        battleId: "battle-1",
        over: true,
        winner: "player" as const,
        rounds: 3,
        survivors: ["Hero",],
        fallen: ["Ogre",],
        lines: ["**Combat over - the party win!**", "Rounds: 3 - Combatants: 2 - Survivors: 1",],
      },
    };
  }

  it("renders a remembered terminal battle as exactly one card", () => {
    const chat = build();
    chat.rememberBattlePayload(terminalPayload(), summaryText,);
    chat.setMessages([{ id: "m-1", role: "system", content: summaryText, },],);
    const rows = chat.transcriptLines.join("\n",);
    expect(rows.match(/Victory/g,),).toHaveLength(1,);
    expect(rows,).toContain("[b] battle log (1)",);
    expect(rows,).not.toContain("{bold}system{/bold}: **Combat over",);
  });

  it("leaves an active battle message unchanged", () => {
    const chat = build();
    const active = "**Battle started!**\n\nCombatants: Hero, Ogre";
    chat.setMessages([{ id: "m-1", role: "system", content: active, },],);
    expect(chat.transcriptLines,).toEqual([
      `{bold}system{/bold}: {bold}Battle started!{/bold}\nCombatants: Hero, Ogre`,
    ],);
  });

  it("keeps card rows attached when an older page is prepended", () => {
    const chat = build();
    chat.rememberBattlePayload(terminalPayload(), summaryText,);
    chat.setMessages([{ id: "m-2", role: "system", content: summaryText, },],);
    chat.prependMessages([{ id: "m-1", role: "user", content: "older", },],);
    expect(chat.transcriptLines[0],).toContain("older",);
    expect(chat.transcriptLines[1],).toContain("Victory",);
  });

  it("forgets remembered battles when the chat switches", () => {
    const chat = build();
    chat.rememberBattlePayload(terminalPayload(), summaryText,);
    chat.setChatId("chat-2",);
    chat.setMessages([{ id: "m-1", role: "system", content: summaryText, },],);
    expect(chat.transcriptLines.join("\n",),).not.toContain("Victory",);
  });

  it("renders a history card from a metadata pointer when no live payload is remembered", () => {
    const chat = build();
    const metadata = JSON.stringify({ battle: { id: "battle-9", v: 1, }, },);
    chat.setMessages([{ id: "m-1", role: "system", content: summaryText, metadata, },],);
    const rows = chat.transcriptLines.join("\n",);
    expect(rows,).toContain("Victory",);
    expect(rows,).toContain("[b] battle log",);
    expect(rows,).not.toContain("{bold}system{/bold}: **Combat over",);
    expect(chat.battleHistory.entries().map((entry,) => entry.battleId),).toEqual(["battle-9",],);
  });

  it("keeps the plain text row when the pointer is invalid or null", () => {
    for (const metadata of ["{not json", null,]) {
      const chat = build();
      chat.setMessages([{ id: "m-1", role: "system", content: summaryText, metadata, },],);
      expect(chat.transcriptLines,).toEqual([
        `{bold}system{/bold}: {bold}Combat over - the party win!{/bold}\nRounds: 3 - Combatants: 2 - Survivors: 1`,
      ],);
    }
  });

  it("fetches a history log once when the overlay opens it, then caches the payload", async () => {
    const chat = build();
    chat.setChatId("chat-1",);
    chat.setMessages([
      {
        id: "m-1",
        role: "system",
        content: summaryText,
        metadata: JSON.stringify({ battle: { id: "battle-9", v: 1, }, },),
      },
    ],);

    const urls: string[] = [];
    setFetch(<T,>(url: string,) => {
      urls.push(url,);
      return ok({
        battleId: "battle-9",
        battle: {
          id: "battle-9",
          status: "completed",
          round: 3,
          log: [{ type: "attack", description: "Hero hits", critical: false, },],
        },
        summary: {
          battleId: "battle-9",
          over: true,
          winner: "player",
          rounds: 3,
          survivors: ["Hero",],
          fallen: [],
          lines: ["**Combat over - the party win!**",],
        },
      } as T,);
    },);

    await chat.battleHistory.ensure("battle-9",);
    expect(urls,).toHaveLength(1,);
    expect(urls[0],).toContain("/api/v1/battle/battle-9",);
    expect(chat.battleHistory.state("battle-9",).status,).toBe("loaded",);
    expect(chat.battleHistory,).toBeInstanceOf(BattleHistory,);

    await chat.battleHistory.ensure("battle-9",);
    expect(urls,).toHaveLength(1,);
  });

  it("keeps a failed history fetch terminal instead of retrying", async () => {
    const chat = build();
    chat.setChatId("chat-1",);
    const urls: string[] = [];
    setFetch(<T,>(url: string,) => {
      urls.push(url,);
      return Promise.resolve({
        ok: false,
        error: new Error("missing",),
        status: 404,
        headers: new Headers(),
      } as FetchResult<T>,);
    },);

    await chat.battleHistory.ensure("battle-9",);
    await expect(chat.battleHistory.ensure("battle-9",),).resolves.toBeUndefined();
    expect(urls,).toHaveLength(1,);
    expect(chat.battleHistory.state("battle-9",),).toEqual({ status: "failed", message: "HTTP 404", },);
  });

  it("drops a history response that lands after the chat switched", async () => {
    const chat = build();
    chat.setChatId("chat-1",);
    setFetch(<T,>() => ok({ battleId: "battle-9", } as T,));

    const pending = chat.battleHistory.ensure("battle-9",);
    chat.setChatId("chat-2",);
    await pending;
    expect(chat.battleHistory.state("battle-9",).status,).toBe("not-requested",);
  });
});

describe("ChatWidget transcript copy + selection", () => {
  const SEED = [
    { id: "m1", role: "user", content: "hello", },
    { id: "m2", role: "assistant", content: "**first reply**", },
    { id: "m3", role: "user", actorName: "Alice", content: "follow up", },
    { id: "m4", role: "assistant", content: "last answer", },
  ];

  function seeded(writer: (data: string,) => void,) {
    let renders = 0;
    const chat = build({
      clipboardWriter: writer,
      onRequestRender: () => renders++,
    },);

    chat.setMessages(SEED,);
    const snapshot = structuredClone(chat.messages,);
    return { chat, snapshot, renders: () => renders, };
  }

  function copiedText(sequences: string[],): string {
    const match = /^\x1b\]52;c;([A-Za-z0-9+/=]+)\x07$/.exec(sequences.at(-1,) ?? "",);
    expect(match,).not.toBeNull();
    return Buffer.from(match![1]!, "base64",).toString("utf8",);
  }

  it("y copies the last assistant message without mutating messages", () => {
    const sequences: string[] = [];
    const { chat, snapshot, renders, } = seeded((data,) => {
      sequences.push(data,);
    },);

    const before = renders();
    chat.input.handleInput("y",); // input is focused: editor takes it, no copy
    expect(sequences,).toHaveLength(0,);

    chat.handleTab();
    chat.transcript.handleInput("y",);
    expect(copiedText(sequences,),).toBe("last answer",);
    expect(chat.messages,).toEqual(snapshot,);
    expect(stripRows(chat.render(60,),).join("\n",),).toContain("Copied message to clipboard.",);
    expect(renders(),).toBeGreaterThan(before,);
  });

  it("Y copies the user-visible transcript text", () => {
    const sequences: string[] = [];
    const { chat, snapshot, } = seeded((data,) => {
      sequences.push(data,);
    },);

    chat.handleTab();
    chat.transcript.handleInput("Y",);
    expect(copiedText(sequences,),).toBe(
      "user: hello\nassistant: **first reply**\nAlice: follow up\nassistant: last answer",
    );

    expect(chat.messages,).toEqual(snapshot,);
  });

  it("reports clipboard failures in the strip", () => {
    const { chat, } = seeded(() => {
      throw new Error("broken pipe",);
    },);

    chat.handleTab();
    chat.transcript.handleInput("y",);
    expect(stripRows(chat.render(60,),).join("\n",),).toContain("Clipboard failed: broken pipe",);
  });

  it("copies the selected message after [/] navigation and shows a row marker", () => {
    const sequences: string[] = [];
    const { chat, } = seeded((data,) => {
      sequences.push(data,);
    },);

    chat.handleTab();
    chat.transcript.handleInput("[",);
    expect(chat.selectedMessageId,).toBe("m3",);
    expect(chat.render(60,).some((row,) => row.includes("▌",) && row.includes("follow up",)),).toBe(true,);

    chat.transcript.handleInput("[",);
    expect(chat.selectedMessageId,).toBe("m2",);
    chat.transcript.handleInput("]",);
    expect(chat.selectedMessageId,).toBe("m3",);
    chat.transcript.handleInput("y",);
    expect(copiedText(sequences,),).toBe("follow up",);
    expect(chat.render(60,).filter((row,) => row.includes("▌",)),).toHaveLength(1,);
  });

  it("g/G select the first/latest messages and scroll them into view with chrome rows", () => {
    const { chat, } = seeded(() => {},);
    chat.addToolRow("tool summary",);
    chat.showError("oops",);
    chat.setBodyHeight(9,);
    chat.render(40,);
    chat.handleTab();
    chat.transcript.handleInput("g",);
    expect(chat.selectedMessageId,).toBe("m1",);
    expect(chat.transcript.scroll.getScrollOffset(),).toBe(0,);
    expect(chat.render(40,).some((row,) => row.includes("▌",) && row.includes("hello",)),).toBe(true,);

    chat.transcript.handleInput("G",);
    expect(chat.selectedMessageId,).toBe("m4",);
    expect(chat.render(40,).some((row,) => row.includes("▌",) && row.includes("last answer",)),).toBe(true,);
    // Chrome rows never become selectable messages.
    for (let i = 0; i < 6; i++) { chat.transcript.handleInput("[",); }
    expect(chat.selectedMessageId,).toBe("m1",);
  });

  it("clears selection on chat switch, clearMessages and setMessages", () => {
    const { chat, } = seeded(() => {},);
    chat.handleTab();
    chat.transcript.handleInput("[",);
    expect(chat.selectedMessageId,).toBe("m3",);

    chat.setChatId("chat-2",);
    expect(chat.selectedMessageId,).toBeNull();
    chat.setMessages(SEED,);
    chat.transcript.handleInput("[",);
    expect(chat.selectedMessageId,).toBe("m3",);
    chat.clearMessages();
    expect(chat.selectedMessageId,).toBeNull();
  });
});
