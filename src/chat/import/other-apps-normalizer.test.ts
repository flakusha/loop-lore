// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { normalizeChatImport, } from "./normalizer";
import type { ImportedChat, ImportParseResult, } from "./types";

function expectOk(result: ImportParseResult,): ImportedChat {
  if (!result.ok) { throw new Error(`expected a parse, got: ${result.error}`,); }
  return result.value;
}

describe("normalizeChatImport — KoboldLite/KoboldCPP", () => {
  test("imports actions as messages and preserves author note / name", () => {
    const doc = {
      chat_name: "Kobold Tavern",
      memory: "World memory",
      authorsnote: "Stay in character.",
      actions: ["Hello there!", "General Kenobi.",],
      actions_metadata: {
        "0": { is_user: true, name: "You", },
        "1": { is_user: false, name: "Bot", },
      },
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,), "kobold.json",),);

    expect(imported.format,).toBe("kobold",);
    expect(imported.name,).toBe("Kobold Tavern",);
    expect(imported.authorNote,).toBe("Stay in character.",);
    expect(imported.messages.map((m,) => [m.role, m.isUser, m.content, m.speaker,]),).toEqual([
      ["user", true, "Hello there!", "You",],
      ["character", false, "General Kenobi.", "Bot",],
    ],);

    expect(imported.warnings.some((w,) => w.includes("memory/authorsnote/worldinfo",)),).toBe(true,);
  });
});

describe("normalizeChatImport — Jan", () => {
  test("imports Jan thread export with thread_id/object markers", () => {
    const doc = {
      object: "thread",
      name: "Jan chat",
      messages: [
        {
          id: "msg_1",
          object: "thread.message",
          thread_id: "thread_1",
          role: "user",
          content: [{ type: "text", text: { value: "Hi Jan", annotations: [], }, },],
          created_at: 1700000000,
        },
        {
          id: "msg_2",
          object: "thread.message",
          thread_id: "thread_1",
          role: "assistant",
          content: [{ type: "text", text: { value: "Hello!", annotations: [], }, },],
          created_at: 1700000005,
          model: "gpt-4o-mini",
        },
        {
          id: "msg_3",
          object: "thread.message",
          thread_id: "thread_1",
          role: "assistant",
          content: [{ type: "tool_calls", tool_calls: [], }, {
            type: "text",
            text: { value: "Done.", annotations: [], },
          },],
          created_at: 1700000010,
        },
      ],
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,), "jan.json",),);

    expect(imported.format,).toBe("jan",);
    expect(imported.name,).toBe("Jan chat",);
    expect(imported.messages.map((m,) => [m.role, m.isUser, m.content,]),).toEqual([
      ["user", true, "Hi Jan",],
      ["character", false, "Hello!",],
      ["character", false, "Done.",],
    ],);

    expect(imported.messages[1]!.sourceId,).toBe("msg_2",);
    expect(imported.messages[1]!.modelId,).toBe("gpt-4o-mini",);
    expect(imported.warnings.some((w,) => w.toLowerCase().includes("tool",)),).toBe(true,);
  });
});

describe("normalizeChatImport — RisuAI", () => {
  test("imports RisuAI message array with char/user roles", () => {
    const doc = {
      type: "risuChat",
      name: "Risu chat",
      note: "A note",
      localLore: [{ name: "lore", },],
      message: [
        { role: "user", data: "Hello", time: 1700000000000, chatId: "m1", },
        {
          role: "char",
          data: "Hi!",
          time: 1700000005000,
          name: "Risu",
          chatId: "m2",
          generationInfo: { model: "x", },
        },
      ],
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,), "risu.json",),);

    expect(imported.format,).toBe("risuai",);
    expect(imported.name,).toBe("Risu chat",);
    expect(imported.authorNote,).toBe("A note",);
    expect(imported.messages.map((m,) => [m.role, m.isUser, m.content, m.speaker,]),).toEqual([
      ["user", true, "Hello", "User",],
      ["character", false, "Hi!", "Risu",],
    ],);

    expect(imported.warnings.some((w,) => w.includes("lore/memory",)),).toBe(true,);
  });
});

