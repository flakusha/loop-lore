import { beforeAll, describe, expect, it, mock, } from "bun:test";
import type { AuxCallResult, } from "../aux-pipeline/types";
import { createLogger, } from "../logger";
import { describeOrSkip, ISOLATED, } from "../test-utils/isolate-only";
import {
  deriveChatTitleFallback,
  isUntitledChatName,
  suggestChatTitle,
  titleUntitledChatFromFirstMessage,
} from "./title-suggest";

const callAuxMock = mock<() => Promise<AuxCallResult | null>>(() => Promise.resolve(null,));
// Hoisted above imports: title-suggest binds the stubbed callAux.
// Gated: bun's mock.module is process-global — unguarded, later files in a
// shared-process `bun test src/` run resolve ../aux-pipeline to this stub
// (BUG 9c8bea1 cross-file contamination). Canonical gates run --isolate.
if (ISOLATED) {
  mock.module("../aux-pipeline", () => ({ callAux: callAuxMock, }),);
}

beforeAll(() => {
  createLogger({ level: "error", },);
},);

const noAuxConfig = {
  generation: {
    defaultProvider: "mock-provider",
    defaultModels: { "mock-provider": "mock-model", },
    modelRoles: {},
  },
} as any;

const mockDb = {} as any;

describe("deriveChatTitleFallback", () => {
  it("trims and collapses whitespace", () => {
    expect(deriveChatTitleFallback("  hello   world\n\tfoo ",),).toBe("hello world foo",);
  });

  it("returns 'New chat' on empty input", () => {
    expect(deriveChatTitleFallback("",),).toBe("New chat",);
    expect(deriveChatTitleFallback("   \n\t  ",),).toBe("New chat",);
  });

  it("slices long text to 40 chars with ellipsis", () => {
    const long = "a".repeat(100,);
    const result = deriveChatTitleFallback(long,);
    expect(result,).toBe(`${"a".repeat(40,)}…`,);
  });

  it("leaves 40-char text untouched", () => {
    const exact = "a".repeat(40,);
    expect(deriveChatTitleFallback(exact,),).toBe(exact,);
  });
});

describeOrSkip("suggestChatTitle (fallback)", () => {
  it("falls back when AUX returns null", async () => {
    const result = await suggestChatTitle({
      config: noAuxConfig,
      db: mockDb,
      firstMessage: "Tell me about the haunted castle",
    },);

    expect(result,).toBe("Tell me about the haunted castle",);
  });

  it("falls back to 'New chat' on empty first message", async () => {
    const result = await suggestChatTitle({
      config: noAuxConfig,
      db: mockDb,
      firstMessage: "   ",
    },);

    expect(result,).toBe("New chat",);
  });
},);

describeOrSkip("suggestChatTitle (mocked AUX)", () => {
  function auxResult(content: string,) {
    return {
      content,
      model: "m",
      provider: "p",
      latencyMs: 1,
      promptTokens: 1,
      completionTokens: 1,
    };
  }

  it("returns AUX content trimmed", async () => {
    callAuxMock.mockResolvedValue(auxResult("  The Haunted Castle  ",),);
    const result = await suggestChatTitle({
      config: noAuxConfig,
      db: mockDb,
      firstMessage: "Tell me about the haunted castle",
    },);

    expect(result,).toBe("The Haunted Castle",);
  });

  it("caps long AUX content at 60 chars", async () => {
    callAuxMock.mockResolvedValue(auxResult("b".repeat(100,),),);
    const result = await suggestChatTitle({
      config: noAuxConfig,
      db: mockDb,
      firstMessage: "hello",
    },);

    expect(result,).toBe(`${"b".repeat(60,)}…`,);
  });

  it("falls back when AUX returns null", async () => {
    callAuxMock.mockResolvedValue(null,);
    const result = await suggestChatTitle({
      config: noAuxConfig,
      db: mockDb,
      firstMessage: "Explore the dark forest",
    },);

    expect(result,).toBe("Explore the dark forest",);
  });

  it("never rejects when AUX throws", async () => {
    callAuxMock.mockRejectedValue(new Error("aux down",),);
    const result = await suggestChatTitle({
      config: noAuxConfig,
      db: mockDb,
      firstMessage: "Explore the dark forest",
    },);

    expect(result,).toBe("Explore the dark forest",);
  });
},);

