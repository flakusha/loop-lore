// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, test, } from "bun:test";
import { MAX_IMPORT_MESSAGES, normalizeChatImport, } from "./normalizer";
import type { ImportedChat, ImportParseResult, } from "./types";

/** @throws when the fixture was unexpectedly rejected */
function expectOk(result: ImportParseResult,): ImportedChat {
  if (!result.ok) { throw new Error(`expected a parse, got: ${result.error}`,); }
  return result.value;
}

describe("normalizeChatImport — OpenWebUI chat JSON", () => {
  test("history map + currentId linearizes active leaf path", () => {
    const doc = {
      id: "chat-1",
      title: "OWUI chat",
      history: {
        currentId: "m-assistant",
        messages: {
          "m-user": {
            id: "m-user",
            parentId: null,
            role: "user",
            content: "hi",
            timestamp: 1_700_000_000,
            models: ["llama3",],
          },
          "m-assistant": {
            id: "m-assistant",
            parentId: "m-user",
            role: "assistant",
            content: "hello",
            timestamp: 1_700_000_060,
            model: "llama3",
            modelName: "Llama 3",
          },
          "m-alt": {
            id: "m-alt",
            parentId: "m-user",
            role: "assistant",
            content: "alternate branch",
            timestamp: 1_700_000_120,
            model: "llama3",
          },
        },
      },
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,),),);

    expect(imported.format,).toBe("openwebui",);
    expect(imported.name,).toBe("OWUI chat",);
    expect(imported.messages.map((m,) => [m.role, m.isUser, m.content, m.sourceId, m.parentId,]),).toEqual([
      ["user", true, "hi", "m-user", null,],
      ["assistant", false, "hello", "m-assistant", "m-user",],
    ],);

    expect(imported.messages[0]!.createdAt,).toBe("2023-11-14 22:13:20",);
    expect(imported.messages[1]!.modelId,).toBe("llama3",);
  });

  test("messages[] variant without history map imports in active path order", () => {
    const doc = {
      title: "Array chat",
      currentId: "a2",
      messages: [
        { id: "a1", role: "user", content: "question", parentId: null, modelId: "gpt-test", timestamp: 1_700_000_000, },
        {
          id: "a2",
          role: "assistant",
          content: "answer",
          parentId: "a1",
          modelId: "gpt-test",
          timestamp: 1_700_000_060,
        },
        {
          id: "a3",
          role: "assistant",
          content: "wrong leaf",
          parentId: "a1",
          modelId: "gpt-test",
          timestamp: 1_700_000_090,
        },
      ],
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,), "fallback.json",),);

    expect(imported.format,).toBe("openwebui",);
    expect(imported.name,).toBe("Array chat",);
    expect(imported.messages.map((m,) => m.content),).toEqual(["question", "answer",],);
  });

  test("missing currentId falls back deterministically with warning", () => {
    const doc = {
      title: "No current",
      history: {
        messages: {
          root: { id: "root", parentId: null, role: "user", content: "root", timestamp: 1_700_000_000, },
          child: { id: "child", parentId: "root", role: "assistant", content: "child", timestamp: 1_700_000_100, },
          lateRoot: { id: "lateRoot", parentId: null, role: "user", content: "late", timestamp: 1_700_000_200, },
        },
      },
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,),),);

    expect(imported.messages.map((m,) => m.sourceId),).toEqual(["root", "child",],);
    expect(imported.warnings.some((w,) => w.includes("deterministic root-to-latest leaf path",)),).toBe(true,);
  });

  test("empty-role rows are skipped with warning", () => {
    const doc = {
      title: "Empty role",
      history: {
        currentId: "b",
        messages: {
          a: { id: "a", parentId: null, role: "user", content: "ok", timestamp: 1_700_000_000, },
          bad: { id: "bad", parentId: "a", role: "", content: "skip me", timestamp: 1_700_000_050, },
          b: { id: "b", parentId: "bad", role: "assistant", content: "still ok", timestamp: 1_700_000_100, },
        },
      },
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,),),);

    expect(imported.messages.map((m,) => m.content),).toEqual(["ok", "still ok",],);
    expect(imported.skipped,).toBe(1,);
    expect(imported.warnings.some((w,) => w.includes("empty role",)),).toBe(true,);
  });

  test("reasoning/function_call blocks are ignored with warning and no crash", () => {
    const doc = {
      title: "Blocks",
      history: {
        currentId: "a2",
        messages: {
          a1: { id: "a1", parentId: null, role: "user", content: "hi", timestamp: 1_700_000_000, },
          a2: {
            id: "a2",
            parentId: "a1",
            role: "assistant",
            content: [{ type: "reasoning", content: "private", }, { type: "text", text: "visible", },],
            output: [{ type: "function_call", name: "noop", arguments: "{}", },],
            timestamp: 1_700_000_010,
            modelId: "m1",
          },
        },
      },
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,),),);

    expect(imported.messages.map((m,) => m.content),).toEqual(["hi", "visible",],);
    expect(imported.warnings.some((w,) => w.includes("reasoning/function_call blocks were ignored",)),).toBe(true,);
  });

  test("preserves original model id as provenance warning, not config", () => {
    const doc = {
      title: "Model provenance",
      history: {
        currentId: "m2",
        messages: {
          m1: { id: "m1", parentId: null, role: "user", content: "hi", timestamp: 1_700_000_000, },
          m2: {
            id: "m2",
            parentId: "m1",
            role: "assistant",
            content: "yo",
            timestamp: 1_700_000_001,
            modelId: "local/custom:latest",
          },
        },
      },
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,),),);

    expect(imported.messages[1]!.modelId,).toBe("local/custom:latest",);
    expect(
      imported.warnings.some((w,) => w.includes("preserved as message provenance, not as loop-lore model config",)),
    )
      .toBe(true,);

    expect(imported.warnings.some((w,) => w.includes("local/custom:latest",)),).toBe(true,);
  });

  test("rejects malformed and over-cap OpenWebUI imports", () => {
    const malformed = normalizeChatImport("{not json",);
    expect(malformed.ok,).toBe(false,);
    if (!malformed.ok) { expect(malformed.error,).toContain("Unrecognized",); }

    const messages: Record<string, unknown> = {};
    let parentId: string | null = null;
    for (let i = 0; i < MAX_IMPORT_MESSAGES + 1; i += 1) {
      const id = `m${i}`;
      messages[id] = { id, parentId, role: "user", content: "x", timestamp: 1_700_000_000 + i, };
      parentId = id;
    }

    const tooMany = {
      title: "Too many",
      history: { currentId: `m${MAX_IMPORT_MESSAGES}`, messages, },
    };

    const overCap = normalizeChatImport(JSON.stringify(tooMany,),);
    expect(overCap.ok,).toBe(false,);
    if (!overCap.ok) { expect(overCap.error,).toContain(String(MAX_IMPORT_MESSAGES,),); }
  });

  test("does not mis-detect loop-lore JSON or SillyTavern JSONL", () => {
    const loopLore = expectOk(normalizeChatImport(JSON.stringify({
      chat: { name: "LL", type: "direct", mode: "direct", },
      messages: [{ role: "user", author: "A", content: "hi", created_at: "2024-01-02 03:04:05", },],
    },),),);

    expect(loopLore.format,).toBe("loop-lore",);

    const st = expectOk(normalizeChatImport(
      [
        JSON.stringify({ user_name: "Ada", character_name: "Merlin", },),
        JSON.stringify({ name: "Ada", is_user: true, mes: "Hello", send_date: "2024-01-02T03:04:05.000Z", },),
      ].join("\n",),
      "Merlin.jsonl",
    ),);

    expect(st.format,).toBe("sillytavern",);
  });
});
