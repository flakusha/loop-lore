/**
 * Tests for chat-export formatting functions (markdown/json/html/plaintext).
 */
import { describe, expect, test, } from "bun:test";
import {
  formatHtml,
  formatJson,
  formatJsonl,
  formatMarkdown,
  formatMessagesMarkdown,
  formatPlainText,
  parseStoredAttachments,
} from "./format";
import type { MessageData, } from "./types";

/**
 * @param partial
 */
function msg(partial: Partial<MessageData> & { content: string },): MessageData {
  const { content, ...rest } = partial;
  return {
    id: "m1",
    content,
    role: rest.role ?? "assistant",
    created_at: rest.created_at ?? "2026-01-01T00:00:00.000Z",
    display_name: rest.display_name ?? "Alice",
    model_id: rest.model_id ?? null,
    token_count_total: rest.token_count_total ?? 42,
    ...rest,
  };
}

const chat = { name: "Test <Chat>", type: "roleplay", mode: "chat", } as const;

describe("formatMarkdown", () => {
  test("emits chat header with name, date and type/mode", () => {
    const out = formatMarkdown(chat, [],);
    expect(out,).toContain("# Test <Chat>",);
    expect(out,).toContain("> Exported from loop-lore on ",);
    expect(out,).toContain("> Chat type: roleplay | Mode: chat",);
    expect(out,).toContain("---",);
  });

  test("emits locale-independent ISO export date", () => {
    const out = formatMarkdown(chat, [],);
    expect(out,).toMatch(/Exported from loop-lore on \d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z/,);
  });

  test("uses display name for assistant messages", () => {
    const out = formatMarkdown(chat, [msg({ content: "hello", display_name: "Bob", },),],);
    expect(out,).toContain("### Bob",);
    expect(out,).toContain("hello",);
  });

  test("labels user messages as You", () => {
    const out = formatMarkdown(chat, [msg({ content: "hi", role: "user", },),],);
    expect(out,).toContain("### You",);
    expect(out,).not.toContain("### hi",);
  });

  test("groups consecutive messages under one author header", () => {
    const out = formatMarkdown(chat, [
      msg({ content: "a", role: "user", },),
      msg({ content: "b", role: "user", },),
      msg({ content: "c", display_name: "Alice", },),
    ],);

    const headers = out.split("\n",).filter(l => l.startsWith("### ",));
    expect(headers,).toEqual(["### You", "### Alice",],);
  });

  test("falls back to role when display name missing", () => {
    const out = formatMarkdown(chat, [msg({ content: "x", display_name: null, role: "assistant", },),],);
    expect(out,).toContain("### assistant",);
  });
});

describe("formatMessagesMarkdown", () => {
  test("renders You heading and verbatim content for a user message", () => {
    expect(formatMessagesMarkdown([msg({ content: "hi there", role: "user", },),],),).toBe("### You\n\nhi there\n",);
  });

  test("groups consecutive same-author messages under one heading", () => {
    const out = formatMessagesMarkdown([
      msg({ content: "first", role: "user", },),
      msg({ content: "second", role: "user", },),
      msg({ content: "reply", display_name: "Alice", },),
    ],);

    expect(out,).toBe("### You\n\nfirst\n\nsecond\n\n### Alice\n\nreply\n",);
  });

  test("returns empty string for no messages", () => {
    expect(formatMessagesMarkdown([],),).toBe("",);
  });
});

describe("formatJson", () => {
  const chatJson = {
    id: "c1",
    name: "N",
    type: "type",
    mode: "mode",
    created_at: "t",
    author_note: "Keep it terse",
  } as const;

  test("serializes chat and message fields", () => {
    const out = formatJson(chatJson, [msg({ content: "hi", role: "user", model_id: "model-x", },),],);
    const parsed = JSON.parse(out,) as {
      chat: { id: string; name: string; author_note: string | null };
      messages: { role: string; author: string | null; model_id: string | null; token_count: number | null }[];
      exported_at: string;
    };

    expect(parsed.chat.id,).toBe("c1",);
    expect(parsed.chat.author_note,).toBe("Keep it terse",);
    expect(parsed.messages[0]!.role,).toBe("user",);
    expect(parsed.messages[0]!.author,).toBe("Alice",);
    expect(parsed.messages[0]!.model_id,).toBe("model-x",);
    expect(parsed.messages[0]!.token_count,).toBe(42,);
    expect(parsed.exported_at,).toBeDefined();
  });

  test("carries attachments in the JSON export only", () => {
    const attachments = [{ assetId: "a1", order: 0, caption: "cap", label: "image", },];
    const messages = [msg({ content: "hi", attachments, },),];

    const parsed = JSON.parse(formatJson(chatJson, messages,),) as { messages: { attachments?: unknown }[] };
    expect(parsed.messages[0]!.attachments,).toEqual(attachments,);

    for (
      const out of [
        formatMarkdown(chatJson, messages,),
        formatHtml(chatJson, messages,),
        formatPlainText(chatJson, messages,),
        formatJsonl(messages,),
      ]
    ) {
      expect(out,).not.toContain("a1",);
    }
  });

  test("pretty-prints with 2-space indent", () => {
    expect(formatJson(chatJson, [],),).toContain('\n  "chat":',);
  });

  test("returns empty object when serialization fails", () => {
    // content with circular reference impossible via MessageData, so force
    // failure by stubbing JSON.stringify.
    const realStringify = JSON.stringify;
    JSON.stringify = () => {
      throw new Error("boom",);
    };

    try {
      expect(formatJson(chatJson, [msg({ content: "x", },),],),).toBe("{}",);
    } finally {
      JSON.stringify = realStringify;
    }
  });
});

