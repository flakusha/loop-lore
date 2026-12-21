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

/** Every non-null parentId in a valid-tree import points at an earlier output message. */
function expectValidLinkage(messages: ImportedChat["messages"],): void {
  const seen = new Set<string>();
  for (const m of messages) {
    if (m.parentId !== null && m.parentId !== undefined) { expect(seen.has(m.parentId,),).toBe(true,); }
    if (m.sourceId) { seen.add(m.sourceId,); }
  }
}

describe("normalizeChatImport — OpenWebUI untrusted tree corpus", () => {
  test("missing parent: terminates, keeps chain contents (FINDING: dangling parentId preserved verbatim)", () => {
    // FINDING(next-wave-1221u-D): normalizer.ts:571-572 copies the raw parentId into the
    // output, so a missing parent yields parentId "ghost" with no output message "ghost".
    const doc = {
      title: "Missing parent",
      history: {
        currentId: "b",
        messages: {
          a: { id: "a", parentId: "ghost", role: "user", content: "A", timestamp: 1_700_000_000, },
          b: { id: "b", parentId: "a", role: "assistant", content: "B", timestamp: 1_700_000_001, },
        },
      },
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,),),);
    expect(imported.messages.map((m,) => m.content),).toEqual(["A", "B",],);
    expect(imported.messages.map((m,) => m.sourceId),).toEqual(["a", "b",],);
    expect(imported.messages[1]!.parentId,).toBe("a",);
  });

  test("parent cycle with currentId: terminates with each message once (FINDING: cyclic parentIds preserved)", () => {
    // FINDING(next-wave-1221u-D): normalizer.ts:415-424 guards the walk with `seen`, but
    // :571-572 still emits a<->b parentIds — a consumer walking parents can loop.
    const doc = {
      title: "Cycle",
      history: {
        currentId: "a",
        messages: {
          a: { id: "a", parentId: "b", role: "user", content: "A", timestamp: 1_700_000_000, },
          b: { id: "b", parentId: "a", role: "assistant", content: "B", timestamp: 1_700_000_001, },
        },
      },
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,),),);
    expect(imported.messages.map((m,) => m.content),).toEqual(["B", "A",],);
    expect(new Set(imported.messages.map((m,) => m.sourceId),).size,).toBe(2,);
  });

  test("self-parent with currentId: single message, no loop (FINDING: parentId === sourceId preserved)", () => {
    const doc = {
      title: "Self",
      history: {
        currentId: "a",
        messages: { a: { id: "a", parentId: "a", role: "user", content: "A", timestamp: 1_700_000_000, }, },
      },
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,),),);
    expect(imported.messages.map((m,) => m.content),).toEqual(["A",],);
  });

  test("parent cycle without currentId: cycle broken at earliest message, no rows dropped", () => {
    // Fixed FINDING(next-wave-1221u-D): openWebUiActivePath used to find no roots in a pure
    // cycle and return [], dropping valid rows; the shared rule now breaks the cycle at the
    // earliest-created record and imports all rows with a warning.
    const doc = {
      title: "Cycle no current",
      history: {
        messages: {
          a: { id: "a", parentId: "b", role: "user", content: "A", timestamp: 1_700_000_000, },
          b: { id: "b", parentId: "a", role: "assistant", content: "B", timestamp: 1_700_000_001, },
        },
      },
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,),),);
    expect(imported.messages.map((m,) => m.content),).toEqual(["A", "B",],);
    expect(imported.messages[0]?.parentId,).toBe(null,);
    expect(imported.messages[1]?.parentId,).toBe("a",);
    expect(imported.warnings.some((w,) => w.includes("parent cycle",)),).toBe(true,);
    expectValidLinkage(imported.messages,);
  });

  test("duplicate ids (history map and array): last wins, output ids unique (FINDING: silent loss, no warning)", () => {
    // FINDING(next-wave-1221u-D): normalizer.ts:407-408/517-518 build byId by overwrite, so
    // the first duplicate's content disappears with skipped=0 and no warning.
    const fromHistory = expectOk(normalizeChatImport(JSON.stringify({
      title: "Dup history",
      history: {
        currentId: "b",
        messages: {
          k1: { id: "a", parentId: null, role: "user", content: "first", timestamp: 1_700_000_000, },
          k2: { id: "a", parentId: null, role: "user", content: "second", timestamp: 1_700_000_001, },
          b: { id: "b", parentId: "a", role: "assistant", content: "B", timestamp: 1_700_000_002, },
        },
      },
    },),),);

    expect(fromHistory.messages.map((m,) => m.content),).toEqual(["second", "B",],);
    expect(fromHistory.skipped,).toBe(0,);

    const fromArray = expectOk(normalizeChatImport(JSON.stringify({
      title: "Dup array",
      currentId: "b",
      messages: [
        { id: "a", parentId: null, role: "user", content: "first", timestamp: 1_700_000_000, },
        { id: "a", parentId: null, role: "user", content: "second", timestamp: 1_700_000_001, },
        { id: "b", parentId: "a", role: "assistant", content: "B", timestamp: 1_700_000_002, },
      ],
    },),),);

    expect(fromArray.messages.map((m,) => m.content),).toEqual(["second", "B",],);
    expect(new Set(fromArray.messages.map((m,) => m.sourceId),).size,).toBe(fromArray.messages.length,);
  });

  test("deep valid chain (1500): full length, linkage preserved root-to-leaf", () => {
    const messages: Record<string, unknown> = {};
    let parentId: string | null = null;
    for (let i = 0; i < 1500; i += 1) {
      const id = `m${i}`;
      messages[id] = {
        id,
        parentId,
        role: i % 2 === 0 ? "user" : "assistant",
        content: `c${i}`,
        timestamp: 1_700_000_000 + i,
      };

      parentId = id;
    }

    const imported = expectOk(normalizeChatImport(JSON.stringify({
      title: "Deep",
      history: { currentId: "m1499", messages, },
    },),),);

    expect(imported.messages.length,).toBe(1500,);
    expect(imported.messages[0]!.sourceId,).toBe("m0",);
    expect(imported.messages[0]!.parentId,).toBeNull();
    expect(imported.messages[1499]!.sourceId,).toBe("m1499",);
    expect(imported.messages[1499]!.parentId,).toBe("m1498",);
    expectValidLinkage(imported.messages,);
  });

  test("valid branched tree: active path only, linkage points backwards", () => {
    const doc = {
      title: "Valid branches",
      history: {
        currentId: "leaf",
        messages: {
          root: { id: "root", parentId: null, role: "user", content: "root", timestamp: 1_700_000_000, },
          mid: { id: "mid", parentId: "root", role: "assistant", content: "mid", timestamp: 1_700_000_001, },
          leaf: { id: "leaf", parentId: "mid", role: "user", content: "leaf", timestamp: 1_700_000_002, },
          side: { id: "side", parentId: "root", role: "assistant", content: "side branch", timestamp: 1_700_000_003, },
          sideLeaf: { id: "sideLeaf", parentId: "side", role: "user", content: "side leaf", timestamp: 1_700_000_004, },
        },
      },
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,),),);
    expect(imported.messages.map((m,) => m.sourceId),).toEqual(["root", "mid", "leaf",],);
    expectValidLinkage(imported.messages,);
  });

  test("empty exports are rejected, never an ok empty chat", () => {
    for (
      const raw of [
        "{}",
        JSON.stringify({ title: "Empty", history: { currentId: "x", messages: {}, }, },),
        JSON.stringify({ title: "Empty", history: { messages: {}, }, },),
      ]
    ) {
      const result = normalizeChatImport(raw,);
      expect(result.ok,).toBe(false,);
    }
  });

  test("malformed JSON shapes never throw and yield a ParseResult", () => {
    const corpus = [
      "null",
      "[]",
      "42",
      '"a string"',
      "true",
      "{not json",
      JSON.stringify({ history: [], },),
      JSON.stringify({ history: { messages: "nope", currentId: "a", }, },),
      JSON.stringify({ history: { messages: [1, 2, 3,], }, },),
      JSON.stringify({ messages: "nope", },),
      JSON.stringify({ messages: [null, 42, "str", [],], },),
      JSON.stringify({ chat: { history: "nope", }, messages: 42, },),
    ];

    for (const raw of corpus) {
      const result = normalizeChatImport(raw,);
      expect(typeof result.ok,).toBe("boolean",);
      if (!result.ok) { expect(typeof result.error,).toBe("string",); }
    }
  });

  test("non-object entries, bad content are skipped with counts", () => {
    const doc = {
      title: "Bad rows",
      currentId: "c",
      messages: [
        null,
        42,
        { id: "a", parentId: null, role: "user", content: 123, timestamp: 1_700_000_000, },
        { id: "b", parentId: "a", role: "assistant", content: { nope: true, }, timestamp: 1_700_000_001, },
        { id: "c", parentId: "b", role: "user", content: "ok", timestamp: 1_700_000_002, },
      ],
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,),),);
    expect(imported.messages.map((m,) => m.content),).toEqual(["ok",],);
    expect(imported.skipped,).toBe(2,);
  });

  test("numeric role is skipped as empty-role; surrounding valid rows survive", () => {
    const doc = {
      title: "Bad role type",
      currentId: "c",
      messages: [
        { id: "a", parentId: null, role: 42, content: "x", timestamp: 1_700_000_000, },
        { id: "b", parentId: "a", role: "USER ", content: "y", timestamp: 1_700_000_001, },
        { id: "c", parentId: "b", role: "bogus", content: "z", timestamp: 1_700_000_002, },
      ],
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,),),);
    expect(imported.messages.map((m,) => m.content),).toEqual(["y",],);
    expect(imported.skipped,).toBe(2,);
    expect(imported.warnings.some((w,) => w.includes("empty role",)),).toBe(true,);
  });

  test("unknown currentId falls back deterministically (rerun identical)", () => {
    const doc = {
      title: "Ghost current",
      history: {
        currentId: "ghost",
        messages: {
          a: { id: "a", parentId: null, role: "user", content: "A", timestamp: 1_700_000_000, },
          b: { id: "b", parentId: "a", role: "assistant", content: "B", timestamp: 1_700_000_001, },
        },
      },
    };

    const raw = JSON.stringify(doc,);
    const first = expectOk(normalizeChatImport(raw,),);
    const second = expectOk(normalizeChatImport(raw,),);
    expect(second,).toEqual(first,);
    expect(first.messages.map((m,) => m.content),).toEqual(["A", "B",],);
    expectValidLinkage(first.messages,);
  });

  test("nested chat.history variant imports with linkage intact", () => {
    const doc = {
      chat: {
        title: "Nested",
        history: {
          currentId: "b",
          messages: {
            a: { id: "a", parentId: null, role: "user", content: "A", timestamp: 1_700_000_000, },
            b: { id: "b", parentId: "a", role: "assistant", content: "B", timestamp: 1_700_000_001, },
          },
        },
      },
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(doc,),),);
    expect(imported.name,).toBe("Nested",);
    expect(imported.messages.map((m,) => m.content),).toEqual(["A", "B",],);
    expectValidLinkage(imported.messages,);
  });
});
