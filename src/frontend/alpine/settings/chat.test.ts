import { describe, expect, test, } from "bun:test";
import { chatPreferencePayload, writeChatPreferenceLocals, } from "./chat";

const FLAGS = { enterToSend: false, autoScroll: true, inlinePreview: false, detailLevel: "Basic", };

describe("chat preference sharing", () => {
  test("the local and server writes cover the same four keys", () => {
    const written = new Map<string, string>();
    const original = globalThis.localStorage;
    try {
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

      writeChatPreferenceLocals(FLAGS,);
      expect(Array.from(written.keys(),),).toEqual([
        "chat-enter-to-send",
        "chat-auto-scroll",
        "chat-inline-preview",
        "chat-detail-level",
      ],);

      expect(written.get("chat-enter-to-send",),).toBe("0",);
      expect(written.get("chat-inline-preview",),).toBe("0",);

      expect(chatPreferencePayload(FLAGS,),).toEqual({
        enterToSend: false,
        autoScroll: true,
        inlinePreview: false,
        detailLevel: "Basic",
      },);
    } finally {
      Object.defineProperty(globalThis, "localStorage", { value: original, configurable: true, },);
    }
  });
});