describe("normalizeChatImport — Character.AI", () => {
  test("imports Character.AI messages with is_human flag", () => {
    const doc = {
      character: { name: "Aria", },
      messages: [
        { id: "c1", text: "Hi there", is_human: true, name: "User", send_date: "2024-01-01T00:00:00Z", },
        {
          id: "c2",
          text: "Hello, traveler.",
          is_human: false,
          name: "Aria",
          send_date: "2024-01-01T00:00:05Z",
          src: { name: "Aria", },
        },
      ],
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,), "cai.json",),);

    expect(imported.format,).toBe("characterai",);
    expect(imported.name,).toBe("Aria",);
    expect(imported.messages.map((m,) => [m.role, m.isUser, m.content, m.speaker,]),).toEqual([
      ["user", true, "Hi there", "User",],
      ["character", false, "Hello, traveler.", "Aria",],
    ],);

    expect(imported.warnings.some((w,) => w.toLowerCase().includes("source/attachment",)),).toBe(true,);
  });

  test("imports top-level Character.AI array export", () => {
    const doc = [
      { text: "Hi", is_human: true, name: "You", },
      { text: "Hey", is_human: false, name: "Char", },
    ];

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,), "cai-array.json",),);
    expect(imported.format,).toBe("characterai",);
    expect(imported.messages.length,).toBe(2,);
  });
});

describe("normalizeChatImport — Chub", () => {
  test("imports Chub chat export with characterId marker", () => {
    const doc = {
      characterId: 12345,
      name: "Chub chat",
      messages: [
        { id: "m1", role: "user", content: "Hello", createdAt: "2024-01-01T00:00:00Z", name: "User", },
        {
          id: "m2",
          role: "assistant",
          content: "Greetings.",
          createdAt: "2024-01-01T00:00:03Z",
          name: "Bot",
          modelId: "gpt",
        },
      ],
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,), "chub.json",),);

    expect(imported.format,).toBe("chub",);
    expect(imported.name,).toBe("Chub chat",);
    expect(imported.messages.map((m,) => [m.role, m.isUser, m.content, m.modelId,]),).toEqual([
      ["user", true, "Hello", null,],
      ["character", false, "Greetings.", "gpt",],
    ],);
  });
});

describe("normalizeChatImport — Agnaistic/common JSON/JSONL", () => {
  test("imports Agnaistic-style JSON with msg/userId fields", () => {
    const doc = {
      kind: "agnaistic-chat",
      name: "Agnaistic chat",
      messages: [
        { _id: "a1", msg: "Hi", userId: "u1", createdAt: "2024-01-01T00:00:00Z", name: "User", role: "user", },
        {
          _id: "a2",
          msg: "Hello",
          characterId: "c1",
          createdAt: "2024-01-01T00:00:01Z",
          name: "Bot",
          role: "assistant",
        },
      ],
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,), "agnai.json",),);

    expect(imported.format,).toBe("agnaistic",);
    expect(imported.messages.map((m,) => [m.role, m.isUser, m.content, m.sourceId,]),).toEqual([
      ["user", true, "Hi", "a1",],
      ["character", false, "Hello", "a2",],
    ],);
  });

  test("imports generic role+content JSONL", () => {
    const jsonl = [
      JSON.stringify({ role: "user", content: "Line one", },),
      JSON.stringify({ role: "assistant", content: "Line two", name: "Bot", },),
    ].join("\n",);

    const imported = expectOk(normalizeChatImport(jsonl, "generic.jsonl",),);

    expect(imported.format,).toBe("agnaistic",);
    expect(imported.messages.map((m,) => [m.role, m.isUser, m.content,]),).toEqual([
      ["user", true, "Line one",],
      ["character", false, "Line two",],
    ],);
  });
});

describe("normalizeChatImport — other-app detection safety", () => {
  test("does not mis-detect loop-lore/SillyTavern/OpenWebUI formats", () => {
    const loopLore = JSON.stringify({
      chat: { name: "x", type: "direct", mode: "direct", },
      messages: [
        { role: "user", author: "U", content: "hi", created_at: "2024-01-01 00:00:00", visibility: "visible", },
      ],
    },);

    const st = '{"user_name":"U","character_name":"C"}\n{"name":"U","is_user":true,"mes":"hi"}\n';
    const owui = JSON.stringify({
      title: "owui",
      history: { currentId: "a", messages: { a: { id: "a", role: "user", content: "hi", parentId: null, }, }, },
    },);

    expect(expectOk(normalizeChatImport(loopLore,),).format,).toBe("loop-lore",);
    expect(expectOk(normalizeChatImport(st, "c.jsonl",),).format,).toBe("sillytavern",);
    expect(expectOk(normalizeChatImport(owui,),).format,).toBe("openwebui",);
  });
});
