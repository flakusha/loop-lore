// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Normalizer unit tests: loop-lore JSON round-trip, SillyTavern JSONL mapping,
 * and the malformed / empty / oversized / over-count rejections.
 */
import { describe, expect, test, } from "bun:test";
import {
  MAX_IMPORT_BYTES,
  MAX_IMPORT_MESSAGES,
  normalizeChatImport,
  selectOpenWebUiActivePath,
} from "./normalizer";
import { formatSqliteUtc, toSqliteUtc, } from "./timestamps";
import type { ImportedChat, ImportParseResult, } from "./types";

/** @throws when the fixture was unexpectedly rejected */
function expectOk(result: ImportParseResult,): ImportedChat {
  if (!result.ok) { throw new Error(`expected a parse, got: ${result.error}`,); }
  return result.value;
}

describe("normalizeChatImport — loop-lore JSON export", () => {
  test("preserves chat metadata, speakers, content, timestamps and visibility", () => {
    const exported = {
      chat: {
        id: "chat-1",
        name: "Tavern night",
        type: "direct",
        mode: "story",
        visibility: "private",
        created_at: "2024-01-02 03:04:05",
        author_note: "Tavern voice",
      },
      messages: [
        {
          id: "m1",
          role: "user",
          author: "Ada",
          content: "First",
          created_at: "2024-01-02 03:04:05",
          model_id: null,
          token_count: 1,
        },
        {
          id: "m2",
          role: "assistant",
          author: "Merlin",
          content: "Second",
          parent_id: "m1",
          created_at: "2024-01-02 03:05:05",
          model_id: "m",
          token_count: 2,
          attachments: [{ assetId: "asset-1", order: 2, caption: "map", label: "image", },],
        },
        {
          id: "m3",
          role: "user",
          author: "Ada",
          content: "Third",
          created_at: "2024-01-02 03:06:05",
          visibility: "hidden_by_user",
          model_id: null,
          token_count: 1,
        },
      ],
      exported_at: "2026-01-01T00:00:00.000Z",
    };

    const imported = expectOk(normalizeChatImport(JSON.stringify(exported,),),);

    expect(imported.format,).toBe("loop-lore",);
    expect(imported.name,).toBe("Tavern night",);
    expect(imported.type,).toBe("direct",);
    expect(imported.mode,).toBe("story",);
    expect(imported.visibility,).toBe("private",);
    expect(imported.authorNote,).toBe("Tavern voice",);
    expect(imported.createdAt,).toBe("2024-01-02 03:04:05",);
    expect(imported.messages.map((m,) => [m.role, m.speaker, m.content, m.createdAt, m.visibility,]),).toEqual([
      ["user", "Ada", "First", "2024-01-02 03:04:05", "visible",],
      ["assistant", "Merlin", "Second", "2024-01-02 03:05:05", "visible",],
      ["user", "Ada", "Third", "2024-01-02 03:06:05", "hidden_by_user",],
    ],);

    expect(imported.messages.map((m,) => [m.sourceId, m.parentId, m.modelId, m.tokenCount,]),).toEqual([
      ["m1", null, null, 1,],
      ["m2", "m1", "m", 2,],
      ["m3", null, null, 1,],
    ],);

    expect(imported.messages[1]!.attachments,).toEqual([
      { assetId: "asset-1", order: 2, caption: "map", label: "image", },
    ],);

    expect(imported.warnings.some((w,) => w.includes("Attachments",)),).toBe(false,);

    expect(imported.warnings.some((w,) => w.includes("visibility",)),).toBe(true,);
    expect(imported.warnings.some((w,) => w.includes("status",)),).toBe(true,);
  });

  test("counts messages without content as skipped", () => {
    const imported = expectOk(
      normalizeChatImport(
        JSON.stringify({
          chat: { name: "Sparse", },
          messages: [{ role: "user", content: "kept", }, { role: "user", }, "junk",],
        },),
      ),
    );

    expect(imported.messages,).toHaveLength(1,);
    expect(imported.skipped,).toBe(2,);
  });

  test("treats a legacy empty-array attachment string as empty", () => {
    const imported = expectOk(
      normalizeChatImport(
        JSON.stringify({
          chat: { name: "Legacy", },
          messages: [{ role: "user", content: "hi", attachments: "[]", },],
        },),
      ),
    );

    expect(imported.messages[0]!.attachments,).toBeUndefined();
    expect(imported.warnings.some((w,) => w.includes("attachment entries",)),).toBe(false,);
  });

  test("keeps at most 20 valid attachments and warns about malformed/overflow entries", () => {
    const many = Array.from({ length: 22, }, (_, i,) => ({ assetId: `a${i}`, }),);
    const imported = expectOk(
      normalizeChatImport(
        JSON.stringify({
          chat: { name: "Many", },
          messages: [
            {
              role: "user",
              content: "hi",
              attachments: [...many, { assetId: "", }, { assetId: 5, }, "junk", { order: 1, },],
            },
            { role: "user", content: "legacy", attachments: '[{"assetId":"x"}]', },
          ],
        },),
      ),
    );

    expect(imported.messages[0]!.attachments,).toHaveLength(20,);
    expect(imported.messages[0]!.attachments![0],).toEqual({ assetId: "a0", },);
    expect(imported.messages[1]!.attachments,).toBeUndefined();
    expect(imported.skipped,).toBe(0,);
    expect(imported.warnings.some((w,) => w.includes("7 attachment entries",)),).toBe(true,);
  });
});

