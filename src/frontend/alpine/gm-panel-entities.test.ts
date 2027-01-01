// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

import { afterEach, describe, expect, test, } from "bun:test";
import { readFileSync, } from "node:fs";
import { join, } from "node:path";
import { gmPanelEntities, } from "./gm-panel-entities";

const originalFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = originalFetch;
},);

describe("gmPanelEntities", () => {
  test("exposes the npc kind option in the GM panel template", () => {
    const html = readFileSync(join(import.meta.dir, "../../components/chat/gm-panel.html",), "utf8",);
    expect(html,).toContain('<option value="npc" x-text="t(\'chat.gm.kindNpc\')"></option>',);
  });

  test("an npc suggestion selects npc and posts the npc payload", async () => {
    const calls: { url: string; method?: string; body: unknown }[] = [];
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit,) => {
      const url = typeof input === "string" ? input : input instanceof URL ? input.href : input.url;
      const body = typeof init?.body === "string" ? JSON.parse(init.body,) : undefined;
      calls.push({ url, method: init?.method, body, },);
      return Response.json({ chatId: "created-chat", },);
    }) as unknown as typeof fetch;

    let navigated: string | undefined;
    const scope = {
      ...gmPanelEntities,
      activeChat: "chat-1",
      entityKind: "character" as typeof gmPanelEntities.entityKind,
      entitySeed: "",
      entityMessage: "",
      selectChat: async (id: string,) => {
        navigated = id;
      },
    };

    await scope.useSuggestion({ kind: "npc", seed: "Brak, a shifty innkeeper.", },);

    expect(scope.entityKind,).toBe("npc",);
    expect(calls,).toHaveLength(1,);
    expect(calls[0]!.url,).toBe("/api/v1/chats/chat-1/generate-entity",);
    expect(calls[0]!.method,).toBe("POST",);
    expect(calls[0]!.body,).toEqual({ kind: "npc", seed: "Brak, a shifty innkeeper.", },);
    expect(scope.entityMessage,).toBe("Creation chat started.",);
    expect(navigated,).toBe("created-chat",);
  });

  test("direct npc kind posts the npc payload", async () => {
    const calls: { body: unknown }[] = [];
    globalThis.fetch = (async (_input: string | URL | Request, init?: RequestInit,) => {
      calls.push({ body: typeof init?.body === "string" ? JSON.parse(init.body,) : undefined, },);
      return Response.json({},);
    }) as unknown as typeof fetch;

    const scope = {
      ...gmPanelEntities,
      activeChat: "chat-1",
      entityKind: "npc" as typeof gmPanelEntities.entityKind,
      entitySeed: "  The bridge toll-keeper  ",
      entityMessage: "",
    };

    await scope.generateEntity();

    expect(calls,).toHaveLength(1,);
    expect(calls[0]!.body,).toEqual({ kind: "npc", seed: "The bridge toll-keeper", },);
    expect(scope.entitySeed,).toBe("",);
  });
});
