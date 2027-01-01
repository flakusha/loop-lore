// SPDX-License-Identifier: LGPL-3.0-or-later
// SPDX-FileCopyrightText: 2026 Loop Lore Contributors

/**
 * Validation for the two authored markdown shapes in this layer:
 * `SKILL.md` frontmatter and `.agents/agents/*.md` agent definitions.
 * Invalid files are reported as findings, never loaded as executable content.
 */
import type { Frontmatter, } from "./frontmatter";
import type { SkillSummary, SkillTrust, ValidationIssue, } from "./types";

/** Lowercase-hyphenated name shared by skills and agent definitions. */
const NAME = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const VERSION = /^\d+\.\d+\.\d+/;
const MAX_DESCRIPTION_BYTES = 1024;

/** Validated skill metadata — body stays in the file until an explicit load. */
export interface SkillMetadata {
  summary?: SkillSummary;
  tools: readonly string[];
  relatedSkills: readonly string[];
  issues: readonly ValidationIssue[];
}

/** Options for {@link parseSkillMetadata}. */
export interface SkillMetadataOptions {
  frontmatter: Frontmatter;
  path: string;
  trust: SkillTrust;
}

/** A validated agent definition; it can only reference skills. */
export interface AgentDefinition {
  name: string;
  description: string;
  model?: string;
  skills: readonly string[];
  path: string;
}

/** Options for {@link parseAgentDefinition}. */
export interface AgentDefinitionOptions {
  frontmatter: Frontmatter;
  path: string;
  /** Known skill names; supplied when the loader has already scanned skills. */
  knownSkills?: ReadonlySet<string>;
}

/**
 * Validate one SKILL.md frontmatter block into a catalog row.
 * @param options - parsed frontmatter, file path and provenance
 * @returns the row (when valid) plus every finding found
 */
export function parseSkillMetadata(options: SkillMetadataOptions,): SkillMetadata {
  const { frontmatter, path, trust, } = options;
  const issues: ValidationIssue[] = [];
  const add = (code: string, message: string,) => issues.push({ path, code, message, },);
  const name = frontmatter.fields.name ?? "";
  const description = frontmatter.fields.description ?? "";

  if (!NAME.test(name,)) { add("skill_name_invalid", "name must be lowercase-hyphenated",); }
  if (description === "") { add("skill_description_missing", "description is required",); }
  if (new TextEncoder().encode(description,).length > MAX_DESCRIPTION_BYTES) {
    add("skill_description_too_long", "description exceeds 1 KiB",);
  }

  const version = frontmatter.fields.version;
  if (version !== undefined && !VERSION.test(version,)) {
    add("skill_version_invalid", "version must be semver",);
  }

  const tools = frontmatter.lists["metadata.agents.tools"] ?? frontmatter.lists.tools ?? [];
  for (const tool of tools) {
    if (!/^[a-z][a-z0-9_-]*$/.test(tool,)) { add("skill_tool_invalid", `invalid tool name "${tool}"`,); }
  }

  const related = frontmatter.lists["metadata.agents.related_skills"] ??
    frontmatter.lists.related_skills ??
    frontmatter.lists["metadata.agents.relatedSkills"] ??
    frontmatter.lists.relatedSkills ?? [];

  for (const skill of related) {
    if (!NAME.test(skill,)) { add("skill_reference_invalid", `invalid skill reference "${skill}"`,); }
  }

  if (issues.length > 0) { return { tools: [], relatedSkills: [], issues, }; }
  return {
    summary: {
      name: name!,
      description: description!,
      ...(version === undefined ? {} : { version, }),
      tags: frontmatter.lists["metadata.agents.tags"] ?? frontmatter.lists.tags ?? [],
      path,
      trust,
    },
    tools,
    relatedSkills: related,
    issues,
  };
}

/**
 * Validate one agent definition. Tools and routes are explicitly forbidden:
 * an agent may only reference skills authored elsewhere.
 * @param options - parsed frontmatter, file path and optional known skill names
 * @returns the definition (when valid) plus every finding found
 */
export function parseAgentDefinition(options: AgentDefinitionOptions,): {
  definition?: AgentDefinition;
  issues: readonly ValidationIssue[];
} {
  const { frontmatter, path, knownSkills, } = options;
  const issues: ValidationIssue[] = [];
  const add = (code: string, message: string,) => issues.push({ path, code, message, },);
  const name = frontmatter.fields.name ?? "";
  const description = frontmatter.fields.description ?? "";
  if (!NAME.test(name,)) { add("agent_name_invalid", "name must be lowercase-hyphenated",); }
  if (description === "") { add("agent_description_missing", "description is required",); }

  for (const key of [...Object.keys(frontmatter.fields,), ...Object.keys(frontmatter.lists,),]) {
    const leaf = key.split(".",).at(-1,);
    if (leaf === "tools" || leaf === "tool") {
      add("agent_tools_forbidden", `agent definitions cannot register tools (${key})`,);
    }

    if (leaf === "routes" || leaf === "route") {
      add("agent_routes_forbidden", `agent definitions cannot register routes (${key})`,);
    }
  }

  const skills = frontmatter.lists.skills ?? [];
  for (const skill of skills) {
    if (!NAME.test(skill,)) { add("agent_skill_invalid", `invalid skill reference "${skill}"`,); }
    else if (knownSkills !== undefined && !knownSkills.has(skill,)) {
      add("agent_skill_unknown", `unknown skill "${skill}"`,);
    }
  }

  if (issues.length > 0) { return { issues, }; }
  const model = frontmatter.fields.model;
  return {
    definition: {
      name: name!,
      description: description!,
      ...(model === undefined ? {} : { model, }),
      skills,
      path,
    },
    issues,
  };
}

/**
 * Skill references an agent may hand to a tool: quarantined skills are excluded.
 * @param definition - validated agent definition
 * @param catalog - discovered skill rows
 * @returns trusted, known skill rows in the agent's reference order
 */
export function executableSkillsFor(
  definition: AgentDefinition,
  catalog: readonly SkillSummary[],
): readonly SkillSummary[] {
  const byName = new Map(catalog.map((skill,) => [skill.name, skill,]),);
  return definition.skills.map((name,) => byName.get(name,)).filter((skill,): skill is SkillSummary =>
    skill !== undefined && !skill.trust.quarantined
  );
}