describe("normalizeChatImport — SillyTavern JSONL", () => {
  test("maps user and character turns and tolerates a missing is_user", () => {
    const jsonl = [
      JSON.stringify({ user_name: "Ada", character_name: "Merlin", create_date: "2024-01-02", },),
      JSON.stringify({ name: "Ada", is_user: true, mes: "Hello", send_date: "2024-01-02T03:04:05.000Z", },),
      JSON.stringify({ name: "Merlin", is_user: false, mes: "Greetings", send_date: 1_704_164_700_000, },),
      JSON.stringify({ name: "Ada", mes: "Name implies user", send_date: "2024-01-02T03:06:05.000Z", },),
      "{not json",
    ].join("\n",);

    const imported = expectOk(normalizeChatImport(jsonl, "Merlin - 2024-01-02.jsonl",),);

    expect(imported.format,).toBe("sillytavern",);
    expect(imported.name,).toBe("Merlin - 2024-01-02",);
    expect(imported.messages.map((m,) => [m.role, m.isUser, m.speaker, m.content,]),).toEqual([
      ["user", true, "Ada", "Hello",],
      ["character", false, "Merlin", "Greetings",],
      ["user", true, "Ada", "Name implies user",],
    ],);

    expect(imported.skipped,).toBe(1,);
    expect(imported.authorNote,).toBeNull();
    expect(imported.warnings.some((w,) => w.includes("Attachments",)),).toBe(true,);
  });

  test("keeps file order when timestamps tie or are missing", () => {
    const jsonl = [
      JSON.stringify({ mes: "one", is_user: false, send_date: "2024-01-02T03:04:05.000Z", },),
      JSON.stringify({ mes: "two", is_user: false, send_date: "2024-01-02T03:04:05.000Z", },),
      JSON.stringify({ mes: "three", is_user: false, },),
    ].join("\n",);

    const imported = expectOk(normalizeChatImport(jsonl,),);
    const times = imported.messages.map((m,) => m.createdAt);

    expect(times,).toEqual([...times,].sort(),);
    expect(new Set(times,).size,).toBe(3,);
  });

  test("maps is_system turns to the system role", () => {
    const jsonl = [
      JSON.stringify({ user_name: "Ada", character_name: "Merlin", },),
      JSON.stringify({
        name: "Narrator",
        is_system: true,
        mes: "The night falls.",
        send_date: "2024-01-02T03:04:05.000Z",
      },),
      JSON.stringify({ name: "Merlin", is_user: false, mes: "Greetings", send_date: "2024-01-02T03:05:05.000Z", },),
    ].join("\n",);

    const imported = expectOk(normalizeChatImport(jsonl,),);

    expect(imported.messages.map((m,) => [m.role, m.isUser, m.speaker, m.content,]),).toEqual([
      ["system", false, "Narrator", "The night falls.",],
      ["character", false, "Merlin", "Greetings",],
    ],);
  });
});

describe("normalizeChatImport — rejections", () => {
  test("rejects an empty file", () => {
    const result = normalizeChatImport("  \n",);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toContain("empty",); }
  });

  test("rejects an oversized file before parsing", () => {
    const result = normalizeChatImport("a".repeat(MAX_IMPORT_BYTES + 1,),);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toContain("too large",); }
  });

  test("rejects a file with no recognizable chat", () => {
    const result = normalizeChatImport('{"something": "else"}',);
    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toContain("Unrecognized",); }
  });

  test("rejects a transcript over the message cap", () => {
    const line = JSON.stringify({ mes: "x", is_user: false, },);
    const result = normalizeChatImport(Array.from({ length: MAX_IMPORT_MESSAGES + 1, }, () => line,).join("\n",),);

    expect(result.ok,).toBe(false,);
    if (!result.ok) { expect(result.error,).toContain("messages",); }
  });
});

