// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Plugin prompt section: registration order, wrapping, error isolation,
 * read-only exclusion, and the template funnel-lite budget contract.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, test, } from "bun:test";
import type { LoadedPlugin, PromptInterceptContext, } from "../../../../packages/plugins/src/plugins/types";
import { createLogger, } from "../../../logger";
import { registry, } from "../../../plugins/registry";
import type { AssembleContext, AssembledPrompt, } from "../types";
import {
  appendPluginPromptFallback,
  buildPluginPromptMessages,
  pluginPromptSection,
} from "./plugin-prompt";

function makePlugin(name: string, origin: "core" | "local" = "local",): LoadedPlugin {
  return {
    manifest: { name, version: "1.0.0", description: `Test plugin ${name}`, author: "test", },
    origin,
    directory: `/tmp/plugins/${name}`,
  };
}

function makeContext(
  overrides: { readOnly?: boolean; task?: string; parentMessageId?: string } = {},
): AssembleContext {
  return {
    db: {} as AssembleContext["db"],
    actor: { id: "actor-1", },
    chat: { id: "chat-1", world_id: "world-1", },
    params: { actorId: "actor-1", chatId: "chat-1", modelId: "mock", readOnly: overrides.readOnly, },
    isStory: false,
    tokenBudget: 1000,
    task: overrides.task,
    parentMessageId: overrides.parentMessageId,
  } as unknown as AssembleContext;
}

function makeAssembled(): AssembledPrompt {
  return {
    messages: [{ role: "system", content: "template body", },],
    tokenCount: 10,
    tokenBudget: 100,
    sections: [{ name: "system", chars: 13, tokens: 10, dropped: false, },],
    compression: { droppedTokens: 0, droppedSections: [], compacted: false, compactedTokens: 0, },
  };
}

beforeAll(() => {
  createLogger({ level: "error", },);
},);

beforeEach(() => {
  registry.unregisterAll();
},);

afterAll(() => {
  registry.unregisterAll();
},);

describe("pluginPromptSection", () => {
  test("stays disabled when no interceptor is registered", async () => {
    const ctx = makeContext();
    expect(pluginPromptSection.enabled(ctx,),).toBe(false,);
    expect(await pluginPromptSection.build(ctx,),).toEqual([],);
  });

  test("runs interceptors in registration order and wraps string contributions", async () => {
    registry.register(makePlugin("p1",),);
    registry.addPromptInterceptors("p1", [
      { name: "first", handler: async () => "ONE", },
      { name: "second", handler: async () => [{ role: "user", content: "TWO", },], },
    ],);

    const messages = await pluginPromptSection.build(makeContext(),);

    expect(messages,).toHaveLength(2,);
    expect(messages[0]!.role,).toBe("system",);
    expect(messages[0]!.content,).toContain("plugin_prompt",);
    expect(messages[0]!.content,).toContain("ONE",);
    expect(messages[1]!.role,).toBe("user",);
    expect(messages[1]!.content,).toBe("TWO",);
  });

  test("hands each interceptor the turn context", async () => {
    let seen: PromptInterceptContext | undefined;
    registry.register(makePlugin("p1",),);
    registry.addPromptInterceptors("p1", [{
      name: "capture",
      handler: async (ctx,) => {
        seen = ctx;
        return null;
      },
    },],);

    await pluginPromptSection.build(makeContext({ task: "chat-reply", parentMessageId: "msg-9", },),);

    expect(seen?.actorId,).toBe("actor-1",);
    expect(seen?.chatId,).toBe("chat-1",);
    expect(seen?.worldId,).toBe("world-1",);
    expect(seen?.task,).toBe("chat-reply",);
    expect(seen?.parentMessageId,).toBe("msg-9",);
    expect(seen?.readOnly,).toBe(false,);
  });

  test("isolates a throwing interceptor and keeps later contributions", async () => {
    registry.register(makePlugin("p1",),);
    registry.addPromptInterceptors("p1", [
      {
        name: "boom",
        handler: async () => {
          throw new Error("kaboom",);
        },
      },
      { name: "ok", handler: async () => "SURVIVOR", },
    ],);

    const messages = await pluginPromptSection.build(makeContext(),);

    expect(messages,).toHaveLength(1,);
    expect(messages[0]!.content,).toContain("SURVIVOR",);
  });

  test("read-only assembly never invokes an interceptor", async () => {
    let called = false;
    registry.register(makePlugin("p1",),);
    registry.addPromptInterceptors("p1", [{
      name: "spy",
      handler: async () => {
        called = true;
        return "X";
      },
    },],);

    const ctx = makeContext({ readOnly: true, },);
    expect(pluginPromptSection.enabled(ctx,),).toBe(false,);
    expect(await pluginPromptSection.build(ctx,),).toEqual([],);
    expect(called,).toBe(false,);
  });

  test("caps the number of contributions one assembly renders", async () => {
    registry.register(makePlugin("p1",),);
    registry.addPromptInterceptors("p1", [{
      name: "flood",
      handler: async () => Array.from({ length: 25, }, (_, i,) => `item-${i}`,),
    },],);

    const messages = await pluginPromptSection.build(makeContext(),);
    expect(messages,).toHaveLength(20,);
  });

  test("buildPluginPromptMessages runs interceptors directly", async () => {
    registry.register(makePlugin("p1",),);
    registry.addPromptInterceptors("p1", [{ name: "direct", handler: async () => "DIRECT", },],);

    const messages = await buildPluginPromptMessages(makeContext(),);

    expect(messages,).toHaveLength(1,);
    expect(messages[0]!.content,).toContain("DIRECT",);
  });
});

describe("appendPluginPromptFallback", () => {
  test("appends one trailing system message when the template never rendered the section", async () => {
    registry.register(makePlugin("p1",),);
    registry.addPromptInterceptors("p1", [{ name: "extra", handler: async () => "EXTRA", },],);

    const assembled = makeAssembled();
    const out = await appendPluginPromptFallback(makeContext(), assembled,);

    const last = out.messages[out.messages.length - 1]!;
    expect(last.role,).toBe("system",);
    expect(last.content,).toContain("EXTRA",);
    expect(out.sections.some((section,) => section.name === "pluginPrompt"),).toBe(true,);
    expect(out.tokenCount,).toBeGreaterThan(assembled.tokenCount,);
  });

  test("is a no-op when the template already rendered pluginPrompt", async () => {
    registry.register(makePlugin("p1",),);
    registry.addPromptInterceptors("p1", [{ name: "extra", handler: async () => "EXTRA", },],);

    const assembled = makeAssembled();
    assembled.sections.push({ name: "pluginPrompt", chars: 5, tokens: 1, dropped: false, },);

    expect(await appendPluginPromptFallback(makeContext(), assembled,),).toBe(assembled,);
  });

  test("drops with accounting instead of overflowing the template budget", async () => {
    registry.register(makePlugin("p1",),);
    registry.addPromptInterceptors("p1", [{ name: "big", handler: async () => "x".repeat(80,), },],);

    const assembled = { ...makeAssembled(), tokenBudget: 12, };
    const out = await appendPluginPromptFallback(makeContext(), assembled,);

    expect(out.messages,).toBe(assembled.messages,);
    expect(out.tokenCount,).toBe(assembled.tokenCount,);
    expect(out.sections.some((section,) => section.name === "pluginPrompt" && section.dropped),).toBe(true,);
    expect(out.compression?.droppedSections,).toContain("pluginPrompt",);
    expect(out.compression?.droppedTokens,).toBeGreaterThan(0,);
  });
});
