// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Plugin agent role section — injects a plugin-declared role's voice.
 *
 * When the generating actor has an `agent_role` assigned (a kebab-case id
 * referencing a plugin's AgentRoleDefinition), this section injects the role's
 * system prompt plus its voice (personality / mes_example) and few-shot
 * examples. Expertise (`description`/`scenario`) is deliberately NOT
 * injected: it is metadata for selecting a role, not text the model should
 * parrot back.
 *
 * The role's declared tool list is gated separately in the generation route
 * (only the role's tools are exposed to the model when a role is assigned).
 */
import type { AgentRoleDefinition, } from "../../../../packages/plugins/src/plugins/types";
import type { GenerationMessage, } from "../../../generation/gen-types-options";
import { registry, } from "../../../plugins/registry";
import { wrapSection, } from "../../xml-utils";
import type { SectionBuilder, } from "../types";

/**
 * Render one agent role as scoped messages: a system block carrying the
 * system prompt plus the voice, one assistant message per few-shot example,
 * then the post-history instructions as a trailing user-role note (the same
 * role convention as the post-history section).
 * @param role - the registered role definition
 * @returns ordered messages; empty when the role carries no text at all
 */
export function buildAgentRoleMessages(role: AgentRoleDefinition,): GenerationMessage[] {
  const messages: GenerationMessage[] = [];
  const voiceParts = [
    role.systemPrompt,
    role.voice?.personality,
    role.voice?.mesExample,
  ].filter((part,): part is string => Boolean(part,));

  if (voiceParts.length > 0) {
    messages.push({ role: "system", content: wrapSection("plugin_agent_role", voiceParts.join("\n\n",),), },);
  }

  for (const example of role.examples ?? []) {
    if (!example) { continue; }
    messages.push({ role: "assistant", content: wrapSection("plugin_agent_role_example", example,), },);
  }

  if (role.voice?.postHistoryInstructions) {
    messages.push({
      role: "user",
      content: wrapSection("plugin_agent_role_post_history", role.voice.postHistoryInstructions,),
    },);
  }

  return messages;
}

export const pluginAgentRoleSection: SectionBuilder = {
  name: "pluginAgentRole",
  enabled: (ctx,) => !!ctx.actor.agent_role,
  build: (ctx,) => {
    const roleId = ctx.actor.agent_role;
    if (!roleId) { return []; }

    const role = registry.getAgentRole(roleId,);
    if (!role) {
      // Role id assigned but no matching plugin role registered — no-op.
      return [];
    }

    return buildAgentRoleMessages(role,);
  },
};
