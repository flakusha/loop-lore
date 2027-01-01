// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { describe, expect, it, } from "bun:test";
import {
  analyticsRows,
  field,
  hasConfirm,
  numberedRows,
  ragDocRows,
  report,
  reportUnavailable,
  system,
} from "./content-commands-format";
import type { ChatHost, ChatMessage, } from "./types";

function makeHost(): ChatHost & { messages: ChatMessage[]; errors: string[] } {
  const messages: ChatMessage[] = [];
  const errors: string[] = [];
  return {
    chatId: "c1",
    isSending: false,
    sessionToken: undefined,
    sendTimeoutMs: 1000,
    requestRender(): void {},
    addMessage(message: ChatMessage,): void {
      messages.push(message,);
    },
    setMessages(): void {},
    scrollToBottom(): void {},
    showTyping(): void {},
    hideTyping(): void {},
    showError(message: string,): void {
      errors.push(message,);
    },
    messages,
    errors,
  };
}

describe("field", () => {
  it("returns the first non-empty string or number key", () => {
    expect(field({ id: 7, name: "", }, "name", "id",),).toBe("7",);
    expect(field({ name: "x", }, "name",),).toBe("x",);
    expect(field({}, "name",),).toBe("",);
  });
});

describe("numberedRows", () => {
  it("numbers rows and renders the empty line", () => {
    expect(numberedRows([], "empty", (row,) => String(row.id,),),).toBe("empty",);
    expect(numberedRows([{ id: "a", }, { id: "b", },], "", (row,) => String(row.id,),),).toBe("1. a\n2. b",);
  });
});

describe("hasConfirm", () => {
  it("checks the trailing token only", () => {
    expect(hasConfirm(["remove", "confirm",],),).toBe(true,);
    expect(hasConfirm(["confirm", "tag",],),).toBe(false,);
  });
});

describe("report / reportUnavailable / system", () => {
  it("renders failures as errors, gated statuses inline, successes as system rows", () => {
    const host = makeHost();
    report(host, { ok: false, error: "boom", }, () => "x",);
    expect(host.errors,).toEqual(["boom",],);

    expect(reportUnavailable(host, { ok: false, error: "off", status: 501, }, "GIF",),).toBe(true,);
    expect(host.messages[0]?.content,).toBe("GIF unavailable: off",);
    expect(reportUnavailable(host, { ok: false, error: "bad", status: 500, }, "GIF",),).toBe(false,);

    system(host, "hello",);
    expect(host.messages[1]?.role,).toBe("system",);
  });
});

describe("ragDocRows / analyticsRows", () => {
  it("formats RAG rows and defensive analytics output", () => {
    expect(ragDocRows([{ title: "T", status: "ok", },],),).toBe("1. T ok",);
    expect(ragDocRows([],),).toBe("No RAG documents.",);
    expect(analyticsRows({ chats: 3, tags: ["a",], ok: true, },),).toBe(
      "Analytics:\nchats: 3\ntags: 1 rows\nok: true",
    );

    expect(analyticsRows(null,),).toBe("Analytics: no data.",);
  });
});