describe("normalizeChatImport — OpenWebUI parent-graph repair", () => {
  test("repairs a dangling parent to root and warns once", () => {
    const imported = expectOk(normalizeChatImport(JSON.stringify({
      messages: [
        { id: "a", role: "user", content: "A", parentId: "ghost", },
        { id: "b", role: "assistant", content: "B", parentId: "a", },
      ],
      currentId: "b",
    },),),);

    expect(imported.messages.map((m,) => [m.sourceId, m.parentId,]),).toEqual([["a", null,], ["b", "a",],],);
    expect(imported.warnings.some((w,) => w.includes("1 message parent link(s) were repaired",)),).toBe(true,);
    expect(imported.warnings.some((w,) => w.includes("duplicate",)),).toBe(false,);
  });

  test("repairs a self-parent to root", () => {
    const imported = expectOk(normalizeChatImport(JSON.stringify({
      messages: [{ id: "a", role: "user", content: "A", parentId: "a", },],
      currentId: "a",
    },),),);

    expect(imported.messages.map((m,) => [m.sourceId, m.parentId,]),).toEqual([["a", null,],],);
    expect(imported.warnings.some((w,) => w.includes("1 message parent link(s) were repaired",)),).toBe(true,);
  });

  test("breaks a 2-cycle at the seen-guard link", () => {
    const imported = expectOk(normalizeChatImport(JSON.stringify({
      messages: [
        { id: "a", role: "user", content: "A", parentId: "b", },
        { id: "b", role: "assistant", content: "B", parentId: "a", },
      ],
      currentId: "b",
    },),),);

    expect(imported.messages.map((m,) => [m.sourceId, m.parentId,]),).toEqual([["a", null,], ["b", "a",],],);
    expect(imported.warnings.some((w,) => w.includes("1 message parent link(s) were repaired",)),).toBe(true,);
  });

  test("breaks a longer cycle at the seen-guard link", () => {
    const imported = expectOk(normalizeChatImport(JSON.stringify({
      messages: [
        { id: "a", role: "user", content: "A", parentId: "c", },
        { id: "b", role: "assistant", content: "B", parentId: "a", },
        { id: "c", role: "user", content: "C", parentId: "b", },
      ],
      currentId: "c",
    },),),);

    expect(imported.messages.map((m,) => [m.sourceId, m.parentId,]),).toEqual([["a", null,], ["b", "a",], [
      "c",
      "b",
    ],],);

    expect(imported.warnings.some((w,) => w.includes("1 message parent link(s) were repaired",)),).toBe(true,);
  });

  test("reports duplicate ids in a messages array (last wins)", () => {
    const imported = expectOk(normalizeChatImport(JSON.stringify({
      messages: [
        { id: "a", role: "user", content: "first", },
        { id: "a", role: "user", content: "second", },
        { id: "b", role: "assistant", content: "B", parentId: "a", },
      ],
      currentId: "b",
    },),),);

    expect(imported.messages.map((m,) => [m.sourceId, m.content, m.parentId,]),).toEqual([["a", "second", null,], [
      "b",
      "B",
      "a",
    ],],);

    expect(imported.warnings.some((w,) => w.includes("1 duplicate message id(s) were overwritten",)),).toBe(true,);
    expect(imported.warnings.some((w,) => w.includes("parent link(s) were repaired",)),).toBe(false,);
  });

  test("reports duplicate ids and repairs dangling parent in history-map format", () => {
    const imported = expectOk(normalizeChatImport(JSON.stringify({
      history: {
        messages: {
          k1: { id: "a", role: "user", content: "first", },
          k2: { id: "a", role: "user", content: "second", parentId: "ghost", },
          k3: { id: "b", role: "assistant", content: "B", parentId: "a", },
        },
        currentId: "b",
      },
    },),),);

    expect(imported.messages.map((m,) => [m.sourceId, m.content, m.parentId,]),).toEqual([["a", "second", null,], [
      "b",
      "B",
      "a",
    ],],);

    expect(imported.warnings.some((w,) => w.includes("1 duplicate message id(s) were overwritten",)),).toBe(true,);
    expect(imported.warnings.some((w,) => w.includes("1 message parent link(s) were repaired",)),).toBe(true,);
  });

  test("leaves a valid tree's parents and warnings unchanged", () => {
    const imported = expectOk(normalizeChatImport(JSON.stringify({
      messages: [
        { id: "a", role: "user", content: "A", },
        { id: "b", role: "assistant", content: "B", parentId: "a", },
      ],
      currentId: "b",
    },),),);

    expect(imported.messages.map((m,) => [m.sourceId, m.parentId,]),).toEqual([["a", null,], ["b", "a",],],);
    expect(imported.warnings.some((w,) => w.includes("repaired",) || w.includes("duplicate",)),).toBe(false,);
    expect(imported.skipped,).toBe(0,);
  });
});

