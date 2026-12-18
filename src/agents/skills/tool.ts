// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * The native `skills` tool: a deferred catalog on the existing tool registry.
 * `list` exposes names and descriptions only; `load` materializes one body;
 * `read` opens one auxiliary file inside that skill's directory. Quarantined
 * vendor skills can be listed but never loaded or read.
 */
import type { ToolDefinition, ToolResult, } from "../../plugins/types";
import { jsonStringifyOr, } from "../../utils";
import { loadSkillCatalog, loadSkillDocument, type LoadSkillsOptions, readSkillFile, } from "./loader";
import { skillKey, type SkillSummary, } from "./types";

/** Canonical native tool name — also a TOOL_REGISTRY row. */
export const SKILLS = "skills";

/** JSON Schema for the one deferred tool. */
const PARAMETERS = {
  type: "object",
  properties: {
    operation: { type: "string", enum: ["list", "load", "read",], },
    name: { type: "string", pattern: "^[a-z0-9]+(?:-[a-z0-9]+)*$", },
    path: { type: "string", description: "File relative to the skill directory (read only).", },
  },
  required: ["operation",],
  additionalProperties: false,
};

/** Options for {@link createSkillsTool}. */
export type SkillsToolOptions = Omit<LoadSkillsOptions, "root"> & { root?: string };

/**
 * Build a structured refusal result — never a thrown tool error.
 * @param code - stable machine-readable reason
 * @param message - operator/model-facing explanation
 * @returns an error tool result
 */
function refusal(code: string, message: string,): ToolResult {
  return { content: jsonStringifyOr({ error: code, message, },), isError: true, };
}

/**
 * Catalog projection for `list`: metadata only, never a body.
 * @param skill - one discovered catalog row
 * @returns the model-visible catalog entry
 */
function catalogEntry(skill: SkillSummary,): Record<string, unknown> {
  return {
    name: skill.name,
    description: skill.description,
    tier: skill.trust.tier,
    source: skill.trust.source,
    key: skillKey(skill,),
    quarantined: skill.trust.quarantined,
  };
}

/**
 * Build the native skills tool bound to one workspace root.
 * @param options - root, acknowledgements and optional filesystem seam
 * @returns a tool definition whose handler resolves list/load/read
 */
export function createSkillsTool(options: SkillsToolOptions = {},): ToolDefinition {
  return {
    name: SKILLS,
    description:
      "Deferred skills catalog: operation=list (names only), load {name} (one SKILL.md body) or read {name, path} (one auxiliary file). Vendored skills stay quarantined until acknowledged.",
    parameters: PARAMETERS,
    handler: async (params: Record<string, unknown>,): Promise<ToolResult> => {
      const root = options.root ?? process.cwd();
      const fs = options.fs;
      const acknowledged = options.acknowledged;
      const operation = params.operation;
      try {
        const catalog = await loadSkillCatalog({ root, fs, acknowledged, },);
        if (operation === "list") {
          return {
            content: jsonStringifyOr({
              skills: catalog.items.map((skill,) => catalogEntry(skill,)),
              issues: catalog.issues.map((issue,) => issue.code),
            },),
            isError: false,
          };
        }

        if (operation !== "load" && operation !== "read") {
          return refusal("skills_operation_invalid", "operation must be list, load or read",);
        }

        const name = params.name;
        if (typeof name !== "string" || name === "") {
          return refusal("skills_name_required", "load and read require a skill name",);
        }

        const summary = catalog.items.find((skill,) => skill.name === name);
        if (!summary) { return refusal("skills_unknown", `unknown skill "${name}"`,); }
        if (summary.trust.quarantined) {
          return refusal(
            "skills_quarantined",
            `skill "${name}" from ${summary.trust.source} is quarantined; acknowledge ${skillKey(summary,)} to load it`,
          );
        }

        if (operation === "load") {
          const document = await loadSkillDocument({ root, name, fs, acknowledged, },);
          if (!document) { return refusal("skills_unreadable", `skill "${name}" could not be materialized`,); }
          return { content: jsonStringifyOr(document,), isError: false, };
        }

        const file = params.path;
        if (typeof file !== "string" || file === "") {
          return refusal("skills_path_required", "read requires a path relative to the skill directory",);
        }

        const content = await readSkillFile({ root, name, file, fs, acknowledged, },);
        return { content: jsonStringifyOr({ name, path: file, content, },), isError: false, };
      } catch (error) {
        return refusal("skills_failed", error instanceof Error ? error.message : String(error,),);
      }
    },
  };
}

/** Default tool definition used by the registry's deferred schema expansion. */
export const skillsTool = createSkillsTool();

/** Canonical native tool name for names-only skill discovery. */
export const DISCOVER_SKILLS = "discover_skills";

/** JSON Schema: discovery takes no arguments. */
const DISCOVER_PARAMETERS = {
  type: "object",
  properties: {},
  additionalProperties: false,
};

/**
 * Build the names-only discovery tool over the same catalog loader.
 * Managed and user skills are listed; bodies are never inlined.
 * @param options - root, acknowledgements and optional filesystem seam
 * @returns a tool definition returning skill names
 */
export function createDiscoverSkillsTool(options: SkillsToolOptions = {},): ToolDefinition {
  return {
    name: DISCOVER_SKILLS,
    description:
      'Discover available skills: returns names only (managed + user). Load one body with the skills tool {operation:"load", name}.',
    parameters: DISCOVER_PARAMETERS,
    handler: async (): Promise<ToolResult> => {
      const root = options.root ?? process.cwd();
      try {
        const catalog = await loadSkillCatalog({ root, fs: options.fs, acknowledged: options.acknowledged, },);
        return {
          content: jsonStringifyOr({
            skills: catalog.items.map((skill,) => skill.name),
            issues: catalog.issues.map((issue,) => issue.code),
          },),
          isError: false,
        };
      } catch (error) {
        return refusal("skills_failed", error instanceof Error ? error.message : String(error,),);
      }
    },
  };
}

/** Default definition used by the registry's discovery row. */
export const discoverSkillsTool = createDiscoverSkillsTool();