describe("isUntitledChatName", () => {
  it("treats null, empty, and the placeholder as untitled", () => {
    expect(isUntitledChatName(null,),).toBe(true,);
    expect(isUntitledChatName("",),).toBe(true,);
    expect(isUntitledChatName("New Chat",),).toBe(true,);
    expect(isUntitledChatName("My Campaign",),).toBe(false,);
  });
});

describeOrSkip("titleUntitledChatFromFirstMessage", () => {
  function mockChatDb(captured: { name?: string; wheres?: unknown[] }, fail = false,) {
    return {
      updateTable: () => ({
        set: (values: { name: string },) => {
          captured.name = values.name;
          const wheres: unknown[] = [];
          const chain = {
            where: (lhs: unknown, op?: unknown, rhs?: unknown,) => {
              wheres.push(op === undefined ? lhs : [lhs, op, rhs,],);
              return chain;
            },
            execute: async () => {
              if (fail) { throw new Error("db down",); }
              captured.wheres = wheres;
            },
          };

          return chain;
        },
      }),
    } as any;
  }

  /** Evaluate the CAS predicate against a fake expression builder. */
  function evalCasPredicate(wheres: unknown[],): { column: string; op: string; value: unknown } | undefined {
    for (const w of wheres) {
      if (typeof w !== "function") { continue; }
      const fakeEb = (column: string, op: string, value: unknown,) => ({ column, op, value, });
      return (w as (eb: typeof fakeEb,) => { column: string; op: string; value: unknown })(fakeEb,);
    }

    return undefined;
  }

  it("titles an untitled group chat from the first message", async () => {
    callAuxMock.mockResolvedValue(null,);
    const captured: { name?: string } = {};
    await titleUntitledChatFromFirstMessage({
      config: noAuxConfig,
      db: mockChatDb(captured,),
      chatId: "chat-1",
      chatRecord: { name: "New Chat", mode: "group", },
      firstMessage: "Explore the dark forest",
    },);

    expect(captured.name,).toBe("Explore the dark forest",);
  });

  it("skips already-titled chats", async () => {
    const captured: { name?: string } = {};
    await titleUntitledChatFromFirstMessage({
      config: noAuxConfig,
      db: mockChatDb(captured,),
      chatId: "chat-1",
      chatRecord: { name: "My Campaign", mode: "group", },
      firstMessage: "hello",
    },);

    expect(captured.name,).toBeUndefined();
  });

  it("skips direct chats (rule-based rename owns them)", async () => {
    const captured: { name?: string } = {};
    await titleUntitledChatFromFirstMessage({
      config: noAuxConfig,
      db: mockChatDb(captured,),
      chatId: "chat-1",
      chatRecord: { name: "New Chat", mode: "direct", },
      firstMessage: "hello",
    },);

    expect(captured.name,).toBeUndefined();
  });

  it("keeps a rename that happened during the suggestion window", async () => {
    callAuxMock.mockResolvedValue(null,);
    const captured: { name?: string; wheres?: unknown[] } = {};
    await titleUntitledChatFromFirstMessage({
      config: noAuxConfig,
      db: mockChatDb(captured,),
      chatId: "chat-1",
      chatRecord: { name: "New Chat", mode: "group", },
      firstMessage: "Explore the dark forest",
    },);

    // The UPDATE must carry the CAS predicate on the untitled name, so a
    // user rename during the AUX call is not clobbered.
    const cas = evalCasPredicate(captured.wheres ?? [],);
    expect(cas,).toEqual({ column: "name", op: "in", value: ["New Chat", "", "New Chat",], },);
  });

  it("never rejects when the update fails", async () => {
    callAuxMock.mockResolvedValue(null,);
    await titleUntitledChatFromFirstMessage({
      config: noAuxConfig,
      db: mockChatDb({}, true,),
      chatId: "chat-1",
      chatRecord: { name: null, mode: "group", },
      firstMessage: "hello",
    },);
  });
},);