describe("selectOpenWebUiActivePath — total timestamp ordering", () => {
  test("two missing timestamps break the tie by id, not NaN", () => {
    const flat = selectOpenWebUiActivePath([
      { id: "b", parentId: null, timestamp: undefined, },
      { id: "a", parentId: null, timestamp: undefined, },
    ], null,);

    expect(flat.ids,).toEqual(["a", "b",],);

    const tree = selectOpenWebUiActivePath([
      { id: "r", parentId: null, timestamp: undefined, },
      { id: "b", parentId: "r", timestamp: undefined, },
      { id: "a", parentId: "r", timestamp: undefined, },
    ], null,);

    expect(tree.ids,).toEqual(["r", "a",],);
  });
});

describe("selectOpenWebUiActivePath — cycles", () => {
  // Duplicate ids fold by last-write-wins, so a later record with the same id
  // re-parents the folded node — that is how root -> a -> b -> a is expressed.
  const anchoredCycleRecords = [
    { id: "root", parentId: null, timestamp: 1_700_000_000, },
    { id: "a", parentId: "root", timestamp: 1_700_000_100, },
    { id: "b", parentId: "a", timestamp: 1_700_000_200, },
    { id: "a", parentId: "b", timestamp: 1_700_000_300, },
  ];

  test("a cycle anchored under a real root is truncated to the first visit with a cycle warning (missing current)", () => {
    const result = selectOpenWebUiActivePath(anchoredCycleRecords, null,);

    expect(result.ids,).toEqual(["root", "a", "b",],);
    expect(result.warning,).toContain("cycle",);
  });

  test("a cyclic currentId ancestry falls back to the deterministic walk with a cycle warning", () => {
    const result = selectOpenWebUiActivePath(anchoredCycleRecords, "a",);

    expect(result.ids,).toEqual(["root", "a", "b",],);
    expect(result.warning,).toContain("cycle",);
  });

  test("a plain tree keeps the unchanged generic warning", () => {
    const result = selectOpenWebUiActivePath([
      { id: "root", parentId: null, timestamp: 1_700_000_000, },
      { id: "b", parentId: "root", timestamp: 1_700_000_100, },
      { id: "a", parentId: "root", timestamp: 1_700_000_200, },
    ], null,);

    expect(result.ids,).toEqual(["root", "a",],);
    expect(result.warning,).toBe(
      "OpenWebUI current id was missing; imported a deterministic root-to-latest leaf path.",
    );
  });

  test("a pure cycle keeps the existing cycle-broken warning", () => {
    const result = selectOpenWebUiActivePath([
      { id: "a", parentId: "b", timestamp: 1_700_000_000, },
      { id: "b", parentId: "a", timestamp: 1_700_000_100, },
    ], null,);

    expect(result.ids,).toEqual(["a", "b",],);
    expect(result.warning,).toBe(
      "OpenWebUI parent cycle with no current id; the cycle was broken at the earliest message and a deterministic root-to-latest leaf path was imported.",
    );
  });

  test("a two-node mutual cycle under a root with current = b stays deterministic with a cycle warning", () => {
    // Folding: a re-parents to b (closing a <-> b); the per-record child map
    // still walks root -> a -> b and stops at the already-visited "a", with
    // the warning naming the cycle instead of reporting success silently.
    const result = selectOpenWebUiActivePath([
      { id: "root", parentId: null, timestamp: 1_700_000_000, },
      { id: "a", parentId: "root", timestamp: 1_700_000_100, },
      { id: "b", parentId: "a", timestamp: 1_700_000_200, },
      { id: "a", parentId: "b", timestamp: 1_700_000_300, },
    ], "b",);

    expect(result.ids,).toEqual(["root", "a", "b",],);
    expect(result.warning,).toContain("cycle",);
  });
});

describe("sqlite UTC timestamps", () => {
  const ms = Date.UTC(2024, 0, 2, 3, 4, 5,);

  test("formatSqliteUtc renders the SQLite UTC text form", () => {
    expect(formatSqliteUtc(ms,),).toBe("2024-01-02 03:04:05",);
  });

  test("toSqliteUtc normalizes strings and epoch seconds, rejects junk", () => {
    expect(toSqliteUtc("2024-01-02 03:04:05",),).toBe("2024-01-02 03:04:05",);
    expect(toSqliteUtc(ms / 1000,),).toBe("2024-01-02 03:04:05",);
    expect(toSqliteUtc(null,),).toBeNull();
    expect(toSqliteUtc("not a date",),).toBeNull();
  });
});
