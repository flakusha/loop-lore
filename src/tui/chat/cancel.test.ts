// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Global key router behavior for in-flight sends: Esc/Ctrl+C cancel the turn
 * instead of exiting, q/quit fires cancel best effort before shutdown, and
 * idle Ctrl+C requires a second press inside the window.
 */
import { afterEach, beforeAll, describe, expect, it, } from "bun:test";
import { safeFetch, } from "../../utils";
import type { FetchResult, SafeFetchOptions, } from "../../utils/safe-fetch/types";
import { bindGlobalKeys, type KeyBindingHost, } from "../app-keys";
import { initThemeSync, KeybindingsManager, ProcessTerminal, setKeybindings, TUI, TUI_KEYBINDINGS, } from "../pi";
import { tick, } from "../test-support";
import { setFetch, } from "./api";
import { ChatWidget, } from "./index";

const realFetch = safeFetch;

interface Captured {
  url: string;
  options: SafeFetchOptions;
}

const calls: Captured[] = [];

function route(): void {
  setFetch(
    <T,>(url: string, options?: SafeFetchOptions,): Promise<FetchResult<T>> => {
      calls.push({ url, options: options ?? {}, },);
      return Promise.resolve({ ok: true, data: {} as T, status: 200, headers: new Headers(), },);
    },
  );
}

function build(): {
  host: KeyBindingHost;
  chat: ChatWidget;
  status: string[];
  log: { exits: number };
  tui: TUI;
  unbind: () => void;
} {
  const chat = new ChatWidget({ onRequestRender: () => {}, },);
  const tui = new TUI(new ProcessTerminal(),);
  const hidden = { isVisible: () => false, dismiss: () => false, };
  const status: string[] = [];
  const log = { exits: 0, };
  const host = {
    tui,
    chat,
    assets: { isVisible: () => false, toggle: () => {}, handleInput: () => {}, },
    battleLog: { ...hidden, hasEntries: () => false, show: () => {}, },
    chatPicker: hidden,
    harness: { ...hidden, show: () => {}, hide: () => {}, refresh: async () => {}, },
    models: { ...hidden, show: () => {}, hide: () => {}, },
    settings: { ...hidden, show: () => {}, hide: () => {}, },
    admin: { ...hidden, show: () => {}, hide: () => {}, },
    help: hidden,
    login: hidden,
    userKeys: hidden,
    claimSolo: hidden,
    search: hidden,
    notifications: hidden,
    messageActions: hidden,
    quickReact: hidden,
    isTyping: () => false,
    updateStatus: (msg: string,) => {
      status.push(msg,);
    },
    refreshProviderHealth: () => {},
    shutdown: (): never => {
      log.exits++;
      throw new Error("exit",);
    },
  } as unknown as KeyBindingHost;

  const unbind = bindGlobalKeys(host,);
  return { host, chat, status, log, tui, unbind, };
}

function activeSend(chat: ChatWidget, chatId: string,): { aborts: number } {
  const counter = { aborts: 0, };
  chat.setActiveSend({
    chatId,
    abort: () => {
      counter.aborts++;
    },
  },);

  return counter;
}

beforeAll(() => {
  initThemeSync();
},);

afterEach(() => {
  calls.length = 0;
  setFetch(realFetch,);
},);

describe("cancel send key bindings", () => {
  it("Esc cancels an in-flight send instead of exiting", async () => {
    setKeybindings(new KeybindingsManager(TUI_KEYBINDINGS,),);
    route();
    const { chat, status, log, tui, unbind, } = build();
    chat.setChatId("chat-1",);
    chat.isSending = true;
    const counter = activeSend(chat, "chat-1",);

    expect(() => tui.injectDebugInput("\x1b",)).not.toThrow();
    await tick();

    expect(log.exits,).toBe(0,);
    expect(counter.aborts,).toBe(1,);
    expect(status.at(-1,),).toBe("cancelling...",);
    const cancel = calls.find((call,) => call.url.endsWith("/api/v1/generation/cancel",));
    expect(cancel,).toBeDefined();
    expect(cancel?.options.method,).toBe("POST",);
    expect(cancel?.options.body,).toEqual({ chatId: "chat-1", },);
    unbind();
    tui.stop();
  });

  it("Ctrl+C cancels an in-flight send instead of exiting", async () => {
    setKeybindings(new KeybindingsManager(TUI_KEYBINDINGS,),);
    route();
    const { chat, log, tui, unbind, } = build();
    chat.setChatId("chat-1",);
    chat.isSending = true;
    const counter = activeSend(chat, "chat-1",);

    expect(() => tui.injectDebugInput("\x03",)).not.toThrow();
    await tick();

    expect(log.exits,).toBe(0,);
    expect(counter.aborts,).toBe(1,);
    unbind();
    tui.stop();
  });

  it("q while sending asks for cancel before shutdown", () => {
    setKeybindings(new KeybindingsManager(TUI_KEYBINDINGS,),);
    route();
    const { chat, log, tui, unbind, } = build();
    chat.setChatId("chat-1",);
    chat.isSending = true;
    const counter = activeSend(chat, "chat-1",);

    expect(() => tui.injectDebugInput("q",)).toThrow("exit",);
    expect(log.exits,).toBe(1,);
    expect(counter.aborts,).toBe(1,);
    unbind();
    tui.stop();
  });

  it("idle Ctrl+C requires a second press within the window to quit", () => {
    setKeybindings(new KeybindingsManager(TUI_KEYBINDINGS,),);
    route();
    const { status, log, tui, unbind, } = build();

    expect(() => tui.injectDebugInput("\x03",)).not.toThrow();
    expect(log.exits,).toBe(0,);
    expect(status.at(-1,),).toBe("Press Ctrl+C again to quit",);

    expect(() => tui.injectDebugInput("\x03",)).toThrow("exit",);
    expect(log.exits,).toBe(1,);
    unbind();
    tui.stop();
  });
});
