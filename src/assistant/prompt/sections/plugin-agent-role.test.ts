// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Agent-role rendering: voice is injected, expertise is not, and examples
 * stay scoped messages instead of being flattened into the system prompt.
 */
import { describe, expect, test, } from "bun:test";
import type { AgentRoleDefinition, } from "../../../../packages/plugins/src/plugins/types";
import { buildAgentRoleMessages, } from "./plugin-agent-role";

const baseRole: AgentRoleDefinition = {
  id: "role-reviewer",
  name: "Reviewer",
  description: "Reviews code for correctness.",
  scenario: "A pull request is waiting for review.",
  systemPrompt: "You review code.",
  tools: [],
};

describe("buildAgentRoleMessages", () => {
  test("renders the system prompt as a scoped system message", () => {
    const messages = buildAgentRoleMessages(baseRole,);
    expect(messages,).toHaveLength(1,);
    expect(messages[0]!.role,).toBe("system",);
    expect(messages[0]!.content,).toContain("plugin_agent_role",);
    expect(messages[0]!.content,).toContain("You review code.",);
  });

  test("injects voice but never expertise", () => {
    const messages = buildAgentRoleMessages({
      ...baseRole,
      voice: { personality: "Dry and exacting.", mesExample: "USER: why?\nASSISTANT: because.", },
    },);

    const system = messages[0]!.content;
    expect(system,).toContain("Dry and exacting.",);
    expect(system,).toContain("USER: why?",);
    expect(system,).not.toContain(baseRole.description,);
    expect(system,).not.toContain(baseRole.scenario!,);
  });

  test("renders examples as scoped assistant few-shots", () => {
    const messages = buildAgentRoleMessages({
      ...baseRole,
      examples: ["Hello there!", "", "A second greeting.",],
    },);

    const assistant = messages.filter((message,) => message.role === "assistant");
    expect(assistant,).toHaveLength(2,);
    expect(assistant[0]!.content,).toContain("plugin_agent_role_example",);
    expect(assistant[0]!.content,).toContain("Hello there!",);
  });

  test("renders post-history instructions last as a user-role note", () => {
    const messages = buildAgentRoleMessages({
      ...baseRole,
      voice: { postHistoryInstructions: "Always end with a verdict line.", },
    },);

    const last = messages[messages.length - 1]!;
    expect(last.role,).toBe("user",);
    expect(last.content,).toContain("Always end with a verdict line.",);
  });

  test("returns nothing for a role with no text", () => {
    expect(buildAgentRoleMessages({ ...baseRole, systemPrompt: "", },),).toEqual([],);
  });
});