describe("parseStoredAttachments", () => {
  test("drops invalid JSON, non-array payloads and entries without an asset id", () => {
    expect(parseStoredAttachments(null,),).toEqual([],);
    expect(parseStoredAttachments("not json",),).toEqual([],);
    expect(parseStoredAttachments("{}",),).toEqual([],);
    expect(parseStoredAttachments(JSON.stringify([{ order: 1, },],),),).toEqual([],);
  });

  test("keeps asset ids and their optional metadata", () => {
    const raw = JSON.stringify([{ assetId: "a1", order: 2, caption: "cap", label: "image", }, { assetId: "a2", },],);
    expect(parseStoredAttachments(raw,),).toEqual([
      { assetId: "a1", order: 2, caption: "cap", label: "image", },
      { assetId: "a2", },
    ],);
  });
});

describe("formatHtml", () => {
  test("renders full document with escaped chat name", () => {
    const out = formatHtml(chat, [],);
    expect(out,).toContain("<!DOCTYPE html>",);
    expect(out,).toContain("<title>Test &lt;Chat&gt;</title>",);
    expect(out,).toContain("roleplay",);
    expect(out,).toContain("Exported from loop-lore",);
  });

  test("renders user message with user class and content escaped", () => {
    const out = formatHtml(chat, [msg({ content: "<script>alert(1)</script>", role: "user", },),],);
    expect(out,).toContain('class="message user"',);
    expect(out,).toContain("&lt;script&gt;alert(1)&lt;/script&gt;",);
    expect(out,).toContain('<span class="sender">You</span>',);
  });

  test("renders assistant message with assistant class and display name", () => {
    const out = formatHtml(chat, [msg({ content: "fine", display_name: "Bob", },),],);
    expect(out,).toContain('class="message assistant"',);
    expect(out,).toContain(">Bob<",);
  });

  test("emits machine-readable time elements for client-side rendering", () => {
    const out = formatHtml(chat, [msg({ content: "hi", created_at: "2026-09-15 10:00:00", },),],);
    expect(out,).toContain('<time datetime="2026-09-15T10:00:00.000Z" data-client-date="datetime">',);
  });
});

describe("formatPlainText", () => {
  test("emits header with name, type and exported date", () => {
    const out = formatPlainText(chat, [],);
    expect(out,).toContain("Test <Chat>",);
    expect(out,).toContain("Type: roleplay | Mode: chat",);
    expect(out,).toContain("Exported: ",);
  });

  test("emits author, time and content per message", () => {
    const out = formatPlainText(chat, [msg({ content: "payload", role: "user", },),],);
    expect(out,).toContain("[You] (",);
    expect(out,).toContain("payload",);
    expect(out,).toContain("---",);
  });

  test("emits ISO per-message timestamps", () => {
    const out = formatPlainText(chat, [msg({ content: "payload", created_at: "2026-09-15 10:00:00", },),],);
    expect(out,).toContain("2026-09-15T10:00:00.000Z",);
  });
});

describe("formatJsonl", () => {
  test("emits one newline-terminated JSON object per message", () => {
    const out = formatJsonl([
      msg({ content: "hello", role: "user", },),
      msg({ content: "hi there", id: "m2", },),
    ],);

    expect(out.endsWith("\n",),).toBe(true,);
    const lines = out.trimEnd().split("\n",);
    expect(lines,).toHaveLength(2,);
    expect(JSON.parse(lines[0]!,),).toEqual({
      id: "m1",
      role: "user",
      name: "Alice",
      content: "hello",
      timestamp: "2026-01-01T00:00:00.000Z",
      status: "confirmed",
    },);
  });

  test("returns an empty body for an empty chat", () => {
    expect(formatJsonl([],),).toBe("",);
  });

  test("keeps multi-line content on one line", () => {
    const lines = formatJsonl([msg({ content: "first\nsecond", },),],).trimEnd().split("\n",);
    expect(lines,).toHaveLength(1,);
    expect(lines[0]!,).toContain('"content":"first\\nsecond"',);
  });
});
