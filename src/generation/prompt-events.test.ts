// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/** The assembled-prompt event carries ids, sizes and section names, never content. */
import { afterAll, describe, expect, test, } from "bun:test";
import type { LoadedPlugin, } from "../../packages/plugins/src/plugins/types";
import { registry, } from "../plugins/registry";
import { emitPromptAssembled, } from "./prompt-events";

const corePlugin: LoadedPlugin = {
  manifest: { name: "core", version: "1.0.0", description: "test", author: "test", },
  origin: "core",
  directory: "/tmp/core",
};

afterAll(() => {
  registry.unregisterAll();
},);

describe("emitPromptAssembled", () => {
  test("reports ids, token count and section names only", async () => {
    const seen: unknown[] = [];
    registry.register(corePlugin,);
    registry.addEventHandlers("core", [{
      event: "generation.prompt_assembled",
      handler: async (data,) => {
        seen.push(data,);
      },
    },],);

    try {
      await emitPromptAssembled(
        { tokenCount: 42, sections: [{ name: "system", chars: 5, tokens: 42, dropped: false, },], },
        { chatId: "chat-1", actorId: "actor-1", task: "chat-reply", },
      );
    } finally {
      registry.unregisterAll();
    }

    expect(seen,).toEqual([{
      chatId: "chat-1",
      actorId: "actor-1",
      task: "chat-reply",
      tokenCount: 42,
      sectionNames: ["system",],
    },],);
  });
});
