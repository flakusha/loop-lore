import { describe, expect, test, } from "bun:test";
import { uiSettingDefaults, } from "../../../../packages/core/src/config/sections/user-settings";
import { chat, chatPreferencePayload, writeChatPreferenceLocals, } from "./chat";

const FLAGS = {
  enterToSend: false,
  autoScroll: true,
  inlinePreview: false,
  detailLevel: "Basic",
  tablesAsCards: false,
};

/** Swap in an in-memory localStorage and return the restore callback. */
function mockLocalStorage(written: Map<string, string>,): () => void {
  const original = globalThis.localStorage;
  Object.defineProperty(globalThis, "localStorage", {
    value: {
      clear: () => written.clear(),
      getItem: (key: string,) => written.get(key,) ?? null,
      key: () => null,
      get length() {
        return written.size;
      },
      removeItem: (key: string,) => {
        written.delete(key,);
      },
      setItem: (key: string, value: string,) => {
        written.set(key, value,);
      },
    },
    configurable: true,
  },);

  return () => {
    Object.defineProperty(globalThis, "localStorage", { value: original, configurable: true, },);
  };
}

describe("chat preference sharing", () => {
  test("the local and server writes cover the same five keys", () => {
    const written = new Map<string, string>();
    const restore = mockLocalStorage(written,);
    try {
      writeChatPreferenceLocals(FLAGS,);
      expect(Array.from(written.keys(),),).toEqual([
        "chat-enter-to-send",
        "chat-auto-scroll",
        "chat-inline-preview",
        "chat-detail-level",
        "chat-tables-as-cards",
      ],);

      expect(written.get("chat-enter-to-send",),).toBe("0",);
      expect(written.get("chat-inline-preview",),).toBe("0",);
      expect(written.get("chat-tables-as-cards",),).toBe("0",);

      expect(chatPreferencePayload(FLAGS,),).toEqual({
        enterToSend: false,
        autoScroll: true,
        inlinePreview: false,
        detailLevel: "Basic",
        tablesAsCards: false,
      },);
    } finally {
      restore();
    }
  });

  test("tables-as-cards defaults to off", () => {
    expect(uiSettingDefaults().tablesAsCards,).toBe(false,);
  });

  test("enabling tables-as-cards writes the mirror and server payload", () => {
    const written = new Map<string, string>();
    const restore = mockLocalStorage(written,);
    try {
      const flags = { ...FLAGS, tablesAsCards: true, };
      writeChatPreferenceLocals(flags,);
      expect(written.get("chat-tables-as-cards",),).toBe("1",);
      expect(chatPreferencePayload(flags,),).toEqual({
        enterToSend: false,
        autoScroll: true,
        inlinePreview: false,
        detailLevel: "Basic",
        tablesAsCards: true,
      },);
    } finally {
      restore();
    }
  });

  test("disabling tables-as-cards clears the preference back to off", () => {
    const written = new Map<string, string>([["chat-tables-as-cards", "1",],],);
    const restore = mockLocalStorage(written,);
    try {
      writeChatPreferenceLocals({ ...FLAGS, tablesAsCards: false, },);
      expect(written.get("chat-tables-as-cards",),).toBe("0",);
      expect(chatPreferencePayload({ ...FLAGS, tablesAsCards: false, },).tablesAsCards,).toBe(
        false,
      );
    } finally {
      restore();
    }
  });

  test("saveChat persists the tables-as-cards flag through the settings composition", async () => {
    const written = new Map<string, string>();
    const restore = mockLocalStorage(written,);
    try {
      let saved: Record<string, unknown> | undefined;
      const api = Object.assign(chat(), {
        ...FLAGS,
        tablesAsCards: true,
        localInferenceOptIn: false,
        persistSettings: async (payload: Record<string, unknown>,) => {
          saved = payload;
        },
      },);

      await api.saveChat?.();
      expect(written.get("chat-tables-as-cards",),).toBe("1",);
      expect(saved?.tablesAsCards,).toBe(true,);
      expect(saved?.detailLevel,).toBe("Basic",);
    } finally {
      restore();
    }
  });
});
