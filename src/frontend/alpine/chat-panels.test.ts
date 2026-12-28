// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, beforeEach, describe, expect, test, } from "bun:test";
import { chatPanels, collectAssistantToolCalls, } from "./chat-panels";

describe("collectAssistantToolCalls", () => {
  test("returns empty for no messages", () => {
    expect(collectAssistantToolCalls([],),).toEqual([],);
  });

  test("returns empty when no tool calls", () => {
    expect(collectAssistantToolCalls([{ id: "m1", },],),).toEqual([],);
  });

  test("flattens tool calls newest first", () => {
    const msgs = [
      { id: "m1", actor_name: "A", tool_calls: [{ function: { name: "f1", arguments: "{}", }, },], },
      {
        id: "m2",
        actor_name: "B",
        tool_calls: [{ function: { name: "f2", arguments: "{}", }, }, { function: { name: "f3", arguments: "{}", }, },],
      },
    ];

    const res = collectAssistantToolCalls(msgs,);
    expect(res.map((r,) => r.function.name),).toEqual(["f2", "f3", "f1",],);
    expect(res[0]?.actorId,).toBe("m2",);
    expect(res[0]?.actorName,).toBe("B",);
  });

  test("skips null tool_calls", () => {
    const msgs = [
      { id: "m1", tool_calls: null, },
      { id: "m2", tool_calls: [{ function: { name: "f", arguments: "x", }, },], },
    ];

    expect(collectAssistantToolCalls(msgs,).length,).toBe(1,);
  });

  test("caps at 20", () => {
    const calls = Array.from({ length: 25, }, (_, i,) => ({ function: { name: `f${i}`, arguments: "{}", }, }),);
    const msgs = [{ id: "m1", tool_calls: calls, },];
    expect(collectAssistantToolCalls(msgs,).length,).toBe(20,);
  });

  test("stops scanning once 20 calls are collected", () => {
    const older = {
      id: "older",
      get tool_calls(): { function: { name: string; arguments: string } }[] {
        throw new Error("should not scan older messages",);
      },
    };

    const calls = Array.from({ length: 20, }, (_, i,) => ({ function: { name: `f${i}`, arguments: "{}", }, }),);
    expect(collectAssistantToolCalls([older, { id: "newer", tool_calls: calls, },],),).toHaveLength(20,);
  });
});

interface UiFlags {
  showChatList: boolean;
  showGallery: boolean;
  showCharacterInfo: boolean;
  showMemoryPanel: boolean;
  showGmPanel: boolean;
  gmAssistantTab: string;
}

type Listener = (event: unknown,) => void;

class FakeMutationObserver {
  static instances: FakeMutationObserver[] = [];

  callback: () => void;
  observedTarget: unknown = null;
  observedOpts: unknown = null;
  disconnected = false;

  constructor(callback: () => void,) {
    this.callback = callback;
    FakeMutationObserver.instances.push(this,);
  }

  observe(target: unknown, opts: unknown,): void {
    this.observedTarget = target;
    this.observedOpts = opts;
  }

  disconnect(): void {
    this.disconnected = true;
  }
}

interface PanelState {
  registerPanelHandlers: () => void;
  unregisterPanelHandlers: () => void;
  $el: object;
  loadMemories: () => Promise<void>;
  openChatSettings: () => Promise<void>;
  continueMessage: (id: string,) => void;
  loadHarnessAssistantStatus?: () => Promise<void>;
  destroy: () => void;
}

const ui: UiFlags = {
  showChatList: false,
  showGallery: false,
  showCharacterInfo: false,
  showMemoryPanel: false,
  showGmPanel: false,
  gmAssistantTab: "",
};

const globals = globalThis as Record<string, unknown>;
const listeners = new Map<string, Listener>();
const removedListeners: { type: string; capture: boolean }[] = [];
const dispatched: string[] = [];
let containsEl = true;
let focusedMessageId: string | null = null;
let savedGlobals: Record<string, unknown> = {};

function makeState(): {
  state: PanelState;
  calls: {
    loadMemories: number;
    openChatSettings: number;
    continueMessage: string[];
    destroy: number;
    loadHarnessAssistantStatus: number;
  };
} {
  const calls = {
    loadMemories: 0,
    openChatSettings: 0,
    continueMessage: [] as string[],
    destroy: 0,
    loadHarnessAssistantStatus: 0,
  };

  const state = {
    ...chatPanels,
    $el: {},
    loadMemories: async () => {
      calls.loadMemories++;
    },
    openChatSettings: async () => {
      calls.openChatSettings++;
    },
    continueMessage: (id: string,) => {
      calls.continueMessage.push(id,);
    },
    loadHarnessAssistantStatus: async () => {
      calls.loadHarnessAssistantStatus++;
    },
    destroy: () => {
      calls.destroy++;
    },
  } as unknown as PanelState;

  return { state, calls, };
}

function fire(type: string, event: unknown,): void {
  const handler = listeners.get(type,);
  if (!handler) { throw new Error(`no listener registered for ${type}`,); }

  handler(event,);
}

beforeEach(() => {
  Object.assign(ui, {
    showChatList: false,
    showGallery: false,
    showCharacterInfo: false,
    showMemoryPanel: false,
    showGmPanel: false,
    gmAssistantTab: "",
  },);

  listeners.clear();
  removedListeners.length = 0;
  dispatched.length = 0;
  containsEl = true;
  focusedMessageId = null;
  FakeMutationObserver.instances = [];
  savedGlobals = {
    Alpine: globals.Alpine,
    document: globals.document,
    MutationObserver: globals.MutationObserver,
    dispatchEvent: globals.dispatchEvent,
  };

  globals.Alpine = { store: () => ui, };
  globals.MutationObserver = FakeMutationObserver;
  globals.dispatchEvent = (event: { type: string },) => {
    dispatched.push(event.type,);
    return true;
  };

  globals.document = {
    body: {},
    addEventListener: (type: string, handler: Listener,) => {
      listeners.set(type, handler,);
    },
    removeEventListener: (type: string, _handler: Listener, opts?: boolean | { capture?: boolean },) => {
      removedListeners.push({
        type,
        capture: typeof opts === "boolean" ? opts : opts?.capture === true,
      },);
    },
    contains: () => containsEl,
    querySelector: () => (focusedMessageId === null ? null : { dataset: { messageId: focusedMessageId, }, }),
  };
},);

afterEach(() => {
  for (const [key, value,] of Object.entries(savedGlobals,)) {
    if (value === undefined) {
      delete globals[key];
    } else {
      globals[key] = value;
    }
  }
},);

describe("chatPanels panel handlers", () => {
  test("register wires every panel listener and observes the body", () => {
    const { state, } = makeState();

    state.registerPanelHandlers();

    expect([...listeners.keys(),],).toEqual([
      "toggle-chat-list",
      "toggle-gallery",
      "toggle-character-info",
      "toggle-memory-panel",
      "open-chat-settings",
      "assistant-tab-opened",
      "click",
      "keydown",
    ],);

    const observer = FakeMutationObserver.instances[0]!;

    expect(observer.observedOpts,).toEqual({ childList: true, subtree: true, },);
    expect(observer.observedTarget,).toBe(globals.document && (globals.document as { body: unknown }).body,);
  });

  test("toggle handlers flip and set ui flags", () => {
    const { state, } = makeState();

    state.registerPanelHandlers();
    fire("toggle-chat-list", {},);
    fire("toggle-gallery", {},);
    fire("toggle-character-info", {},);

    expect(ui.showChatList,).toBe(true,);
    expect(ui.showGallery,).toBe(true,);
    expect(ui.showCharacterInfo,).toBe(true,);
    fire("toggle-chat-list", {},);
    expect(ui.showChatList,).toBe(false,);
  });

  test("memory toggle loads memories only when opening", () => {
    const { state, calls, } = makeState();

    state.registerPanelHandlers();
    fire("toggle-memory-panel", {},);
    expect(ui.showMemoryPanel,).toBe(true,);
    expect(calls.loadMemories,).toBe(1,);
    fire("toggle-memory-panel", {},);
    expect(ui.showMemoryPanel,).toBe(false,);
    expect(calls.loadMemories,).toBe(1,);
  });

  test("open-chat-settings handler delegates to openChatSettings", () => {
    const { state, calls, } = makeState();

    state.registerPanelHandlers();
    fire("open-chat-settings", {},);

    expect(calls.openChatSettings,).toBe(1,);
  });

  test("assistant-tab handler calls the harness slice when merged", () => {
    const { state, calls, } = makeState();

    state.registerPanelHandlers();
    fire("assistant-tab-opened", {},);

    expect(calls.loadHarnessAssistantStatus,).toBe(1,);
  });

  test("assistant-tab handler tolerates a missing harness slice", () => {
    const { state, } = makeState();
    delete state.loadHarnessAssistantStatus;

    state.registerPanelHandlers();
    expect(() => fire("assistant-tab-opened", {},)).not.toThrow();
  });

  test("clicking a sidebar close button closes only that panel", () => {
    const { state, } = makeState();
    ui.showGallery = true;
    ui.showCharacterInfo = true;
    ui.showChatList = true;
    const closeBtn = { closest: (sel: string,) => (sel === ".gallery-sidebar" ? {} : null), };
    const target = {
      closest: (sel: string,) => (sel.includes("gallery-sidebar",) ? closeBtn : null),
    };

    state.registerPanelHandlers();
    fire("click", { target, },);

    expect(ui.showGallery,).toBe(false,);
    expect(ui.showCharacterInfo,).toBe(true,);
    expect(ui.showChatList,).toBe(true,);
  });

  test("clicking the backdrop closes every panel", () => {
    const { state, } = makeState();
    ui.showGallery = true;
    ui.showCharacterInfo = true;
    ui.showChatList = true;
    ui.showMemoryPanel = true;
    const target = { closest: (sel: string,) => (sel === ".panel-backdrop" ? {} : null), };

    state.registerPanelHandlers();
    fire("click", { target, },);

    expect(ui.showGallery,).toBe(false,);
    expect(ui.showCharacterInfo,).toBe(false,);
    expect(ui.showChatList,).toBe(false,);
    expect(ui.showMemoryPanel,).toBe(false,);
  });

  test("escape closes panels in priority order", () => {
    const { state, } = makeState();
    state.registerPanelHandlers();
    const flags: (keyof UiFlags)[] = [
      "showGmPanel",
      "showChatList",
      "showGallery",
      "showCharacterInfo",
      "showMemoryPanel",
    ];

    ui.showChatList = true;
    ui.showGallery = true;
    ui.showCharacterInfo = true;
    ui.showMemoryPanel = true;
    ui.showGmPanel = true;

    // Each Escape press closes only the highest-priority open panel.
    for (const flag of flags) {
      fire("keydown", { key: "Escape", },);
      expect(ui[flag]!,).toBe(false,);
      const idx = flags.indexOf(flag,);

      for (const lower of flags.slice(idx + 1,)) { expect(ui[lower]!,).toBe(true,); }
    }
  });

  test("escape yields to the in-chat search bar", () => {
    const { state, } = makeState();
    (state as unknown as { _msgSearchOpen: boolean })._msgSearchOpen = true;
    state.registerPanelHandlers();
    ui.showChatList = true;
    fire("keydown", { key: "Escape", },);
    expect(ui.showChatList,).toBe(true,);
  });

  test("ctrl+j continues the focused message only when one is focused", () => {
    const { state, calls, } = makeState();
    state.registerPanelHandlers();
    fire("keydown", { key: "j", ctrlKey: true, },);
    expect(calls.continueMessage,).toEqual([],);
    focusedMessageId = "msg-9";
    fire("keydown", { key: "j", ctrlKey: true, },);
    expect(calls.continueMessage,).toEqual(["msg-9",],);
  });

  test("observer destroys the state once its element leaves the document", () => {
    const { state, calls, } = makeState();
    state.registerPanelHandlers();
    const observer = FakeMutationObserver.instances[0]!;

    observer.callback();
    expect(calls.destroy,).toBe(0,);
    containsEl = false;
    observer.callback();
    expect(calls.destroy,).toBe(1,);
  });

  test("unregister removes every listener and disconnects the observer", () => {
    const { state, } = makeState();
    state.registerPanelHandlers();
    state.unregisterPanelHandlers();

    expect(removedListeners.map((r,) => r.type),).toEqual([
      "toggle-chat-list",
      "toggle-gallery",
      "toggle-character-info",
      "toggle-memory-panel",
      "open-chat-settings",
      "assistant-tab-opened",
      "click",
      "keydown",
    ],);

    expect(removedListeners.find((r,) => r.type === "click")?.capture,).toBe(true,);
    expect(FakeMutationObserver.instances[0]!.disconnected,).toBe(true,);
  });

  test("unregister before register is a no-op", () => {
    const { state, } = makeState();

    expect(() => state.unregisterPanelHandlers()).not.toThrow();
    expect(removedListeners,).toEqual([],);
  });
});

describe("openGmAssistantTab global", () => {
  const openTab = () => (globalThis as Record<string, unknown>).openGmAssistantTab as (tab: string,) => void;

  test("opens the panel on the requested tab and announces the assistant tab", () => {
    openTab()("assistant",);

    expect(ui.gmAssistantTab,).toBe("assistant",);
    expect(ui.showGmPanel,).toBe(true,);
    expect(dispatched,).toEqual(["assistant-tab-opened",],);
  });

  test("re-invoking the open tab toggles the panel closed", () => {
    openTab()("assistant",);
    openTab()("assistant",);

    expect(ui.showGmPanel,).toBe(false,);
    expect(dispatched,).toEqual(["assistant-tab-opened",],);
  });

  test("switching to a non-assistant tab does not announce assistant-tab-opened", () => {
    openTab()("gm",);

    expect(ui.gmAssistantTab,).toBe("gm",);
    expect(ui.showGmPanel,).toBe(true,);
    expect(dispatched,).toEqual([],);
  });

  test("no-ops when Alpine is unavailable", () => {
    delete globals.Alpine;

    expect(() => openTab()("assistant",)).not.toThrow();
    expect(ui.showGmPanel,).toBe(false,);
  });

  test("swallows a throwing store", () => {
    globals.Alpine = {
      store: () => {
        throw new Error("not ready",);
      },
    };

    expect(() => openTab()("gm",)).not.toThrow();
    expect(ui.showGmPanel,).toBe(false,);
  });
});
